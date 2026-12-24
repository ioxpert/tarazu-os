import { describe, expect, it } from 'vitest'
import { cessSale, plainSale } from './fixtures'
import { textWidth } from './format'
import { buildReceiptLayout, layoutLines } from './receipt'

const text = (state: string | null, widthMm: 58 | 80, sale = cessSale) =>
  layoutLines(buildReceiptLayout({ ...sale, business: { ...sale.business, gstin: '27AAPFU0939F1ZV' }, customerGstin: state && `${state}BBBBB1111B1Z5` }, { widthMm, lang: 'en' }))

describe('a GST-registered customer on the receipt', () => {
  it.each([58, 80] as const)('%s mm: another state is charged IGST, in the same columns', (w) => {
    const lines = text('07', w)
    expect(lines.join('\n')).toContain('07BBBBB1111B1Z5')
    expect(lines.join('\n')).toContain('IGST')
    expect(lines.join('\n')).not.toMatch(/CGST|SGST/)
    for (const l of lines) expect(textWidth(l)).toBeLessThanOrEqual(w === 80 ? 48 : 32)
  })
  it('the same state, or nobody registered, keeps CGST and SGST', () => {
    for (const state of ['27', null]) {
      const t = text(state, 80).join('\n')
      expect(t).toMatch(/CGST[\s\S]*SGST/)
      expect(t).not.toContain('IGST')
    }
  })
  it('a receipt saved before this has no customer GSTIN line', () => {
    expect(layoutLines(buildReceiptLayout(plainSale, { widthMm: 80, lang: 'en' })).filter((l) => l.includes('GSTIN')).length).toBeLessThanOrEqual(1)
  })
})
