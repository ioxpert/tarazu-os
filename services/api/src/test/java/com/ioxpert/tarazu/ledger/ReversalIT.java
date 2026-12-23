package com.ioxpert.tarazu.ledger;

import static com.ioxpert.tarazu.Ops.m;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.ioxpert.tarazu.AdminSql;
import com.ioxpert.tarazu.ApiIT;
import com.ioxpert.tarazu.Ops;
import com.ioxpert.tarazu.Seed;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;

/** A wrong payment or opening balance is cancelled by an opposite entry that names it; nothing is edited (ADR 0021). */
class ReversalIT extends ApiIT {

	@Autowired Environment env;

	private Seed seed;
	private Ops d;
	private final UUID party = UUID.randomUUID();
	private final UUID payment = UUID.randomUUID();
	private final UUID entry = UUID.randomUUID();

	@BeforeEach
	void aPaymentOf500AgainstADebtOf2000() throws Exception {
		seed = seedTenant();
		d = new Ops(seed);
		var res = upload(seed, d.party(party, "Ramesh"), d.khata(UUID.randomUUID(), party, "debit", 200_000),
				d.create("payment", payment, m("partyId", party, "direction", "in", "mode", "cash", "amountPaise", 50_000)),
				d.create("khata_entry", entry, m("partyId", party, "direction", "credit", "amountPaise", 50_000, "refType", "payment", "refId", payment)));
		for (int i = 0; i < 4; i++) {
			assertThat(statusOf(res, i)).as("op %d", i).isEqualTo("applied");
		}
		assertThat(balance()).isEqualTo(150_000);
	}

	private long balance() {
		return count(seed, "SELECT balance_paise FROM khata_balance WHERE party_id = ?", party);
	}

	private List<String> openFlags() {
		return inTenant(seed.tenant(), () -> jdbc.queryForList("SELECT kind FROM conflict_flag WHERE status = 'open' ORDER BY kind", String.class));
	}

	private Map<String, Object> approval() {
		return m("approverUserId", seed.owner(), "reason", "wrong customer");
	}

	private Map<String, Object> reverseEntry(UUID original, Object... over) {
		var p = m("partyId", party, "direction", "debit", "amountPaise", 50_000, "refType", "reversal", "refId", original, "reversesId", original, "approval", approval());
		p.putAll(m(over));
		return d.create("khata_entry", UUID.randomUUID(), p);
	}

	private Map<String, Object> reversePayment(UUID original, Object... over) {
		var p = m("partyId", party, "direction", "out", "mode", "cash", "amountPaise", 50_000, "reversesId", original, "approval", approval());
		p.putAll(m(over));
		return d.create("payment", UUID.randomUUID(), p);
	}

	@Test
	void aReversalBringsTheBalanceBack() throws Exception {
		var res = upload(seed, reversePayment(payment), reverseEntry(entry));
		for (int i = 0; i < 2; i++) {
			assertThat(statusOf(res, i)).as("op %d", i).isEqualTo("applied");
		}
		assertThat(balance()).isEqualTo(200_000);
		assertThat(openFlags()).isEmpty();
		assertThat(count(seed, "SELECT count(*) FROM khata_entry WHERE reverses_id = ?", entry)).isEqualTo(1);
		assertThat(count(seed, "SELECT count(*) FROM payment WHERE reverses_id = ?", payment)).isEqualTo(1);
		assertThat(count(seed, "SELECT count(*) FROM audit_log WHERE action = 'khata_entry.reversed' AND entity_id = ? AND reason = 'wrong customer'", entry)).isEqualTo(1);
	}

	@Test
	void theSameEntryCannotBeReversedTwice() throws Exception {
		upload(seed, reversePayment(payment), reverseEntry(entry));
		var again = upload(seed, reversePayment(payment), reverseEntry(entry));
		for (int i = 0; i < 2; i++) {
			assertThat(statusOf(again, i)).isEqualTo("rejected");
			assertThat(again.get("results").get(i).get("code").asString()).isEqualTo("already_reversed");
		}
		assertThat(balance()).isEqualTo(200_000);
	}

	@Test
	void aReversalMustMatchPartyAmountAndDirection() throws Exception {
		UUID other = UUID.randomUUID();
		var res = upload(seed, d.party(other, "Suresh"), reverseEntry(entry, "partyId", other), reverseEntry(entry, "amountPaise", 49_999),
				reverseEntry(entry, "direction", "credit"), reversePayment(payment, "mode", "upi"), reversePayment(payment, "partyId", null),
				reversePayment(payment, "direction", "in"));
		for (int i = 1; i < 7; i++) {
			assertThat(res.get("results").get(i).get("code").asString()).as("op %d", i).isEqualTo("reversal_mismatch");
		}
		assertThat(balance()).isEqualTo(150_000);
	}

	@Test
	void aReversalCannotBeReversed() throws Exception {
		var first = reverseEntry(entry);
		upload(seed, first);
		var res = upload(seed, reverseEntry((UUID) first.get("entityId"), "direction", "credit"));
		assertThat(res.get("results").get(0).get("code").asString()).isEqualTo("reversal_mismatch");
	}

	@Test
	void withoutOwnerApprovalItAppliesAndIsFlagged() throws Exception {
		var res = upload(seed, reverseEntry(entry, "approval", m("approverUserId", UUID.randomUUID(), "reason", "x")));
		assertThat(statusOf(res, 0)).isEqualTo("flagged");
		assertThat(balance()).isEqualTo(200_000);
		assertThat(openFlags()).containsExactly("approval_required");
	}

	@Test
	void aReversalThatArrivesFirstWaitsForItsOriginal() throws Exception {
		UUID late = UUID.randomUUID();
		var reversal = d.create("khata_entry", UUID.randomUUID(), m("partyId", party, "direction", "credit", "amountPaise", 7_000, "reversesId", late, "approval", approval()));
		var res = upload(seed, reversal);
		assertThat(statusOf(res, 0)).isEqualTo("deferred");
		upload(seed, d.khata(late, party, "debit", 7_000));
		assertThat(count(seed, "SELECT count(*) FROM khata_entry WHERE reverses_id = ?", late)).isEqualTo(1);
		assertThat(balance()).isEqualTo(150_000);
	}

	@Test
	void entriesStoredBeforeTheyWereTrackedCanBeReversed() throws Exception {
		var admin = AdminSql.of(env);
		admin.execute("ALTER TABLE entity_registry DISABLE TRIGGER USER; ALTER TABLE entity_registry NO FORCE ROW LEVEL SECURITY; DELETE FROM entity_registry WHERE entity_id = '"
				+ entry + "'; ALTER TABLE entity_registry ENABLE TRIGGER USER; ALTER TABLE entity_registry FORCE ROW LEVEL SECURITY");
		String script = new String(getClass().getResourceAsStream("/db/migration/V13__corrections.sql").readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
		admin.execute(script.substring(script.indexOf("-- backfill:begin"), script.indexOf("-- backfill:end")));
		assertThat(statusOf(upload(seed, reverseEntry(entry)), 0)).isEqualTo("applied");
	}
}
