package com.ioxpert.tarazu.dataexport;

import static com.ioxpert.tarazu.Ops.m;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;

import com.ioxpert.tarazu.ApiIT;
import com.ioxpert.tarazu.Ops;
import com.ioxpert.tarazu.Seed;
import org.junit.jupiter.api.Test;

/** An export or backup leaves an audit row; a missing owner approval is flagged, never refused. */
class DataExportIT extends ApiIT {

	@Test
	void anApprovedExportIsAuditedWithItsDetails() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID id = UUID.randomUUID();
		var res = upload(seed, d.create("data_export", id, m("kind", "export_csv", "scope", "invoices", "rowCount", 42,
				"approval", m("approverUserId", seed.owner(), "reason", "for the accountant"))));
		assertThat(statusOf(res, 0)).isEqualTo("applied");
		assertThat(count(seed, "SELECT count(*) FROM audit_log WHERE action = 'data.export_csv' AND entity_id = ? AND reason = 'for the accountant'", id)).isEqualTo(1);
		var details = inTenant(seed.tenant(), () -> jdbc.queryForObject("SELECT details::text FROM audit_log WHERE entity_id = ?", String.class, id));
		assertThat(json.readTree(details).get("rowCount").asLong()).isEqualTo(42);
	}

	@Test
	void aBackupWithoutAnOwnerApprovalIsFlaggedButStillAudited() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID id = UUID.randomUUID();
		var res = upload(seed, d.create("data_export", id, m("kind", "backup", "checksum", "ab12", "schemaVersion", 1,
				"approval", m("approverUserId", UUID.randomUUID(), "reason", "not an owner"))));
		assertThat(statusOf(res, 0)).isEqualTo("flagged");
		assertThat(count(seed, "SELECT count(*) FROM audit_log WHERE action = 'data.backup' AND entity_id = ?", id)).isEqualTo(1);
	}

	@Test
	void anUnknownKindIsRejectedAndReplaysDoNotDoubleLog() throws Exception {
		Seed seed = seedTenant();
		var d = new Ops(seed);
		UUID id = UUID.randomUUID();
		var bad = upload(seed, d.create("data_export", UUID.randomUUID(), m("kind", "sell_to_third_party")));
		assertThat(statusOf(bad, 0)).isEqualTo("rejected");
		var op = d.create("data_export", id, m("kind", "export_excel", "approval", m("approverUserId", seed.owner(), "reason", "r")));
		upload(seed, op);
		upload(seed, op);
		assertThat(count(seed, "SELECT count(*) FROM audit_log WHERE action = 'data.export_excel' AND entity_id = ?", id)).isEqualTo(1);
	}
}
