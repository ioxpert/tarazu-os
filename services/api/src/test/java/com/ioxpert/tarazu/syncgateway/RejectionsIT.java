package com.ioxpert.tarazu.syncgateway;

import static com.ioxpert.tarazu.Ops.m;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.ioxpert.tarazu.ApiIT;
import com.ioxpert.tarazu.Ops;
import com.ioxpert.tarazu.Seed;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;

/** ADR 0013: an owner or manager can recover a rejected operation; the original stays in the immutable log. */
class RejectionsIT extends ApiIT {

	@org.springframework.beans.factory.annotation.Autowired org.springframework.core.env.Environment env;

	private MockHttpServletRequestBuilder as(MockHttpServletRequestBuilder req, Seed seed, UUID user) {
		return req.header("X-Tenant-Id", seed.tenant()).header("X-Staff-Id", user).contentType(MediaType.APPLICATION_JSON);
	}

	private ResultActions reapply(Seed seed, UUID user, UUID operationId, Map<String, Object> body) throws Exception {
		return mvc.perform(as(post("/v1/sync/rejections/" + operationId + "/reapply"), seed, user).content(json.writeValueAsString(body)));
	}

	private static Map<String, Object> invoicePayload(UUID product, long number) {
		Map<String, Object> line = m("productId", product, "qtyMilli", 2000, "unitPricePaise", 5000, "hsn", "10061010",
				"taxRateBp", 0, "taxPaise", 0, "lineTotalPaise", 10_000);
		return m("series", "C1-2026-27", "number", number, "docType", "retail_invoice", "invoiceDate", "2026-10-17",
				"subtotalPaise", 10_000, "taxPaise", 0, "totalPaise", 10_000, "lines", List.of(line));
	}

	/** Two invoices on the same series and number: the second is rejected, as after a reinstall that reset the counter. */
	private record Collision(Seed seed, Ops device, UUID rejectedOp, UUID rejectedInvoice, UUID product) {
	}

	private Collision collide() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID product = UUID.randomUUID();
		UUID first = UUID.randomUUID();
		UUID second = UUID.randomUUID();
		var dup = d.create("invoice", second, invoicePayload(product, 7));
		var res = upload(seed, d.product(product, "Bread"), d.create("invoice", first, invoicePayload(product, 7)), dup);
		assertThat(res.get("results").get(2).get("code").asString()).isEqualTo("duplicate_invoice_number");
		return new Collision(seed, d, (UUID) dup.get("operationId"), second, product);
	}

	@Test
	void ownerReappliesWithACorrectedInvoiceNumberAndTheOriginalStaysInTheLog() throws Exception {
		var c = collide();
		Seed seed = c.seed();

		JsonNode listed = json.readTree(mvc.perform(as(get("/v1/sync/rejections"), seed, seed.owner())).andExpect(status().isOk())
				.andReturn().getResponse().getContentAsString());
		assertThat(listed).hasSize(1);
		assertThat(listed.get(0).get("code").asString()).isEqualTo("duplicate_invoice_number");
		assertThat(listed.get(0).get("payload").get("number").asLong()).isEqualTo(7);

		// as-is the same problem remains, so it stays rejected and nothing is written
		reapply(seed, seed.owner(), c.rejectedOp(), m("reason", "retry")).andExpect(status().isOk())
				.andExpect(result -> assertThat(json.readTree(result.getResponse().getContentAsString()).get("status").asString()).isEqualTo("rejected"));
		assertThat(count(seed, "SELECT count(*) FROM invoice")).isEqualTo(1);
		assertThat(count(seed, "SELECT count(*) FROM audit_log WHERE action = 'operation.reapplied'")).isZero();

		reapply(seed, seed.owner(), c.rejectedOp(), m("payloadPatch", m("number", 8), "reason", "counter reset after reinstall"))
				.andExpect(status().isOk())
				.andExpect(result -> assertThat(json.readTree(result.getResponse().getContentAsString()).get("status").asString()).isEqualTo("applied"));
		assertThat(count(seed, "SELECT count(*) FROM invoice")).isEqualTo(2);
		assertThat(count(seed, "SELECT number FROM invoice WHERE id = ?", c.rejectedInvoice())).isEqualTo(8);
		assertThat(count(seed, "SELECT count(*) FROM audit_log WHERE action = 'operation.reapplied' AND reason = 'counter reset after reinstall'"))
				.isEqualTo(1);
		assertThat(count(seed, "SELECT (payload->>'number')::bigint FROM operation_log WHERE operation_id = ?", c.rejectedOp()))
				.as("the log keeps what the device sent").isEqualTo(7);

		mvc.perform(as(get("/v1/sync/rejections"), seed, seed.owner())).andExpect(status().isOk())
				.andExpect(result -> assertThat(json.readTree(result.getResponse().getContentAsString())).isEmpty());
		// the device re-uploading its original is recognised as a duplicate of an operation that is now applied
		var again = upload(seed, originalOf(c));
		assertThat(statusOf(again, 0)).isEqualTo("duplicate");
		assertThat(again.get("results").get(0).get("originalStatus").asString()).isEqualTo("applied");
	}

	private Map<String, Object> originalOf(Collision c) {
		var row = inTenant(c.seed().tenant(), () -> jdbc.queryForMap("SELECT * FROM operation_log WHERE operation_id = ?", c.rejectedOp()));
		Map<String, Object> op = new Ops(c.seed(), (UUID) row.get("device_id"), null)
				.create("invoice", c.rejectedInvoice(), invoicePayload(c.product(), 7));
		op.put("operationId", c.rejectedOp());
		op.put("idempotencyKey", row.get("idempotency_key"));
		return op;
	}

	@Test
	void aDeferredChildOfTheRejectedSaleIsWokenWhenItIsRecovered() throws Exception {
		var c = collide();
		Seed seed = c.seed();
		var note = c.device().create("credit_note", UUID.randomUUID(), m("series", "CN", "number", 1, "invoiceId", c.rejectedInvoice(),
				"reason", "returned", "totalPaise", 10_000, "approval", m("approverUserId", seed.owner(), "reason", "ok")));
		assertThat(statusOf(upload(seed, note), 0)).isEqualTo("deferred");

		reapply(seed, seed.owner(), c.rejectedOp(), m("payloadPatch", m("number", 9), "reason", "fix")).andExpect(status().isOk());
		assertThat(count(seed, "SELECT count(*) FROM credit_note")).isEqualTo(1);
	}

	@Test
	void managerCanReapplyAsIsButNotEditAndACashierCannotDoEither() throws Exception {
		var c = collide();
		Seed seed = c.seed();
		UUID manager = addUser(seed, "manager");
		UUID cashier = addUser(seed, "cashier");
		reapply(seed, manager, c.rejectedOp(), m("payloadPatch", m("number", 8), "reason", "x")).andExpect(status().isForbidden());
		reapply(seed, manager, c.rejectedOp(), m("reason", "x")).andExpect(status().isOk());
		reapply(seed, cashier, c.rejectedOp(), m("reason", "x")).andExpect(status().isForbidden());
		mvc.perform(as(get("/v1/sync/rejections"), seed, cashier)).andExpect(status().isForbidden());
		assertThat(count(seed, "SELECT count(*) FROM invoice")).isEqualTo(1);
	}

	@Test
	void aReasonIsRequiredAndOnlyRejectedOperationsOfThisTenantCanBeReapplied() throws Exception {
		var c = collide();
		Seed seed = c.seed();
		reapply(seed, seed.owner(), c.rejectedOp(), m("payloadPatch", m("number", 8))).andExpect(status().isBadRequest());
		reapply(seed, seed.owner(), c.rejectedOp(), m("payloadPatch", "not-an-object", "reason", "x")).andExpect(status().isBadRequest());

		var applied = c.device().create("product", UUID.randomUUID(), m("name", "Ok", "unit", "piece"));
		upload(seed, applied);
		reapply(seed, seed.owner(), (UUID) applied.get("operationId"), m("reason", "x")).andExpect(status().isConflict());

		Seed other = seedTenant();
		reapply(other, other.owner(), c.rejectedOp(), m("reason", "x")).andExpect(status().isNotFound());
	}

	@Test
	void anInvalidPayloadIsFixedByAPatch() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID id = UUID.randomUUID();
		var bad = d.create("product", id, m("name", " ", "unit", "piece"));
		assertThat(statusOf(upload(seed, bad), 0)).isEqualTo("rejected");
		reapply(seed, seed.owner(), (UUID) bad.get("operationId"), m("payloadPatch", m("name", "Salt"), "reason", "name was blank"))
				.andExpect(status().isOk());
		assertThat(inTenant(seed.tenant(), () -> jdbc.queryForObject("SELECT name FROM product WHERE id = ?", String.class, id))).isEqualTo("Salt");
	}

	// ---------- children wait for the document they belong to ----------

	private static Map<String, Object> ref(String type, Object id, Object... rest) {
		var map = m(rest);
		map.put("refType", type);
		map.put("refId", id);
		return map;
	}

	/** Bill 7 exists; a second bill 7 on credit is refused, together with everything that belongs to it. */
	private record CreditSale(Seed seed, Ops device, UUID product, UUID party, UUID bill, UUID billOp, List<Map<String, Object>> ops) {
	}

	private CreditSale refusedCreditSale() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID product = UUID.randomUUID();
		UUID party = UUID.randomUUID();
		UUID bill = UUID.randomUUID();
		upload(seed, d.product(product, "Bread"), d.party(party, "Asha"), d.create("invoice", UUID.randomUUID(), invoicePayload(product, 7)));
		var sale = d.create("invoice", bill, invoicePayload(product, 7));
		var ops = List.of(sale,
				d.create("stock_movement", UUID.randomUUID(), ref("invoice", bill, "productId", product, "qtyMilli", -2000, "reason", "sale")),
				d.create("payment", UUID.randomUUID(), m("partyId", party, "invoiceId", bill, "direction", "in", "mode", "upi", "amountPaise", 4000)),
				d.create("khata_entry", UUID.randomUUID(), ref("invoice", bill, "partyId", party, "direction", "debit", "amountPaise", 6000)));
		return new CreditSale(seed, d, product, party, bill, (UUID) sale.get("operationId"), ops);
	}

	private long balance(Seed seed) {
		return count(seed, "SELECT coalesce(sum(balance_paise), 0) FROM khata_balance");
	}

	private long stock(Seed seed) {
		return count(seed, "SELECT coalesce(sum(qty_milli), 0) FROM stock_balance");
	}

	@Test
	void aRejectedSaleMovesNoStockAndDebitsNobodyUntilItIsReapplied() throws Exception {
		var c = refusedCreditSale();
		Seed seed = c.seed();
		var res = upload(seed, c.ops());
		assertThat(statusOf(res, 0)).isEqualTo("rejected");
		for (int i = 1; i < 4; i++) {
			assertThat(statusOf(res, i)).isEqualTo("deferred");
		}
		assertThat(balance(seed)).isZero();
		assertThat(stock(seed)).isZero();
		assertThat(count(seed, "SELECT count(*) FROM payment")).isZero();

		// left alone for days the children become a review flag, which must close once they are in the books
		inTenant(seed.tenant(), () -> jdbc.update("UPDATE operation_result SET updated_at = now() - interval '4 days'"));
		upload(seed, c.device().product(UUID.randomUUID(), "Unrelated"));
		assertThat(count(seed, "SELECT count(*) FROM conflict_flag WHERE kind = 'stuck_operation' AND status = 'open'")).isEqualTo(3);

		reapply(seed, seed.owner(), c.billOp(), m("payloadPatch", m("number", 8), "reason", "number was used")).andExpect(status().isOk());
		assertThat(balance(seed)).isEqualTo(6000);
		assertThat(stock(seed)).isEqualTo(-2000);
		assertThat(count(seed, "SELECT count(*) FROM payment")).isEqualTo(1);
		assertThat(count(seed, "SELECT count(*) FROM conflict_flag WHERE kind = 'stuck_operation' AND status = 'open'")).isZero();

		reapply(seed, seed.owner(), c.billOp(), m("reason", "again")).andExpect(status().isConflict());
		upload(seed, c.ops());
		assertThat(balance(seed)).isEqualTo(6000);
		assertThat(stock(seed)).isEqualTo(-2000);
	}

	@Test
	void childrenSentBeforeTheirBillApplyWhenItArrives() throws Exception {
		var c = refusedCreditSale();
		var children = c.ops().subList(1, 4);
		var res = upload(c.seed(), children);
		assertThat(statusOf(res, 2)).isEqualTo("deferred");
		upload(c.seed(), c.device().create("invoice", c.bill(), invoicePayload(c.product(), 20)));
		assertThat(balance(c.seed())).isEqualTo(6000);
		assertThat(stock(c.seed())).isEqualTo(-2000);
	}

	@Test
	void stockAndKhataWaitForAPurchaseACreditNoteAndAPayment() throws Exception {
		var c = refusedCreditSale();
		Seed seed = c.seed();
		var d = c.device();
		for (String type : List.of("purchase_receipt", "credit_note", "payment")) {
			assertThat(statusOf(upload(seed, d.create("khata_entry", UUID.randomUUID(),
					ref(type, UUID.randomUUID(), "partyId", c.party(), "direction", "credit", "amountPaise", 100))), 0)).as(type).isEqualTo("deferred");
		}
		UUID receipt = UUID.randomUUID();
		UUID payment = UUID.randomUUID();
		var res = upload(seed,
				d.create("stock_movement", UUID.randomUUID(), ref("purchase_receipt", receipt, "productId", c.product(), "qtyMilli", 5000, "reason", "purchase")),
				d.create("khata_entry", UUID.randomUUID(), ref("payment", payment, "partyId", c.party(), "direction", "credit", "amountPaise", 100)),
				d.create("purchase_receipt", receipt, m("series", "P1", "number", 1, "receiptDate", "2026-10-17", "totalPaise", 0)),
				d.create("payment", payment, m("partyId", c.party(), "direction", "in", "mode", "cash", "amountPaise", 100)));
		for (int i = 0; i < 4; i++) {
			assertThat(statusOf(res, i)).isEqualTo("applied");
		}
		assertThat(stock(seed)).isEqualTo(5000);
	}

	@Test
	void anUnknownOrMissingReferenceStillApplies() throws Exception {
		var c = refusedCreditSale();
		var d = c.device();
		var res = upload(c.seed(), d.khata(UUID.randomUUID(), c.party(), "debit", 100),
				d.create("khata_entry", UUID.randomUUID(), m("partyId", c.party(), "direction", "debit", "amountPaise", 100, "refType", "opening_balance")),
				d.create("khata_entry", UUID.randomUUID(), ref("foo", UUID.randomUUID(), "partyId", c.party(), "direction", "debit", "amountPaise", 100)));
		for (int i = 0; i < 3; i++) {
			assertThat(statusOf(res, i)).isEqualTo("applied");
		}
	}

	@Test
	void anEntryKeptBecauseItsKeyWasReusedGoesInTheBooksWhenReapplied() throws Exception {
		Seed seed = seedTenant();
		var first = new Ops(seed).product(UUID.randomUUID(), "Atta");
		var second = new Ops(seed).product(UUID.randomUUID(), "Besan");
		upload(seed, first);
		assertThat(statusOf(upload(seed, second), 0)).isEqualTo("rejected");
		reapply(seed, seed.owner(), (UUID) second.get("operationId"), m("reason", "phone was reset")).andExpect(status().isOk());
		assertThat(count(seed, "SELECT count(*) FROM product")).isEqualTo(2);
	}

	// ---------- dismissing ----------

	private ResultActions dismiss(Seed seed, UUID user, UUID operationId, String reason) throws Exception {
		return mvc.perform(as(post("/v1/sync/rejections/" + operationId + "/dismiss"), seed, user)
				.content(json.writeValueAsString(m("reason", reason))));
	}

	private JsonNode deviceList(Seed seed) throws Exception {
		return json.readTree(mvc.perform(get("/v1/sync/rejected").header("X-Tenant-Id", seed.tenant())).andExpect(status().isOk())
				.andReturn().getResponse().getContentAsString());
	}

	@Test
	void anOwnerDismissesOnceWithAReasonAndOnlyAnOwner() throws Exception {
		var c = collide();
		Seed seed = c.seed();
		dismiss(seed, addUser(seed, "manager"), c.rejectedOp(), "x").andExpect(status().isForbidden());
		dismiss(seed, addUser(seed, "cashier"), c.rejectedOp(), "x").andExpect(status().isForbidden());
		dismiss(seed, seed.owner(), c.rejectedOp(), " ").andExpect(status().isBadRequest());
		assertThat(deviceList(seed)).hasSize(1);

		dismiss(seed, seed.owner(), c.rejectedOp(), "test bill").andExpect(status().isNoContent());
		dismiss(seed, seed.owner(), c.rejectedOp(), "test bill").andExpect(status().isNoContent());
		assertThat(count(seed, "SELECT count(*) FROM audit_log WHERE action = 'operation.dismissed' AND reason = 'test bill'")).isEqualTo(1);
		assertThat(deviceList(seed)).isEmpty();
		// every counter must learn of it, to take the bill out of its own totals
		var dismissed = json.readTree(mvc.perform(get("/v1/sync/rejected?status=dismissed").header("X-Tenant-Id", seed.tenant())).andExpect(status().isOk())
				.andReturn().getResponse().getContentAsString());
		assertThat(dismissed).hasSize(1);
		assertThat(dismissed.get(0).get("operationId").asString()).isEqualTo(c.rejectedOp().toString());
		mvc.perform(get("/v1/sync/rejected?status=applied").header("X-Tenant-Id", seed.tenant())).andExpect(status().isBadRequest());

		// support can still bring it back
		reapply(seed, seed.owner(), c.rejectedOp(), m("payloadPatch", m("number", 8), "reason", "was real")).andExpect(status().isOk());
		assertThat(count(seed, "SELECT count(*) FROM invoice")).isEqualTo(2);
		dismiss(seed, seed.owner(), c.rejectedOp(), "x").andExpect(status().isConflict());
		Seed other = seedTenant();
		dismiss(other, other.owner(), c.rejectedOp(), "x").andExpect(status().isNotFound());
	}

	@Test
	void whatBelongsToADismissedSaleStaysOutAndNeverComesBackAsStuck() throws Exception {
		var c = refusedCreditSale();
		Seed seed = c.seed();
		var d = c.device();
		upload(seed, c.ops().subList(0, 3));
		inTenant(seed.tenant(), () -> jdbc.update("UPDATE operation_result SET updated_at = now() - interval '4 days'"));
		upload(seed, d.product(UUID.randomUUID(), "Unrelated"));
		assertThat(count(seed, "SELECT count(*) FROM conflict_flag WHERE kind = 'stuck_operation' AND status = 'open'")).isEqualTo(2);

		dismiss(seed, seed.owner(), c.billOp(), "test bill").andExpect(status().isNoContent());
		assertThat(count(seed, "SELECT count(*) FROM conflict_flag WHERE kind = 'stuck_operation' AND status = 'open'")).isZero();

		// one child arrives late, and a return of the dismissed bill has children of its own
		UUID note = UUID.randomUUID();
		upload(seed, c.ops().get(3), d.create("credit_note", note, m("series", "CN", "number", 1, "invoiceId", c.bill(), "reason", "r", "totalPaise", 100)),
				d.create("stock_movement", UUID.randomUUID(), ref("credit_note", note, "productId", c.product(), "qtyMilli", 1000, "reason", "sale_return")));
		inTenant(seed.tenant(), () -> jdbc.update("UPDATE operation_result SET updated_at = now() - interval '4 days'"));
		upload(seed, d.product(UUID.randomUUID(), "Unrelated 2"));
		assertThat(count(seed, "SELECT count(*) FROM conflict_flag WHERE kind = 'stuck_operation' AND status = 'open'")).isZero();
		assertThat(balance(seed)).isZero();
		assertThat(stock(seed)).isZero();
	}

	/** The phone keeps selling an item whose entry was left out; those bills must never go missing quietly. */
	@Test
	void aBillWaitingForADismissedItemStillAsksForAttention() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID product = UUID.randomUUID();
		var bad = d.create("product", product, m("name", " ", "unit", "piece"));
		upload(seed, bad);
		dismiss(seed, seed.owner(), (UUID) bad.get("operationId"), "odd entry").andExpect(status().isNoContent());
		assertThat(statusOf(upload(seed, d.create("invoice", UUID.randomUUID(), invoicePayload(product, 1))), 0)).isEqualTo("deferred");
		inTenant(seed.tenant(), () -> jdbc.update("UPDATE operation_result SET updated_at = now() - interval '4 days'"));
		upload(seed, d.product(UUID.randomUUID(), "Unrelated"));
		assertThat(count(seed, "SELECT count(*) FROM conflict_flag WHERE kind = 'stuck_operation' AND status = 'open'")).isEqualTo(1);
	}

	@Test
	void theListForTheCounterShowsWhatTheEntryWasForTheWholeStoreOnly() throws Exception {
		var c = refusedCreditSale();
		Seed seed = c.seed();
		upload(seed, c.ops());
		var second = new Ops(seed, addDevice(seed), null);
		upload(seed, second.create("product", UUID.randomUUID(), m("name", 5, "unit", "piece")));

		JsonNode list = deviceList(seed);
		assertThat(list).hasSize(2);
		JsonNode bill = list.get(1);
		assertThat(bill.get("series").asString()).isEqualTo("C1-2026-27");
		assertThat(bill.get("number").asLong()).isEqualTo(7);
		assertThat(bill.get("amountPaise").asLong()).isEqualTo(10_000);
		assertThat(bill.get("deviceCode").asString()).isEqualTo("A1");
		assertThat(bill.get("receivedAt").asString()).isNotBlank();
		assertThat(bill.has("payload")).isFalse();
		assertThat(list.get(0).get("name").isNull()).as("a value of the wrong type is left out, not a 500").isTrue();
		assertThat(deviceList(seedTenant())).isEmpty();
	}

	@Test
	void aDeviceNeedsNoStaffPinAndSeesOnlyItsOwnStore() throws Exception {
		Seed seed = seedTenant();
		UUID otherStore = UUID.randomUUID();
		UUID otherDevice = UUID.randomUUID();
		inTenant(seed.tenant(), () -> jdbc.update("INSERT INTO store (id, tenant_id, business_id, name) VALUES (?, ?, ?, 'Second')", otherStore, seed.tenant(), seed.business())
				+ jdbc.update("INSERT INTO device (id, tenant_id, store_id, label) VALUES (?, ?, ?, 'Counter')", otherDevice, seed.tenant(), otherStore));
		var elsewhere = new Ops(new Seed(seed.tenant(), seed.business(), otherStore, otherDevice, seed.owner()));
		var here = new Ops(seed);
		upload(seed, here.create("product", UUID.randomUUID(), m("name", " ", "unit", "piece")));
		upload(seed, elsewhere.create("product", UUID.randomUUID(), m("name", " ", "unit", "piece")));

		String token = json.readTree(mvc.perform(as(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put("/v1/identity/devices/" + UUID.randomUUID()), seed, seed.owner())
				.content(json.writeValueAsString(m("storeId", seed.store(), "label", "New phone")))).andExpect(status().is2xxSuccessful())
				.andReturn().getResponse().getContentAsString()).get("token").asString();
		var list = json.readTree(mvc.perform(get("/v1/sync/rejected").header("Authorization", "Bearer " + token)).andExpect(status().isOk())
				.andReturn().getResponse().getContentAsString());
		assertThat(list).hasSize(1);
		assertThat(list.get(0).get("deviceCode").asString()).isEqualTo("A1");
	}

	/** Another counter's list may be older than the owner's decision: it must not bring the entry back by accident. */
	@Test
	void anEntryLeftOutIsNotBroughtBackByACounterThatStillSeesItAsRefused() throws Exception {
		var c = collide();
		Seed seed = c.seed();
		dismiss(seed, seed.owner(), c.rejectedOp(), "test bill").andExpect(status().isNoContent());
		reapply(seed, seed.owner(), c.rejectedOp(), m("payloadPatch", m("number", 8), "reason", "x", "expectedStatus", "rejected"))
				.andExpect(status().isConflict())
				.andExpect(result -> assertThat(json.readTree(result.getResponse().getContentAsString()).get("code").asString()).isEqualTo("not_rejected"));
		assertThat(count(seed, "SELECT count(*) FROM invoice")).isEqualTo(1);
		reapply(seed, seed.owner(), c.rejectedOp(), m("payloadPatch", m("number", 8), "reason", "support brings it back")).andExpect(status().isOk());
		assertThat(count(seed, "SELECT count(*) FROM invoice")).isEqualTo(2);
	}

	@Test
	void everyCounterCanAskWhichNumberADocumentGotInstead() throws Exception {
		var c = collide();
		Seed seed = c.seed();
		assertThat(renumbered(seed)).isEmpty();
		reapply(seed, seed.owner(), c.rejectedOp(), m("payloadPatch", m("series", "B2-26-27", "number", 5), "reason", "x")).andExpect(status().isOk());
		var list = renumbered(seed);
		assertThat(list).hasSize(1);
		assertThat(list.get(0).get("entityType").asString()).isEqualTo("invoice");
		assertThat(list.get(0).get("entityId").asString()).isEqualTo(c.rejectedInvoice().toString());
		assertThat(list.get(0).get("series").asString()).isEqualTo("B2-26-27");
		assertThat(list.get(0).get("number").asLong()).isEqualTo(5);
		assertThat(renumbered(seedTenant())).as("another shop's").isEmpty();
	}

	private JsonNode renumbered(Seed seed) throws Exception {
		return json.readTree(mvc.perform(as(get("/v1/sync/renumbered"), seed, seed.owner())).andExpect(status().isOk())
				.andReturn().getResponse().getContentAsString());
	}

	@Test
	void backfillRegistersDocumentsStoredBeforeTheyWereTracked() throws Exception {
		var c = refusedCreditSale();
		Seed seed = c.seed();
		var admin = com.ioxpert.tarazu.AdminSql.of(env);
		UUID payment = UUID.randomUUID();
		upload(seed, c.device().create("payment", payment, m("direction", "in", "mode", "cash", "amountPaise", 100)));
		String script = new String(getClass().getResourceAsStream("/db/migration/V12__record_safety.sql").readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
		String backfill = script.substring(script.indexOf("-- backfill:begin"), script.indexOf("-- backfill:end"));
		admin.execute("ALTER TABLE entity_registry DISABLE TRIGGER USER; ALTER TABLE entity_registry NO FORCE ROW LEVEL SECURITY; DELETE FROM entity_registry WHERE entity_id = '"
				+ payment + "'; ALTER TABLE entity_registry ENABLE TRIGGER USER; ALTER TABLE entity_registry FORCE ROW LEVEL SECURITY");
		assertThat(count(seed, "SELECT count(*) FROM entity_registry WHERE entity_id = ?", payment)).isZero();
		admin.execute(backfill);
		assertThat(count(seed, "SELECT count(*) FROM entity_registry WHERE entity_type = 'payment' AND entity_id = ?", payment)).isEqualTo(1);
	}
}
