-- Correcting money and purchases without editing them (ADR 0021 corrections).

-- A wrong payment or khata entry is cancelled by its exact opposite, once.
ALTER TABLE khata_entry ADD COLUMN reverses_id uuid;
ALTER TABLE khata_entry ADD FOREIGN KEY (tenant_id, reverses_id) REFERENCES khata_entry (tenant_id, id);
CREATE UNIQUE INDEX khata_entry_reverses_uq ON khata_entry (tenant_id, reverses_id) WHERE reverses_id IS NOT NULL;
ALTER TABLE payment ADD COLUMN reverses_id uuid;
ALTER TABLE payment ADD FOREIGN KEY (tenant_id, reverses_id) REFERENCES payment (tenant_id, id);
CREATE UNIQUE INDEX payment_reverses_uq ON payment (tenant_id, reverses_id) WHERE reverses_id IS NOT NULL;

-- Goods sent back to the supplier.
CREATE TABLE purchase_return (
    id            uuid        NOT NULL,
    tenant_id     uuid        NOT NULL REFERENCES tenant (id),
    store_id      uuid        NOT NULL,
    device_id     uuid        NOT NULL,
    series        text        NOT NULL,
    number        bigint      NOT NULL CHECK (number > 0),
    receipt_id    uuid        NOT NULL,
    supplier_id   uuid,
    return_date   date        NOT NULL,
    reason        text        NOT NULL CHECK (length(btrim(reason)) > 0),
    total_paise   bigint      NOT NULL CHECK (total_paise >= 0),
    lines         jsonb       NOT NULL DEFAULT '[]',
    approval      jsonb,
    hlc           text        NOT NULL,
    operation_id  uuid        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, series, number),
    FOREIGN KEY (tenant_id, store_id)    REFERENCES store (tenant_id, id),
    FOREIGN KEY (tenant_id, device_id)   REFERENCES device (tenant_id, id),
    FOREIGN KEY (tenant_id, receipt_id)  REFERENCES purchase_receipt (tenant_id, id),
    FOREIGN KEY (tenant_id, supplier_id) REFERENCES party (tenant_id, id)
);
CREATE INDEX purchase_return_receipt_idx ON purchase_return (tenant_id, receipt_id);
SELECT tarazu_enable_tenant_rls('purchase_return');
SELECT tarazu_make_append_only('purchase_return');
GRANT SELECT, INSERT ON purchase_return TO ${app_role};

-- Money the supplier gave back belongs to the return, so it is not mistaken for a customer's payment.
ALTER TABLE payment ADD COLUMN purchase_return_id uuid;
ALTER TABLE payment ADD FOREIGN KEY (tenant_id, purchase_return_id) REFERENCES purchase_return (tenant_id, id);

-- Every counter asks which documents got another number (GET /v1/sync/renumbered).
CREATE INDEX audit_log_reapplied_idx ON audit_log (tenant_id, occurred_at DESC) WHERE action = 'operation.reapplied';

-- A reversal waits for the entry it cancels, so entries stored before today must be known too (see V12).
-- backfill:begin
ALTER TABLE entity_registry NO FORCE ROW LEVEL SECURITY;
ALTER TABLE khata_entry NO FORCE ROW LEVEL SECURITY;
INSERT INTO entity_registry (tenant_id, entity_type, entity_id, operation_id)
    SELECT tenant_id, 'khata_entry', id, operation_id FROM khata_entry
    ON CONFLICT DO NOTHING;
ALTER TABLE khata_entry FORCE ROW LEVEL SECURITY;
ALTER TABLE entity_registry FORCE ROW LEVEL SECURITY;
-- backfill:end
