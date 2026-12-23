import type { CatalogueItem } from '../catalogue/types'
import { resolveLineTax, type TaxRule } from './tax'
import type { CartLine, GstMode, PricedLine } from './types'

/** What the customer pays for each piece, after discounts and with tax, is more than the MRP (a paisa of rounding aside). */
export function aboveMrp(line: Pick<CartLine, 'mrpPaise'>, priced: Pick<PricedLine, 'lineTotalPaise' | 'qtyMilli'>): boolean {
  return line.mrpPaise != null && priced.lineTotalPaise * 1000 > (line.mrpPaise + 1) * priced.qtyMilli
}

/** The same for a price typed for an item. A loose item has no printed MRP: what is saved there is a shop rate. */
export function priceAboveMrp(
  item: Pick<CatalogueItem, 'loose' | 'mrpPaise' | 'taxInclusive' | 'taxRateBp' | 'hsn'>,
  pricePaise: number | null | undefined,
  { rules, gstMode, onDate }: { rules: readonly TaxRule[]; gstMode: GstMode; onDate: string },
): boolean {
  if (item.loose || item.mrpPaise == null || pricePaise == null) return false
  const tax = item.taxInclusive || gstMode !== 'regular' ? null : resolveLineTax(item, rules, onDate)
  const bp = tax ? tax.rateBp + tax.cessRateBp : 0
  return pricePaise * (10_000 + bp) > (item.mrpPaise + 1) * 10_000
}
