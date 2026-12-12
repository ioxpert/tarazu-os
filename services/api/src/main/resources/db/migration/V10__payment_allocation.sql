-- Per-invoice settlement (ADR 0019). A payment received from a customer can be applied to specific credit invoices.
-- Append-only link: it never edits the payment, the invoice or the khata entry. khata_balance stays sum(debit) - sum(credit);
-- an allocation only explains which bill a payment cleared. Unallocated money stays "advance on account".
CREATE TABLE payment_allocation (
    id           uuid        NOT NULL,
    tenant_id    uuid        NOT NULL REFERENCES tenant (id),
    store_id     uuid        NOT NULL,
    payment_id   uuid        NOT NULL,
    invoice_id   uuid        NOT NULL,
    amount_paise bigint      NOT NULL CHECK (amount_paise > 0),
    device_id    uuid        NOT NULL,
    hlc          text        NOT NULL,
    operation_id uuid        NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (tenant_id, store_id)   REFERENCES store (tenant_id, id),
    FOREIGN KEY (tenant_id, device_id)  REFERENCES device (tenant_id, id),
    FOREIGN KEY (tenant_id, payment_id) REFERENCES payment (tenant_id, id),
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoice (tenant_id, id)
);
ALTER TABLE payment_allocation ADD PRIMARY KEY (tenant_id, id);
CREATE INDEX payment_allocation_invoice_idx ON payment_allocation (tenant_id, invoice_id);
CREATE INDEX payment_allocation_payment_idx ON payment_allocation (tenant_id, payment_id);
SELECT tarazu_enable_tenant_rls('payment_allocation');
SELECT tarazu_make_append_only('payment_allocation');
GRANT SELECT, INSERT ON payment_allocation TO ${app_role};
