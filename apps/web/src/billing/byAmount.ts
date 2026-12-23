import { mulDivRound } from '../catalogue/uom'

/** How much a customer gets for an amount, in thousandths of the base unit (grams for kg). Null when that is nothing. */
export function qtyForAmount(amountPaise: number, unitPricePaise: number): number | null {
  if (!(amountPaise > 0) || !(unitPricePaise > 0)) return null
  return mulDivRound(amountPaise, 1000, unitPricePaise) || null
}
