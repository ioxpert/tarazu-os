import { describe, expect, it } from 'vitest'
import { cessSale, plainSale } from './fixtures'
import { buildReceiptLayout, layoutLines } from './receipt'

const text = (d: typeof cessSale, widthMm: 58 | 80) => layoutLines(buildReceiptLayout(d, { widthMm, lang: 'en' })).join('\n')

describe('cess on receipts', () => {
  it('80 mm: a Cess row in the totals and a cess column in the GST table, within the paper width', () => {
    const lines = layoutLines(buildReceiptLayout(cessSale, { widthMm: 80, lang: 'en' }))
    const t = lines.join('\n')
    expect(t).toMatch(/Cess\s+9\.23/)
    expect(t).toMatch(/CGST\s+7\.68/) // 76 + 692 paise
    expect(lines.find((l) => /^18\.0?0?%?\s/.test(l.trim()) || l.includes('18%'))).toBeTruthy()
    for (const l of lines) expect([...l].length).toBeLessThanOrEqual(48)
  })

  it('58 mm: the compact GST line names the cess', () => {
    const t = text(cessSale, 58)
    expect(t).toMatch(/Cess\s+9\.23/)
    expect(t.replace(/\s+/g, ' ')).toMatch(/12% Cess 9\.23/) // the compact line wraps at 32 columns
  })

  it('a receipt with no cess is unchanged: no Cess row, no cess column', () => {
    for (const w of [58, 80] as const) expect(text(plainSale, w)).not.toMatch(/cess/i)
  })
})
