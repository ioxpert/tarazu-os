-- Compensation cess on a sale line (docs/adr/0016). tax_paise stays "all indirect tax on the line" (GST + cess), so the
-- document equations the server already checks do not change; cess_paise is the cess part of it and cess_rate_bp its rate.
-- Existing rows have no cess.
ALTER TABLE invoice_line
    ADD COLUMN cess_rate_bp int    NOT NULL DEFAULT 0 CHECK (cess_rate_bp BETWEEN 0 AND 10000),
    ADD COLUMN cess_paise   bigint NOT NULL DEFAULT 0 CHECK (cess_paise >= 0);
-- cess_paise <= tax_paise is NOT a constraint: a sale that already happened is never refused, an inconsistent line is flagged.
