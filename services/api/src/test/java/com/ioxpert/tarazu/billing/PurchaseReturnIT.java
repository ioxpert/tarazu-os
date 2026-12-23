package com.ioxpert.tarazu.billing;

import static com.ioxpert.tarazu.Ops.m;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.ioxpert.tarazu.ApiIT;
import com.ioxpert.tarazu.Ops;
import com.ioxpert.tarazu.Seed;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessException;

/** Goods sent back to the supplier: a numbered, immutable document against the purchase it corrects (ADR 0021). */
class PurchaseReturnIT extends ApiIT {

	private Seed seed;
	private Ops d;
	private final UUID product = UUID.randomUUID();
	private final UUID supplier = UUID.randomUUID();
	private final UUID receipt = UUID.randomUUID();
	private int number;

	@BeforeEach
	void tenPacketsCameInFor40Each() throws Exception {
		seed = seedTenant();
		d = new Ops(seed);
		upload(seed, d.product(product, "Biscuit"), d.party(supplier, "Agarwal"), receiptOp(), d.stock(UUID.randomUUID(), product, 10_000, "purchase"));
	}

	private Map<String, Object> receiptOp() {
		return d.create("purchase_receipt", receipt, m("series", "A1P-26-27", "number", 1, "supplierId", supplier, "receiptDate", "2026-10-17",
				"totalPaise", 40_000, "lines", List.of(line(10_000, 40_000))));
	}

	private Map<String, Object> line(long qty, long total) {
		return m("productId", product, "qtyMilli", qty, "unitCostPaise", 4_000, "lineTotalPaise", total);
	}

	private Map<String, Object> back(long qty, Object... over) {
		var p = m("series", "A1R-26-27", "number", ++number, "receiptId", receipt, "supplierId", supplier, "returnDate", "2026-10-18", "reason", "damaged",
				"totalPaise", qty * 4, "lines", List.of(line(qty, qty * 4)), "approval", m("approverUserId", seed.owner(), "reason", "damaged"));
		p.putAll(m(over));
		return d.create("purchase_return", UUID.randomUUID(), p);
	}

	private List<String> openFlags() {
		return inTenant(seed.tenant(), () -> jdbc.queryForList("SELECT kind FROM conflict_flag WHERE status = 'open' ORDER BY kind", String.class));
	}

	@Test
	void aReturnWithItsStockKhataAndMoneyApplies() throws Exception {
		var r = back(3_000);
		var id = r.get("entityId");
		var res = upload(seed, r,
				d.create("stock_movement", UUID.randomUUID(), m("productId", product, "qtyMilli", -3_000, "reason", "purchase_return", "refType", "purchase_return", "refId", id)),
				d.create("khata_entry", UUID.randomUUID(), m("partyId", supplier, "direction", "debit", "amountPaise", 6_000, "refType", "purchase_return", "refId", id)),
				d.create("payment", UUID.randomUUID(), m("partyId", supplier, "direction", "in", "mode", "cash", "amountPaise", 6_000, "purchaseReturnId", id)));
		for (int i = 0; i < 4; i++) {
			assertThat(statusOf(res, i)).as("op %d", i).isEqualTo("applied");
		}
		assertThat(openFlags()).isEmpty();
		assertThat(count(seed, "SELECT count(*) FROM payment WHERE purchase_return_id = ?", id)).isEqualTo(1);
		assertThat(count(seed, "SELECT count(*) FROM audit_log WHERE action = 'purchase_return.issued' AND entity_id = ?", receipt)).isEqualTo(1);
	}

	@Test
	void itWaitsForItsReceiptAndItsMoneyWaitsForIt() throws Exception {
		UUID lateReceipt = UUID.randomUUID();
		var r = back(1_000, "receiptId", lateReceipt);
		var res = upload(seed, d.create("payment", UUID.randomUUID(), m("direction", "in", "mode", "cash", "amountPaise", 4_000, "purchaseReturnId", r.get("entityId"))), r);
		assertThat(res.get("deferred").asInt()).isEqualTo(2);
		upload(seed, d.create("purchase_receipt", lateReceipt, m("series", "A1P-26-27", "number", 2, "receiptDate", "2026-10-17", "totalPaise", 4_000, "lines", List.of(line(1_000, 4_000)))));
		assertThat(count(seed, "SELECT count(*) FROM purchase_return WHERE receipt_id = ?", lateReceipt)).isEqualTo(1);
		assertThat(count(seed, "SELECT count(*) FROM payment")).isEqualTo(1);
	}

	@Test
	void itIsImmutable() throws Exception {
		var r = back(1_000);
		upload(seed, r);
		var res = upload(seed, d.op("purchase_return", (UUID) r.get("entityId"), "update", m("reason", "other")));
		assertThat(res.get("results").get(0).get("code").asString()).isEqualTo("immutable_document");
		assertThatThrownBy(() -> inTenant(seed.tenant(), () -> jdbc.update("UPDATE purchase_return SET reason = 'x'"))).isInstanceOf(DataAccessException.class);
	}

	@Test
	void aReusedNumberIsRejected() throws Exception {
		var res = upload(seed, back(1_000), back(1_000, "number", 1));
		assertThat(statusOf(res, 0)).isEqualTo("applied");
		assertThat(res.get("results").get(1).get("code").asString()).isEqualTo("duplicate_purchase_return_number");
	}

	@Test
	void returningMoreThanCameInOverAllReturnsIsAppliedAndFlagged() throws Exception {
		var res = upload(seed, back(6_000), back(4_000), back(1));
		assertThat(statusOf(res, 0)).isEqualTo("applied");
		assertThat(statusOf(res, 1)).isEqualTo("applied");
		assertThat(statusOf(res, 2)).isEqualTo("flagged");
		assertThat(openFlags()).containsExactly("purchase_return_exceeds_received");
		assertThat(count(seed, "SELECT count(*) FROM purchase_return")).isEqualTo(3);
	}

	@Test
	void aTotalThatDoesNotAddUpAndAMissingApprovalAreFlagged() throws Exception {
		upload(seed, back(1_000, "totalPaise", 3_999, "approval", null));
		assertThat(openFlags()).containsExactly("approval_required", "purchase_total_mismatch");
	}
}
