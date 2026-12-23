# 0021. Corrections: opposite entries and returns to a supplier

Date: 2026-12-23. Status: accepted.

## Context
Ledgers and documents are append-only (ADR 0002). A bill had a correction (the credit note); a payment entered for the
wrong customer, a wrong earlier balance and goods sent back to a supplier had none.

## Decision
**Reversal.** `payment` and `khata_entry` take an optional `reversesId`: the entry this one cancels. It must have the same
party (and bill, and mode) and amount, the opposite direction, and an entry is cancelled at most once; a reversal cannot
be reversed. These are structural, so breaking them is a rejection (`reversal_mismatch`, `already_reversed`): two entries
that do not mirror each other would leave a wrong balance. A missing owner approval is flagged, never rejected.
Khata entries are now in `entity_registry`, so a reversal waits for its original.

The counter offers it only for a payment or earlier balance typed in by hand. What a bill, return or purchase wrote is
corrected by its own document. Both lines stay on the statement. Reports take a reversal off the side its original was
on, and the age of a debt ignores the pair.

**Cash.** A reversal moves the drawer only when its original was counted in the shift that is still open at the counter
that took it. The server uses the same rule when it checks a shift close.

**Return to a supplier.** `purchase_return` is an immutable document with its own series (`A1R-26-27`, ADR 0020), against
one purchase receipt. Stock leaves through `stock_movement` (reason `purchase_return`). Its value is either a debit on the
supplier's khata or a `payment` in carrying `purchaseReturnId`. A reused number is rejected; more returned than received,
a wrong total and a missing approval are applied and flagged. The counter does not allow more than is left.

## Consequences
The purchase price of an item does not change on a return. Input tax credit on returned goods is not worked out here.
