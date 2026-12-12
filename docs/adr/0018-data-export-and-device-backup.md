# ADR 0018: Data export and device backup

Status: accepted

## Context
`docs/specs/phase1-gap-slices.md` slice 4: an owner can take data off the device (ADR 0006 promises this after a revocation) and keep a backup, and every such action is visible to the owner.

## Decision
- **Where:** Settings > Data. Export CSV (zip), Export Excel, Backup now, and "Check a backup file". Each of the first three needs the owner PIN and a reason through the existing offline `ApprovalModal` (ADR 0005/0008). The GST screen also offers an Excel workbook of its four files (no PIN, it is a report already on screen).
- **Export contents:** items (with stock), parties (with khata balance), invoices, invoice lines, credit notes, payments, khata entries, purchases. Money is rupees with 2 decimals, quantities are units, document numbers are the printed ones, so an exported total equals the screen (tested). Excel and the zip are written by small dependency-free writers (`src/export/zip.ts`, `xlsx.ts`, stored not compressed). Text starting with `= + - @` is escaped in CSV, and workbook text is always an inline string, never a formula.
- **Stock movements are not exported.** The device has balances (`stock_balance`) but not the per-movement history: `op_log` is insert-only in PowerSync and only holds what has not uploaded. A movement ledger needs a synced read table; separate slice.
- **Backup file:** newline-delimited JSON. Header (format, version, schema version, time, row counts per table), one line per row, then a footer with the SHA-256 of every byte before it. It holds the local read model plus the **upload queue** (`ps_crud`), the only place unsent operations exist. It deliberately leaves out the cached owner-PIN verifiers (`approver`): a 4-digit PIN behind a salted hash is brute-forceable offline. Saved with the File System Access API where there is one, else a download.
- **Verify only:** "valid, schema N, M operations waiting", or the reason it is refused (not a backup, cut short, checksum mismatch, newer schema, row-count mismatch). **Restore into a live device is not built**: replaying must keep operation ids and idempotency keys intact (rule 5) and is its own slice.
- **Audit:** each action writes a normal `data_export` operation (kind, scope, row count, backup checksum, schema version, the approver and reason). The server (`dataexport` module) turns it into an `audit_log` row; no table of its own. A missing or non-owner approval is flagged `approval_required`, never rejected, because the export already happened (rule: flag policy, reject only structure). The file itself never reaches the server (rule 10).
- **Not freezing the UI:** reads are chunked (2000 rows) and yield between chunks; a 100k-row export and backup is tested. A worker would also move the zip/JSON building off the main thread and is a follow-up if a real device needs it.

## Consequences
- A backup holds personal data (customer names, phones) and sits wherever the owner saves it. The owner PIN and the audit row are the controls; encryption of the file is a follow-up.
- The unit tests run against `op_log` as a real table; the e2e test covers the real `ps_crud` path.
