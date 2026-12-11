# ADR 0017: GST summary and HSN export are computed on the device

Status: accepted

## Context
Merchants hand their accountant a monthly or quarterly GST summary (PRD Phase 1, `docs/specs/phase1-gap-slices.md` slice 3). Every number comes from bills, credit notes and the tax rules that are already synced to the device.

## Decision
- Computed locally with SQL over `invoice`, `invoice_line`, `credit_note.lines`, `party`, `product` and `tax_rule` (`apps/web/src/gst/summary.ts`). No server work, so it works offline and with other counters' bills after sync. Nothing here touches the sale path.
- Period: tax invoices by `invoice_date`, credit notes by the IST day they were made (their invoice may be from an earlier period, so the return is netted in the period of the return, as GSTR-1 does).
- GST of a line = `tax_paise - cess_paise` (ADR 0016). B2B (customer has a GSTIN): CGST/SGST when the customer's GSTIN state equals the business state, IGST when it differs. B2C: the customer's state is not recorded, so a bill is treated as sold within the business state and the screen says how many bills that covers. CGST gets the rounded-down half and SGST the rest.
- Bills of supply and retail invoices carry no tax: shown as a "not taxable" total. A composition merchant sees only that total.
- HSN summary is net of returns, grouped by HSN, unit and rate. Items without an HSN are counted in a warning, not hidden. HSN descriptions come from the matching `tax_rule` row when the device has one.
- The totals reconcile: `Σ bills − Σ credit notes = taxable + GST + cess + round-off + not taxable`, checked by a test. Cash round-off is its own line.
- Export: CSV per section (b2b, b2cs, cdnr, hsn) in the column order of the GST offline tool's templates, rupees with 2 decimals, `dd-MMM-yyyy` dates, a BOM for Excel, and cell values that start with `= + - @` are escaped. Print/PDF through the browser's print. Excel and backup are the shared export slice.

## Consequences
- The CSV headers follow the offline-tool templates from memory. An accountant must import one file before anyone relies on it.
- An inter-state B2C sale above the invoice-value limit needs the customer's state; not captured yet, so it is reported as intra-state.
- Credit notes to unregistered customers are netted in the totals but only registered-customer notes are in the `cdnr` file.
