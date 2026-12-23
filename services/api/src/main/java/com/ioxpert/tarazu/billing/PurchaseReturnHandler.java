package com.ioxpert.tarazu.billing;

import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import com.ioxpert.tarazu.identity.Permission;
import com.ioxpert.tarazu.syncgateway.Approvals;
import com.ioxpert.tarazu.syncgateway.EntityOperationHandler;
import com.ioxpert.tarazu.syncgateway.HandlerResult;
import com.ioxpert.tarazu.syncgateway.InvalidPayloadException;
import com.ioxpert.tarazu.syncgateway.Operation;
import com.ioxpert.tarazu.syncgateway.OperationContext;
import com.ioxpert.tarazu.syncgateway.Payload;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Goods sent back to the supplier (ADR 0021): a numbered document against the receipt it corrects. The goods have
 * already left the shop, so only a reused number is refused; everything doubtful is applied and flagged.
 */
@Component
class PurchaseReturnHandler implements EntityOperationHandler {

	private final JdbcClient jdbc;
	private final JsonMapper json;

	PurchaseReturnHandler(JdbcClient jdbc, JsonMapper json) {
		this.jdbc = jdbc;
		this.json = json;
	}

	@Override
	public String entityType() {
		return "purchase_return";
	}

	@Override
	public Set<Permission> permissions(Operation op) {
		return Set.of(Permission.RECORD_PURCHASE);
	}

	@Override
	public HandlerResult handle(Operation op, OperationContext ctx) {
		if (!op.isCreate()) {
			return HandlerResult.rejected("immutable_document", "A finalised purchase return cannot be changed");
		}
		var p = op.payload();
		String series = p.text("series");
		long number = p.integer("number");
		long total = p.integer("totalPaise");
		String reason = p.text("reason");
		if (number <= 0 || total < 0) {
			throw new InvalidPayloadException("Fields 'number' must be positive and 'totalPaise' must not be negative");
		}
		UUID receipt = p.uuid("receiptId");
		UUID supplier = p.optUuid("supplierId").orElse(null);
		ctx.require("purchase_receipt", receipt);
		if (supplier != null) {
			ctx.require("party", supplier);
		}
		var products = new LinkedHashSet<UUID>();
		long lineSum = 0;
		boolean badLine = false;
		if (p.has("lines")) {
			for (JsonNode n : p.array("lines")) {
				Payload l = new Payload(n);
				products.add(l.uuid("productId"));
				long lineTotal = l.integer("lineTotalPaise");
				badLine |= l.integer("qtyMilli") <= 0 || l.integer("unitCostPaise") < 0 || lineTotal < 0;
				lineSum += lineTotal;
			}
			ctx.requireAll("product", products);
		}
		UUID existing = jdbc.sql("SELECT id FROM purchase_return WHERE series = :s AND number = :n").param("s", series)
				.param("n", number).query(UUID.class).optional().orElse(null);
		if (existing != null) {
			return existing.equals(op.entityId()) ? HandlerResult.applied() : HandlerResult.rejected("duplicate_purchase_return_number",
					"Purchase return number %s/%d already belongs to another return".formatted(series, number));
		}
		jdbc.sql("""
				INSERT INTO purchase_return (id, tenant_id, store_id, device_id, series, number, receipt_id, supplier_id, return_date,
				                             reason, total_paise, lines, approval, hlc, operation_id, created_at)
				VALUES (:id, :tenant, :store, :device, :series, :number, :receipt, :supplier, :date, :reason, :total,
				        CAST(:lines AS jsonb), CAST(:approval AS jsonb), :hlc, :op, :at)
				""").param("id", op.entityId()).param("tenant", op.tenantId()).param("store", op.storeId())
				.param("device", op.deviceId()).param("series", series).param("number", number).param("receipt", receipt)
				.param("supplier", supplier).param("date", p.date("returnDate")).param("reason", reason).param("total", total)
				.param("lines", p.has("lines") ? json.writeValueAsString(p.array("lines")) : "[]")
				.param("approval", Approvals.json(p, json)).param("hlc", op.hlc().raw()).param("op", op.operationId())
				.param("at", java.sql.Timestamp.from(op.hlc().instant())).update();

		String id = op.entityId().toString();
		ctx.audit("purchase_return.issued", "purchase_receipt", receipt, reason, Map.of("purchaseReturnId", id, "totalPaise", total));
		if (!Approvals.valid(ctx, p)) {
			ctx.flag("approval_required", id, "purchase_return", op.entityId(), Map.of("purchaseReturn", true));
		}
		if (p.has("lines") && lineSum != total) {
			ctx.flag("purchase_total_mismatch", id, "purchase_return", op.entityId(), Map.of("lineSumPaise", lineSum, "totalPaise", total));
		}
		if (badLine) {
			ctx.flag("purchase_line_invalid", id, "purchase_return", op.entityId(), Map.of());
		}
		reviewQuantities(ctx, receipt, products);
		return HandlerResult.applied();
	}

	/** Over every return of the receipt, this one included: more of an item went back than came in. */
	private void reviewQuantities(OperationContext ctx, UUID receipt, Set<UUID> products) {
		Map<String, Long> received = quantities("SELECT lines::text FROM purchase_receipt WHERE id = :id", receipt);
		Map<String, Long> returned = quantities("SELECT lines::text FROM purchase_return WHERE receipt_id = :id", receipt);
		for (UUID product : products) {
			long in = received.getOrDefault(product.toString(), 0L);
			long out = returned.getOrDefault(product.toString(), 0L);
			if (out > in) {
				ctx.flag("purchase_return_exceeds_received", receipt + ":" + product, "purchase_receipt", receipt,
						Map.of("productId", product.toString(), "receivedQtyMilli", in, "returnedQtyMilli", out));
			}
		}
	}

	private Map<String, Long> quantities(String sql, UUID receipt) {
		Map<String, Long> out = new HashMap<>();
		for (String raw : jdbc.sql(sql).param("id", receipt).query(String.class).list()) {
			for (JsonNode n : json.readTree(raw)) {
				if (n.path("productId").isString() && n.path("qtyMilli").isIntegralNumber()) {
					out.merge(n.path("productId").stringValue().toLowerCase(java.util.Locale.ROOT), n.path("qtyMilli").longValue(), Long::sum);
				}
			}
		}
		return out;
	}
}
