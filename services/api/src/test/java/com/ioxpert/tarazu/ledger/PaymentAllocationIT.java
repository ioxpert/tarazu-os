package com.ioxpert.tarazu.ledger;

import static com.ioxpert.tarazu.Ops.m;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.ioxpert.tarazu.ApiIT;
import com.ioxpert.tarazu.Ops;
import com.ioxpert.tarazu.Seed;
import org.junit.jupiter.api.Test;

/** Per-invoice settlement (ADR 0019): an append-only link from a payment to an invoice, flagged not refused when counters collide. */
class PaymentAllocationIT extends ApiIT {

	private Map<String, Object> creditInvoice(UUID product, long number, long total) {
		Map<String, Object> line = m("productId", product, "qtyMilli", 1000, "unitPricePaise", total, "taxRateBp", 0, "taxPaise", 0, "lineTotalPaise", total);
		return m("series", "S", "number", number, "docType", "retail_invoice", "invoiceDate", "2026-10-17", "subtotalPaise", total, "totalPaise", total, "lines", List.of(line));
	}

	private Map<String, Object> pay(UUID party, long amount) {
		return m("partyId", party, "direction", "in", "mode", "cash", "amountPaise", amount);
	}

	private Map<String, Object> alloc(UUID payment, UUID invoice, long amount) {
		return m("paymentId", payment, "invoiceId", invoice, "amountPaise", amount);
	}

	@Test
	void anAllocationIsStoredOnceAndReplaysDoNotDouble() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID product = UUID.randomUUID(), party = UUID.randomUUID(), invoice = UUID.randomUUID(), payment = UUID.randomUUID();
		var op = d.create("payment_allocation", UUID.randomUUID(), alloc(payment, invoice, 6_000));
		var res = upload(seed, d.product(product, "Rice"), d.party(party, "Ramesh"), d.create("invoice", invoice, creditInvoice(product, 1, 10_000)),
				d.create("payment", payment, pay(party, 6_000)), op);
		assertThat(statusOf(res, 4)).isEqualTo("applied");
		upload(seed, op);
		assertThat(count(seed, "SELECT count(*) FROM payment_allocation")).isEqualTo(1);
		assertThat(count(seed, "SELECT sum(amount_paise) FROM payment_allocation WHERE invoice_id = ?", invoice)).isEqualTo(6_000);
	}

	@Test
	void allocationsBeyondThePaymentAreRefused() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID product = UUID.randomUUID(), party = UUID.randomUUID(), i1 = UUID.randomUUID(), i2 = UUID.randomUUID(), payment = UUID.randomUUID();
		var res = upload(seed, d.product(product, "Rice"), d.party(party, "Ramesh"), d.create("invoice", i1, creditInvoice(product, 1, 10_000)),
				d.create("invoice", i2, creditInvoice(product, 2, 10_000)), d.create("payment", payment, pay(party, 5_000)),
				d.create("payment_allocation", UUID.randomUUID(), alloc(payment, i1, 3_000)),
				d.create("payment_allocation", UUID.randomUUID(), alloc(payment, i2, 2_001)),
				d.create("payment_allocation", UUID.randomUUID(), alloc(payment, i2, 2_000)));
		assertThat(statusOf(res, 5)).isEqualTo("applied");
		assertThat(statusOf(res, 6)).isEqualTo("rejected");
		assertThat(res.get("results").get(6).get("code").asString()).isEqualTo("allocation_exceeds_payment");
		assertThat(statusOf(res, 7)).isEqualTo("applied");
		assertThat(count(seed, "SELECT sum(amount_paise) FROM payment_allocation")).isEqualTo(5_000);
	}

	@Test
	void twoCountersCollectingTheSameBillBothPersistAndTheInvoiceIsFlagged() throws Exception {
		Seed seed = seedTenant();
		var a = new Ops(seed);
		var b = new Ops(seed, addDevice(seed), null);
		UUID product = UUID.randomUUID(), party = UUID.randomUUID(), invoice = UUID.randomUUID(), p1 = UUID.randomUUID(), p2 = UUID.randomUUID();
		upload(seed, a.product(product, "Rice"), a.party(party, "Ramesh"), a.create("invoice", invoice, creditInvoice(product, 1, 10_000)),
				a.khata(UUID.randomUUID(), party, "debit", 10_000));
		var first = upload(seed, a.create("payment", p1, pay(party, 7_000)), a.create("payment_allocation", UUID.randomUUID(), alloc(p1, invoice, 7_000)));
		assertThat(statusOf(first, 1)).isEqualTo("applied");
		var second = upload(seed, b.create("payment", p2, pay(party, 7_000)), b.create("payment_allocation", UUID.randomUUID(), alloc(p2, invoice, 7_000)));
		assertThat(statusOf(second, 1)).as("persisted, not refused").isEqualTo("flagged");
		assertThat(second.get("results").get(1).get("code").asString()).isEqualTo("over_allocated");
		assertThat(count(seed, "SELECT count(*) FROM payment_allocation WHERE invoice_id = ?", invoice)).isEqualTo(2);
		assertThat(inTenant(seed.tenant(), () -> jdbc.queryForList("SELECT kind FROM conflict_flag WHERE status = 'open'", String.class))).containsExactly("over_allocated");
	}

	@Test
	void anAllocationWaitsForItsPaymentAndIsNeverEdited() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID product = UUID.randomUUID(), party = UUID.randomUUID(), invoice = UUID.randomUUID(), payment = UUID.randomUUID(), id = UUID.randomUUID();
		var res = upload(seed, d.product(product, "Rice"), d.party(party, "Ramesh"), d.create("invoice", invoice, creditInvoice(product, 1, 10_000)),
				d.create("payment_allocation", id, alloc(payment, invoice, 1_000)), d.create("payment", payment, pay(party, 1_000)));
		assertThat(statusOf(res, 3)).isEqualTo("applied"); // woken when its payment arrived in the same batch
		assertThat(count(seed, "SELECT count(*) FROM payment_allocation")).isEqualTo(1);
		var upd = upload(seed, d.op("payment_allocation", id, "update", alloc(payment, invoice, 1)));
		assertThat(statusOf(upd, 0)).isEqualTo("rejected");
	}
}
