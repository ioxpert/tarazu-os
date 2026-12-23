package com.ioxpert.tarazu.ledger;

import java.util.Map;
import java.util.Objects;
import java.util.UUID;

import com.ioxpert.tarazu.syncgateway.Approvals;
import com.ioxpert.tarazu.syncgateway.HandlerResult;
import com.ioxpert.tarazu.syncgateway.Operation;
import com.ioxpert.tarazu.syncgateway.OperationContext;
import org.springframework.jdbc.core.simple.JdbcClient;

/**
 * Cancelling a payment or a khata entry with an opposite one ({@code reversesId}). Structure is enforced here: it must
 * mirror its original exactly, once, or the two would not cancel out. Whether the owner agreed is only flagged.
 */
final class Reversals {

	private Reversals() {
	}

	/** Null when the operation is not a reversal or is a valid one. {@code expected}: the original's columns. */
	static HandlerResult check(JdbcClient jdbc, OperationContext ctx, Operation op, String table, Map<String, Object> expected) {
		UUID original = op.payload().optUuid("reversesId").orElse(null);
		if (original == null) {
			return null;
		}
		ctx.require(table, original);
		Map<String, Object> row = jdbc.sql("SELECT * FROM " + table + " WHERE id = :id").param("id", original).query().singleRow();
		boolean mirrors = row.get("reverses_id") == null
				&& expected.entrySet().stream().allMatch(e -> Objects.equals(row.get(e.getKey()), e.getValue()));
		if (!mirrors) {
			return HandlerResult.rejected("reversal_mismatch", "A reversal must be the exact opposite of the entry it cancels");
		}
		boolean taken = jdbc.sql("SELECT count(*) FROM " + table + " WHERE reverses_id = :id AND id <> :self").param("id", original)
				.param("self", op.entityId()).query(Long.class).single() > 0;
		return taken ? HandlerResult.rejected("already_reversed", "This entry was already cancelled") : null;
	}

	static void review(OperationContext ctx, Operation op, String table) {
		UUID original = op.payload().optUuid("reversesId").orElse(null);
		if (original == null) {
			return;
		}
		ctx.audit(table + ".reversed", table, original, Approvals.reason(op.payload()), Map.of("reversalId", op.entityId().toString()));
		if (!Approvals.valid(ctx, op.payload())) {
			ctx.flag("approval_required", op.entityId().toString(), table, op.entityId(), Map.of("reversal", true));
		}
	}
}
