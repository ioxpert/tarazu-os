import { describe, expect, it } from 'vitest'
import type { CatalogueItem } from '../catalogue/types'
import { mkItem } from '../catalogue/testkit'
import { priceCart } from './calc'
import { aboveMrp, priceAboveMrp } from './mrp'
import { cartLineFromItem } from './pricing'
import type { CartLine, Discount } from './types'

const ctx = { rules: [], gstMode: 'regular' as const, onDate: '2026-12-23' }
const biscuit = (over: Partial<CatalogueItem> = {}) => mkItem({ id: 'b1', name: 'Biscuit', loose: false, mrpPaise: 5000, retailPaise: 5000, taxInclusive: true, taxRateBp: 1800, hsn: null, ...over })
const line = (item: CatalogueItem, price: number, over: Partial<CartLine> = {}): CartLine => ({ ...cartLineFromItem(item, { qtyMilli: 1000, manualUnitPricePaise: price, ...ctx })!, ...over })
const above = (l: CartLine, billDiscount: Discount | null = null) => aboveMrp(l, priceCart({ lines: [l], billDiscount }, { ...ctx, rounding: 'nearest_rupee' }).lines[0])

describe('selling above the MRP', () => {
  it('warns above it, not at it', () => {
    expect(above(line(biscuit(), 5100))).toBe(true)
    expect(above(line(biscuit(), 5000))).toBe(false)
  })

  it('a discount on the item or on the bill that brings it down to the MRP clears it', () => {
    expect(above(line(biscuit(), 5500, { discount: { kind: 'amount', paise: 500 } }))).toBe(false)
    expect(above(line(biscuit(), 5500), { kind: 'amount', paise: 500 })).toBe(false)
    expect(above(line(biscuit(), 5500), { kind: 'amount', paise: 400 })).toBe(true)
  })

  it('counts the tax a price does not include', () => {
    const plusTax = biscuit({ taxInclusive: false })
    expect(above(line(plusTax, 4300))).toBe(true) // 50.74 with GST
    expect(above(line(plusTax, 4237))).toBe(false) // 49.9966
  })

  it('compares each piece, however many are sold', () => {
    expect(above(line(biscuit(), 5000, { qtyMilli: 12_000 }))).toBe(false)
    expect(above(line(biscuit(), 5002, { qtyMilli: 12_000 }))).toBe(true)
  })

  it('never warns for loose items, items without MRP, or a line saved before MRP was kept', () => {
    expect(above(line(biscuit({ loose: true }), 9000))).toBe(false)
    expect(above(line(biscuit({ mrpPaise: null }), 9000))).toBe(false)
    const old = line(biscuit(), 9000)
    delete old.mrpPaise
    expect(above(old)).toBe(false)
  })

  it('says the same for a price that is not on a bill yet', () => {
    expect(priceAboveMrp(biscuit(), 5100, ctx)).toBe(true)
    expect(priceAboveMrp(biscuit(), 5000, ctx)).toBe(false)
    expect(priceAboveMrp(biscuit({ taxInclusive: false }), 4300, ctx)).toBe(true)
    expect(priceAboveMrp(biscuit({ taxInclusive: false }), 4300, { ...ctx, gstMode: 'non_gst' })).toBe(false)
    expect(priceAboveMrp(biscuit({ loose: true }), 9000, ctx)).toBe(false)
  })
})
