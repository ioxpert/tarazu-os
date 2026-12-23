import { describe, expect, it } from 'vitest'
import { qtyForAmount } from './byAmount'

describe('how much a customer gets for an amount', () => {
  it.each([
    [2000, 4800, 417], // Rs 20 of sugar at Rs 48 a kg: 416.67 g
    [1000, 4000, 250],
    [1000, 6000, 167],
    [5000, 4800, 1042],
    [100, 200_000, 1], // exactly half a gram is one gram
  ])('%i paise at %i paise a kg is %i g', (amount, price, grams) => expect(qtyForAmount(amount, price)).toBe(grams))

  it('is nothing when there is no price, no amount, or less than half a gram', () => {
    expect(qtyForAmount(2000, 0)).toBeNull()
    expect(qtyForAmount(0, 4800)).toBeNull()
    expect(qtyForAmount(100, 500_000)).toBeNull()
    expect(qtyForAmount(Number.NaN, 4800)).toBeNull()
  })
})
