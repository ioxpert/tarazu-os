package com.ioxpert.tarazu.ledger;

import java.util.Map;
import java.util.Set;

import com.ioxpert.tarazu.identity.Permission;
import com.ioxpert.tarazu.syncgateway.EntityOperationHandler;
import com.ioxpert.tarazu.syncgateway.HandlerResult;
import com.ioxpert.tarazu.syncgateway.InvalidPayloadException;
import com.ioxpert.tarazu.syncgateway.Operation;
import com.ioxpert.tarazu.syncgateway.OperationContext;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

/**
 * Applies part of a customer payment to one credit invoice. Append-only: it explains the khata balance, it never
 * changes it. Only structure is refused (the payment's allocations may not add up to more than the payment). Two
 * counters collecting against the same invoice while offline both persist; the invoice is then flagged
 * `over_allocated` so the owner sees it (ADR 0002: a payment that already happened is not rejected).
 */
@Component
class PaymentAllocationHandler implements EntityOperationHandler {

	private final JdbcClient jdbc;

	PaymentAllocationHandler(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	@Override
	public boolean registersEntity() {
		return false;
	}

	@Override
	public String entityType() {
		return "payment_allocation";
	}

	@Override
	public Set<Permission> permissions(Operation op) {
		return Set.of(Permission.RECORD_PAYMENT, Permission.RECORD_SALE);
	}

	@Override
	public int lockTier() {
		return 81;
	}

	/** Allocations to one invoice contend for the same over-allocation check. */
	@Override
	public String lockKey(Operation op) {
		return op.payload().node().path("invoiceId").asString("");
	}

	@Override
	public HandlerResult handle(Operation op, OperationContext ctx) {
		if (!op.isCreate()) {
			return HandlerResult.rejected("append_only", "An allocation is never edited; it is explained by a new payment");
		}
		var p = op.payload();
		var payment = p.uuid("paymentId");
		var invoice = p.uuid("invoiceId");
		long amount = p.integer("amountPaise");
		if (amount <= 0) {
			throw new InvalidPayloadException("Field 'amountPaise' must be positive");
		}
		ctx.require("payment", payment);
		ctx.require("invoice", invoice);
		long paymentAmount = jdbc.sql("SELECT amount_paise FROM payment WHERE id = :id").param("id", payment)
				.query(Long.class).single();
		long already = jdbc.sql("SELECT coalesce(sum(amount_paise), 0) FROM payment_allocation WHERE payment_id = :id AND id <> :me")
				.param("id", payment).param("me", op.entityId()).query(Long.class).single();
		if (already + amount > paymentAmount) {
			return HandlerResult.rejected("allocation_exceeds_payment",
					"Allocations of payment " + payment + " would be " + (already + amount) + " but the payment is " + paymentAmount);
		}
		jdbc.sql("""
				INSERT INTO payment_allocation (id, tenant_id, store_id, payment_id, invoice_id, amount_paise, device_id, hlc, operation_id)
				VALUES (:id, :tenant, :store, :payment, :invoice, :amount, :device, :hlc, :op)
				ON CONFLICT (tenant_id, id) DO NOTHING
				""").param("id", op.entityId()).param("tenant", op.tenantId()).param("store", op.storeId())
				.param("payment", payment).param("invoice", invoice).param("amount", amount)
				.param("device", op.deviceId()).param("hlc", op.hlc().raw()).param("op", op.operationId()).update();
		evaluateOverAllocation(ctx, invoice);
		return HandlerResult.applied();
	}

	/**
	 * State-based like the credit limit flag: while the allocations to an invoice add up to more than what it put on
	 * credit (its khata debit, else its total) one open flag exists, and it closes when they no longer do.
	 */
	private void evaluateOverAllocation(OperationContext ctx, java.util.UUID invoice) {
		var row = jdbc.sql("""
				SELECT coalesce((SELECT sum(amount_paise) FROM payment_allocation WHERE invoice_id = :id), 0) AS allocated,
				       coalesce((SELECT sum(amount_paise) FROM khata_entry WHERE ref_type = 'invoice' AND ref_id = :id AND direction = 'debit'),
				                (SELECT total_paise FROM invoice WHERE id = :id)) AS due
				""").param("id", invoice).query((rs, n) -> new long[] { rs.getLong("allocated"), rs.getLong("due") }).single();
		if (row[0] > row[1]) {
			ctx.flag("over_allocated", invoice.toString(), "invoice", invoice, Map.of("allocatedPaise", row[0], "duePaise", row[1]));
		}
		else {
			ctx.resolveFlag("over_allocated", invoice.toString(), "Allocations are within what the invoice put on credit");
		}
	}
}
