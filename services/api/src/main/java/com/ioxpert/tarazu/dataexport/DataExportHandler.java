package com.ioxpert.tarazu.dataexport;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

import com.ioxpert.tarazu.syncgateway.EntityOperationHandler;
import com.ioxpert.tarazu.syncgateway.HandlerResult;
import com.ioxpert.tarazu.syncgateway.InvalidPayloadException;
import com.ioxpert.tarazu.syncgateway.Operation;
import com.ioxpert.tarazu.syncgateway.OperationContext;
import com.ioxpert.tarazu.syncgateway.Payload;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

/**
 * An owner took data off a device: a CSV/Excel export or a device backup. The file never reaches the server; this
 * only leaves the audit trail (who, when, what, how much). Create only. No table of its own: the audit row is
 * the record. A missing or non-owner approval is flagged, never rejected (the export already happened).
 */
@Component
class DataExportHandler implements EntityOperationHandler {

	private static final Set<String> KINDS = Set.of("export_csv", "export_excel", "backup");

	@Override
	public String entityType() {
		return "data_export";
	}

	@Override
	public boolean registersEntity() {
		return false;
	}

	@Override
	public HandlerResult handle(Operation op, OperationContext ctx) {
		if (!op.isCreate()) {
			return HandlerResult.rejected("append_only", "An export record is never edited");
		}
		Payload p = op.payload();
		String kind = p.text("kind");
		if (!KINDS.contains(kind)) {
			throw new InvalidPayloadException("Field 'kind' must be one of " + KINDS);
		}
		long rows = p.integer("rowCount", 0);
		if (rows < 0) {
			throw new InvalidPayloadException("Field 'rowCount' must not be negative");
		}
		Map<String, Object> details = new LinkedHashMap<>();
		details.put("kind", kind);
		details.put("rowCount", rows);
		p.optText("scope").ifPresent(s -> details.put("scope", s));
		p.optText("checksum").ifPresent(s -> details.put("checksum", s));
		p.optInteger("schemaVersion").ifPresent(s -> details.put("schemaVersion", s));

		JsonNode approval = p.optObject("approval");
		var approver = approval == null ? null : new Payload(approval).optUuid("approverUserId").orElse(null);
		String reason = approval == null ? null : new Payload(approval).optText("reason").orElse(null);
		boolean approved = approver != null && reason != null && ctx.isActiveOwner(approver);
		ctx.audit("data." + kind, "data_export", op.entityId(), reason, details);
		if (!approved) {
			ctx.flag("approval_required", op.entityId().toString(), "data_export", op.entityId(), Map.of("kind", kind));
		}
		return HandlerResult.applied();
	}
}
