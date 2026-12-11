import { describe, expect, it } from 'vitest'
import { gstCsv, offlineDate } from './export'
import type { GstSummary } from './summary'

const base = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0, cessPaise: 0, taxablePaise: 0, rateBp: 1800, cessRateBp: 0 }
const s = {
  businessState: '27',
  b2c: [{ ...base, taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900 }],
  b2b: [{ ...base, invoiceId: 'i', label: 'INV-1', date: '2026-10-05', gstin: '07BBBBB1111B1Z5', partyName: '=cmd|"x", Inc', placeOfSupply: '07', invoiceValuePaise: 11800, taxablePaise: 10000, igstPaise: 1800 }],
  creditNotes: [],
  hsn: [{ ...base, hsn: '1905', description: 'Biscuits', unit: 'packet', qtyMilli: 2500, totalValuePaise: 11800, taxablePaise: 10000, igstPaise: 1800 }],
} as unknown as GstSummary

describe('GST CSV export', () => {
  it('formats dates and amounts like the offline tool and starts with a BOM', () => {
    expect(offlineDate('2026-10-05')).toBe('05-Oct-2026')
    const csv = gstCsv('b2b', s)
    expect(csv.startsWith('﻿')).toBe(true)
    expect(csv).toContain('07BBBBB1111B1Z5')
    expect(csv).toContain('05-Oct-2026')
    expect(csv).toContain('07-Delhi')
    expect(csv).toContain('118.00,07-Delhi')
  })
  it('neutralises spreadsheet formulas and quotes commas', () => {
    expect(gstCsv('b2b', s)).toContain(`"'=cmd|""x"", Inc"`)
  })
  it('b2cs uses the business state and hsn maps the unit to its UQC', () => {
    expect(gstCsv('b2cs', s)).toContain('OE,27-Maharashtra,18,100.00')
    expect(gstCsv('hsn', s)).toContain('1905,Biscuits,PAC,2.500,118.00,18,100.00,18.00')
  })
})
