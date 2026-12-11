import { describe, expect, it } from 'vitest'
import { OpLogWriter } from '../sync/oplog'
import { makeSchemaDb } from '../sync/schemaDb'
import { priceCart } from '../billing/calc'
import { commitSale } from '../billing/commit'
import { commitReturn } from '../billing/returns'
import { defaultProfile } from '../billing/settings'
import { line } from '../billing/testKit'
import type { CartLine, MerchantProfile } from '../billing/types'
import { gstSummary, monthPeriod, quarterPeriod } from './summary'
import { placeOfSupply, stateOfGstin, uqcOf } from './states'

const ID = { tenantId: '00000000-0000-4000-8000-000000000001', storeId: '11111111-1111-4111-8111-111111111111', deviceId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d' }
const P1 = '22222222-2222-4222-8222-222222222221'
const P2 = '22222222-2222-4222-8222-222222222222'
const P3 = '22222222-2222-4222-8222-222222222223'
const LOCAL = { id: '33333333-3333-4333-8333-333333333331', name: 'Local Traders' } // 27 = same state
const FAR = { id: '33333333-3333-4333-8333-333333333332', name: 'Delhi Mart' } // 07 = other state
const T0 = Date.parse('2026-10-17T10:00:00.000Z')
const regular: MerchantProfile = { ...defaultProfile(), businessName: 'Sharma Store', gstMode: 'regular', gstin: '27ABCDE1234F1Z5', stateCode: '27' }
const composition: MerchantProfile = { ...regular, gstMode: 'composition' }
let seq = 0

async function world() {
  const { sqlite, db } = await makeSchemaDb()
  const t = ID.tenantId
  sqlite.exec(`INSERT INTO product (id, tenant_id, name, unit) VALUES ('${P1}','${t}','Rice','kg'),('${P2}','${t}','Biscuit','packet'),('${P3}','${t}','Mystery','piece')`)
  sqlite.exec(`INSERT INTO party (id, tenant_id, name, party_type, active, gstin) VALUES
    ('${LOCAL.id}','${t}','${LOCAL.name}','customer',1,'27AAAAA0000A1Z5'),('${FAR.id}','${t}','${FAR.name}','customer',1,'07BBBBB1111B1Z5')`)
  sqlite.exec(`INSERT INTO tax_rule (id, hsn_prefix, description, rate_bp, cess_bp, effective_from) VALUES ('r1', '1905', 'Biscuits', 1800, 1200, '2020-01-01')`)
  const writer = new OpLogWriter(db, { deviceId: ID.deviceId, storeId: ID.storeId }, () => T0)
  return { db, writer }
}
type W = Awaited<ReturnType<typeof world>>

async function sell(w: W, lines: CartLine[], profile: MerchantProfile, party: { id: string; name: string } | null = null) {
  const bill = priceCart({ lines, billDiscount: null }, { gstMode: profile.gstMode, rounding: 'nearest_rupee', onDate: '2026-10-17' })
  return commitSale(w.writer, w.db, { requestId: `s${++seq}`, bill, lines, party, tenders: party ? [{ mode: 'credit', amountPaise: bill.totalPaise }] : [{ mode: 'cash', amountPaise: bill.totalPaise }], profile, identity: ID, actorUserId: null, now: T0 })
}
const rice = (qty = 3000) => line({ productId: P1, name: 'Rice', qtyMilli: qty, unitPricePaise: 11800, taxRateBp: 500, unit: 'kg', hsn: '1006' })
const biscuit = () => line({ productId: P2, name: 'Biscuit', qtyMilli: 2000, unitPricePaise: 10000, taxRateBp: 1800, cessRateBp: 1200, unit: 'packet', hsn: '1905' })
const mystery = () => line({ productId: P3, name: 'Mystery', qtyMilli: 1000, unitPricePaise: 5000, taxRateBp: 1200 })
const OCT = monthPeriod('2026-10')

describe('GST summary', () => {
  it('splits B2C, B2B (intra and inter-state), credit notes and HSN, and reconciles to the bills', async () => {
    const w = await world()
    await sell(w, [rice(), biscuit()], regular) // B2C
    await sell(w, [rice()], regular, LOCAL) // B2B intra-state: CGST+SGST
    const far = await sell(w, [rice(), mystery()], regular, FAR) // B2B inter-state: IGST
    await commitReturn(w.writer, w.db, { requestId: `r${++seq}`, invoiceId: far.invoiceId, selections: [{ lineNo: 1, qtyMilli: 1000 }], reason: 'damaged', refunds: [{ kind: 'khata', amountPaise: 11800 }], profile: regular, identity: ID, actorUserId: null, now: T0 })
    const s = await gstSummary(w.db, OCT, { mode: 'regular', stateCode: '27' })

    // B2C: rice 5% and biscuit 18%+12% cess, separate rows
    expect(s.b2c.map((r) => [r.rateBp, r.cessRateBp])).toEqual([[500, 0], [1800, 1200]])
    expect(s.b2c.every((r) => r.igstPaise === 0)).toBe(true)
    expect(s.b2b.map((r) => [r.gstin, r.rateBp > 0])).toEqual([['27AAAAA0000A1Z5', true], ['07BBBBB1111B1Z5', true], ['07BBBBB1111B1Z5', true]])
    expect(s.b2b[0].igstPaise).toBe(0)
    expect(s.b2b[0].cgstPaise + s.b2b[0].sgstPaise).toBeGreaterThan(0)
    expect(s.b2b[1].cgstPaise + s.b2b[1].sgstPaise).toBe(0)
    expect(s.b2b[1].igstPaise).toBeGreaterThan(0)
    expect(s.b2b[1].placeOfSupply).toBe('07')
    expect(s.creditNotes).toHaveLength(1)
    expect(s.creditNotes[0].igstPaise).toBeGreaterThan(0)

    // HSN: net of the return; missing HSN bucket counted
    const rice1006 = s.hsn.filter((r) => r.hsn === '1006').reduce((a, r) => a + r.qtyMilli, 0)
    expect(rice1006).toBe(3000 + 3000 + 3000 - 1000)
    expect(s.hsn.find((r) => r.hsn === '1905')?.description).toBe('Biscuits')
    expect(s.hsnMissing.lines).toBe(1)

    // Reconciliation: bills - notes = taxable + gst + cess + round-off
    const t = s.totals
    expect(t.netPaise).toBe(t.taxablePaise + t.gstPaise + t.cessPaise + t.roundOffPaise + t.nonTaxablePaise)
    expect(t.creditNotesPaise).toBe(s.creditNotes[0].noteValuePaise)
    expect(t.cessPaise).toBeGreaterThan(0)
  })

  it('shows composition sales as bill-of-supply totals with no tax', async () => {
    const w = await world()
    await sell(w, [rice()], composition)
    const s = await gstSummary(w.db, OCT, { mode: 'composition', stateCode: '27' })
    expect(s.b2c).toEqual([])
    expect(s.nonTaxable).toHaveLength(1)
    expect(s.nonTaxable[0].docType).toBe('bill_of_supply')
    expect(s.totals.gstPaise).toBe(0)
    expect(s.totals.netPaise).toBe(s.totals.nonTaxablePaise + s.totals.roundOffPaise * 0)
  })

  it('leaves out bills outside the period', async () => {
    const w = await world()
    await sell(w, [rice()], regular)
    const s = await gstSummary(w.db, monthPeriod('2026-09'), { mode: 'regular', stateCode: '27' })
    expect(s.b2c).toEqual([])
    expect(s.totals.invoicesPaise).toBe(0)
  })
})

describe('periods and codes', () => {
  it('month and quarter ranges', () => {
    expect(monthPeriod('2026-02')).toEqual({ fromDate: '2026-02-01', toDate: '2026-02-28' })
    expect(quarterPeriod(2026, 1)).toEqual({ fromDate: '2026-04-01', toDate: '2026-06-30' })
    expect(quarterPeriod(2026, 4)).toEqual({ fromDate: '2027-01-01', toDate: '2027-03-31' })
  })
  it('state of a GSTIN, place of supply and UQC', () => {
    expect(stateOfGstin('27AAAAA0000A1Z5')).toBe('27')
    expect(stateOfGstin('bad')).toBeNull()
    expect(placeOfSupply('27')).toBe('27-Maharashtra')
    expect(uqcOf('packet')).toBe('PAC')
    expect(uqcOf('weird')).toBe('OTH')
  })
})
