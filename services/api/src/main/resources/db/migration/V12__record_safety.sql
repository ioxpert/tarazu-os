-- No lost or wrong records (ADR 0002, ADR 0013 rejected-operation-recovery).

-- An owner can leave out an entry that cannot be fixed. It is never applied and never asked about again.
ALTER TABLE operation_result DROP CONSTRAINT operation_result_status_check;
ALTER TABLE operation_result ADD CONSTRAINT operation_result_status_check
    CHECK (status IN ('applied', 'flagged', 'deferred', 'rejected', 'dismissed'));
CREATE INDEX operation_result_dismissed_idx ON operation_result (tenant_id, operation_id) WHERE status = 'dismissed';
-- every phone asks for this list when it starts
CREATE INDEX operation_result_rejected_idx ON operation_result (tenant_id, operation_id) WHERE status = 'rejected';

-- Stock and khata entries now wait for the document they name, so documents stored before today must be known too.
-- FORCE RLS also applies to the owner, which would make the backfill see no rows.
-- backfill:begin
ALTER TABLE entity_registry NO FORCE ROW LEVEL SECURITY;
ALTER TABLE payment NO FORCE ROW LEVEL SECURITY;
ALTER TABLE credit_note NO FORCE ROW LEVEL SECURITY;
ALTER TABLE purchase_receipt NO FORCE ROW LEVEL SECURITY;
INSERT INTO entity_registry (tenant_id, entity_type, entity_id, operation_id)
    SELECT tenant_id, 'payment', id, operation_id FROM payment
    UNION ALL SELECT tenant_id, 'credit_note', id, operation_id FROM credit_note
    UNION ALL SELECT tenant_id, 'purchase_receipt', id, operation_id FROM purchase_receipt
    ON CONFLICT DO NOTHING;
ALTER TABLE purchase_receipt FORCE ROW LEVEL SECURITY;
ALTER TABLE credit_note FORCE ROW LEVEL SECURITY;
ALTER TABLE payment FORCE ROW LEVEL SECURITY;
ALTER TABLE entity_registry FORCE ROW LEVEL SECURITY;
-- backfill:end
