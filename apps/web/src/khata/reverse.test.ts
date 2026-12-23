import { beforeEach, describe, expect, it } from 'vitest'
import { priceCart } from '../billing/calc'
import { commitSale } from '../billing/commit'
import { dayBook } from '../billing/reports'
import { defaultProfile } from '../billing/settings'
import { closeShift, currentShift, expectedCash, openShift } from '../billing/shift'
import { first, line } from '../billing/testKit'
import { createSupplier, paySupplier } from '../purchase/supplier'
import { OpLogWriter } from '../sync/oplog'
import { makeSchemaDb } from '../sync/schemaDb'
import { collectPayment, recordPreviousBalance } from './collect'
import { loadStatement } from './ledger'
import { reverseKhataEntry } from './reverse'

const IDENTITY = { tenantId: '00000000-0000-4000-8000-000000000001', storeId: '11111111-1111-4111-8111-111111111111', deviceId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d' }
const RAMESH = '33333333-3333-4333-8333-333333333333'
const approval = { approverUserId: '99999999-9999-4999-8999-999999999999', reason: 'wrong customer' }
let h: Awaited<ReturnType<typeof makeSchemaDb>>
let writer: OpLogWriter
let t: number
const tick = () => (t += 60_000)
let req = 0
const base = () => ({ requestId: `r${++req}`, identity: IDENTITY, actorUserId: null, now: tick() })

beforeEach(async () => {
  t = Date.parse('2026-10-01T10:00:00.000Z')
  h = await makeSchemaDb()
  writer = new OpLogWriter(h.db, { deviceId: IDENTITY.deviceId, storeId: IDENTITY.storeId }, tick)
  await h.db.execute(`INSERT INTO party (id, tenant_id, name, party_type, active) VALUES (?, ?, 'Ramesh', 'customer', 1)`, [RAMESH, IDENTITY.tenantId])
})
const balance = (id: string) => first<{ b: number }>(h.sqlite, 'SELECT balance_paise AS b FROM khata_balance WHERE party_id = ?', id)?.b ?? 0
const ops = (type: string) => (h.sqlite.prepare('SELECT payload FROM op_log WHERE entity_type = ? ORDER BY local_seq').all(type) as { payload: string }[]).map((r) => JSON.parse(r.payload) as Record<string, unknown>)
const reverse = (entryId: string, over = {}) => reverseKhataEntry(writer, { ...base(), entryId, approval, ...over })
const entryOf = async (party: string, refType: string, kind: 'customer' | 'supplier' = 'customer') => (await loadStatement(h.db, party, t, kind))!.lines.filter((l) => l.refType === refType).at(-1)!
const owe = (amountPaise: number) => recordPreviousBalance(writer, { ...base(), partyId: RAMESH, amountPaise })
const collect = (amountPaise: number, mode: 'cash' | 'upi' = 'cash') => collectPayment(writer, { ...base(), partyId: RAMESH, amountPaise, mode })

describe('reverseKhataEntry', () => {
  it('a wrong customer payment: the balance is as before, both lines stay and the first is marked cancelled', async () => {
    await owe(200_000)
    const paid = await collect(50_000, 'upi')
    expect(await reverse(paid.khataEntryId)).toEqual({ balanceAfterPaise: 200_000 })
    expect(balance(RAMESH)).toBe(200_000)
    expect(ops('payment')[1]).toMatchObject({ partyId: RAMESH, direction: 'out', mode: 'upi', amountPaise: 50_000, reversesId: paid.paymentId, approval })
    expect(ops('khata_entry')[2]).toMatchObject({ direction: 'debit', amountPaise: 50_000, refType: 'reversal', refId: paid.khataEntryId, reversesId: paid.khataEntryId, note: 'wrong customer', approval })
    const st = (await loadStatement(h.db, RAMESH, t))!
    expect(st.lines.map((l) => [l.refType, l.cancelled, l.reversible, l.balanceAfterPaise])).toEqual([
      ['opening_balance', false, true, 200_000],
      ['payment', true, false, 150_000],
      ['reversal', false, false, 200_000],
    ])
  })

  it('a wrong earlier balance goes away without any payment', async () => {
    const { khataEntryId } = await owe(120_000)
    await reverse(khataEntryId)
    expect(balance(RAMESH)).toBe(0)
    expect(ops('payment')).toEqual([])
  })

  it('a wrong payment to a supplier: you owe them again', async () => {
    const s = await createSupplier(writer, { tenantId: IDENTITY.tenantId }, 'Agarwal', null)
    await paySupplier(writer, { ...base(), supplierId: s.id, amountPaise: 30_000, mode: 'cash' })
    expect(balance(s.id)).toBe(30_000)
    await reverse((await entryOf(s.id, 'payment', 'supplier')).id)
    expect(balance(s.id)).toBe(0)
    expect(ops('payment')[1]).toMatchObject({ direction: 'in', partyId: s.id })
  })

  it('a double tap cancels once, and a second try on the same entry is refused', async () => {
    await owe(200_000)
    const { khataEntryId } = await collect(50_000)
    const once = { requestId: 'same' }
    expect(await reverse(khataEntryId, once)).toEqual(await reverse(khataEntryId, once))
    await expect(reverse(khataEntryId)).rejects.toMatchObject({ code: 'already_cancelled' })
    expect(ops('payment')).toHaveLength(2)
    expect(balance(RAMESH)).toBe(200_000)
  })

  it('a bill on credit and a cancellation itself cannot be cancelled here, and a reason is needed', async () => {
    const lines = [line({ qtyMilli: 1000, unitPricePaise: 10_000 })]
    const profile = defaultProfile()
    const bill = priceCart({ lines, billDiscount: null }, { gstMode: 'non_gst', rounding: 'none', onDate: '2026-10-01' })
    await commitSale(writer, h.db, { ...base(), bill, lines, party: { id: RAMESH, name: 'Ramesh', phone: null } as never, tenders: [{ mode: 'credit', amountPaise: bill.totalPaise }], profile })
    const debt = await entryOf(RAMESH, 'invoice')
    expect(debt.reversible).toBe(false)
    await expect(reverse(debt.id)).rejects.toMatchObject({ code: 'cannot_cancel' })
    const { khataEntryId } = await owe(5_000)
    await expect(reverse(khataEntryId, { approval: { ...approval, reason: ' ' } })).rejects.toMatchObject({ code: 'reason_required' })
    await reverse(khataEntryId)
    await expect(reverse((await entryOf(RAMESH, 'reversal')).id)).rejects.toMatchObject({ code: 'cannot_cancel' })
  })

  it("the open shift's cash falls only for a payment taken in it", async () => {
    const shift = { identity: IDENTITY, actorUserId: null }
    await owe(200_000)
    const old = await collect(50_000)
    await openShift(writer, { ...shift, openingCashPaise: 10_000, now: tick() })
    const today = await collect(20_000)
    const cash = async () => expectedCash(h.db, (await currentShift(h.db))!)
    expect(await cash()).toBe(30_000)
    await reverse(old.khataEntryId)
    expect(await cash()).toBe(30_000)
    await reverse(today.khataEntryId)
    expect(await cash()).toBe(10_000)
    expect((await closeShift(writer, { ...shift, declaredCashPaise: 10_000, now: tick() })).variancePaise).toBe(0)
  })

  it('cash another counter took is not in this drawer', async () => {
    await openShift(writer, { identity: IDENTITY, actorUserId: null, openingCashPaise: 10_000, now: tick() })
    await h.db.execute(`INSERT INTO payment (id, party_id, direction, mode, amount_paise, occurred_at) VALUES ('theirs', ?, 'in', 'cash', 700, ?)`, [RAMESH, new Date(tick()).toISOString()])
    await h.db.execute(`INSERT INTO khata_entry (id, party_id, direction, amount_paise, ref_type, ref_id, occurred_at) VALUES ('k', ?, 'credit', 700, 'payment', 'theirs', ?)`, [RAMESH, new Date(tick()).toISOString()])
    await reverse('k')
    expect(await expectedCash(h.db, (await currentShift(h.db))!)).toBe(10_000)
  })

  it('the day book takes it off what was collected, never onto what suppliers were paid', async () => {
    await owe(200_000)
    await collect(20_000)
    const { khataEntryId } = await collect(50_000)
    await reverse(khataEntryId)
    const b = await dayBook(h.db, { fromDate: '2026-10-01', toDate: '2026-10-01' })
    expect(b).toMatchObject({ collectionsPaise: 20_000, supplierPaidPaise: 0, takingsPaise: 20_000, moneyInPaise: 20_000, moneyOutPaise: 0 })
    expect(b.entries.map((e) => [e.kind, e.amountPaise])).toEqual([['collection', 20_000], ['collection', 50_000], ['collection_cancelled', 50_000]])
  })

  it('the age of a debt is as if the wrong payment never happened', async () => {
    await owe(100_000)
    const { khataEntryId } = await collect(100_000)
    t += 40 * 86_400_000
    await reverse(khataEntryId)
    const st = (await loadStatement(h.db, RAMESH, t))!
    expect(st.ageing).toMatchObject({ oldestDays: 40, owedPaise: 100_000 })
    expect(st.customer.oldestDays).toBe(40)
  })
})
