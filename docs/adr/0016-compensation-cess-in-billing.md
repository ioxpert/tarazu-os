# ADR 0016: Compensation cess in billing

Status: accepted

## Context
`tax_rule.cess_bp` has been synced to devices since ADR 0003 but never applied (ADR 0009 open question). Lines for cess-bearing
goods (aerated drinks, tobacco, some vehicles) were therefore under-taxed, and the GST summary (spec slice 3) could not report cess.

## Decision
- **Rate source.** Cess comes only from the tax rule resolved for the line's HSN on the bill date (same longest-prefix, latest
  effective date rule as GST). The merchant's own fallback rate on an item is GST only. Composition and non-GST merchants charge no cess.
- **Base.** Cess is ad valorem on the TAXABLE value, like GST. An inclusive price contains both:
  `gst = round(net * r / (10000 + r + c))`, `cess = round(net * c / (10000 + r + c))`, `taxable = net - gst - cess`.
  An exclusive price adds both on top. Each part is rounded on its own. With c = 0 the results are identical to before.
- **`taxPaise` keeps meaning "all indirect tax on the line".** It is GST plus cess, so the document equations the server and
  every report already use (`sum(lineTotal) = subtotal + tax`, header tax = sum of line tax) do not change. The cess part is
  stored beside it: invoice lines get `cess_rate_bp` and `cess_paise` (migration V9, default 0, so old rows read as no cess);
  credit-note lines carry `cessRateBp` and `cessPaise`. GST alone is `taxPaise - cessPaise`.
- **Returns** reverse cess in proportion, with the same cumulative proration as tax: the credit for a return is
  `C(q0 + q) - C(q0)` and the return that reaches the invoiced quantity takes exactly what is left, so any sequence of
  partial returns reverses every paisa of cess and never more (property-tested).
- **Server** stores the columns and flags, never refuses: `cess_rate_mismatch` (a tax invoice whose cess rate differs from the
  rule's on the bill date, like `tax_rate_mismatch` for GST) and `cess_inconsistent` (cess larger than the tax, or cess with no rate).
  There is deliberately no database CHECK for that: a sale that already happened is not rejected (ADR 0002).
- **Receipts** show a Cess row in the totals and, when any line carries cess, a cess column (80 mm) or a "+12% Cess" part
  (58 mm) in the GST breakup. Receipts without cess are unchanged. CGST and SGST are half of the GST only.
- The tax breakup groups by GST rate AND cess rate.

## Not covered
- Fixed per-unit cess (tobacco, pan masala: rupees per 1000 sticks). `tax_rule` has only a percentage. A fixed-amount cess needs
  a rule column and a quantity basis; until then such items must carry their cess in the price.
- Cess on purchases (input credit).
- Rows written before this change have no cess; nothing is backfilled.
