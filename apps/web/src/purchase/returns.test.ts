import { beforeEach, describe, expect, it } from 'vitest'
import { dayBook } from '../billing/reports'
import { purchaseReturnSeries } from '../billing/numbering'
import { currentShift, expectedCash, openShift } from '../billing/shift'
import { first } from '../billing/testKit'
import { removeLocalDocument } from '../sync/localDocument'
import { OpLogWriter } from '../sync/oplog'
import { makeSchemaDb } from '../sync/schemaDb'
import { commitPurchase } from './commit'
import { listPurchases, loadLastCosts } from './history'
import { commitPurchaseReturn, loadPurchase, type PurchaseReturnInput } from './returns'
import { createSupplier } from './supplier'

const IDENTITY = { tenantId: '00000000-0000-4000-8000-000000000001', storeId: '11111111-1111-4111-8111-111111111111', deviceId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d', deviceCode: 'A1' }
const P1 = '22222222-2222-4222-8222-222222222221'
const P2 = '22222222-2222-4222-8222-222222222222'
const approval = { approverUserId: '99999999-9999-4999-8999-999999999999', reason: 'damaged' }
let h: Awaited<ReturnType<typeof makeSchemaDb>>
let writer: OpLogWriter
let supplier: { id: string; name: string }
let t: number
let req = 0
const tick = () => (t += 60_000)

beforeEach(async () => {
  t = Date.parse('2026-10-17T06:00:00.000Z')
  h = await makeSchemaDb()
  writer = new OpLogWriter(h.db, { deviceId: IDENTITY.deviceId, storeId: IDENTITY.storeId }, tick)
  for (const [id, name] of [[P1, 'Biscuit'], [P2, 'Dal']]) await h.db.execute(`INSERT INTO product (id, tenant_id, name, unit, active) VALUES (?, ?, ?, 'packet', 1)`, [id, IDENTITY.tenantId, name])
  supplier = await createSupplier(writer, { tenantId: IDENTITY.tenantId }, 'Agarwal', null)
})
/** 24 biscuits at 40.00 and 2.5 dal at 3.33 (8.33): 968.33, nothing paid unless said. */
const buy = async (over: Partial<Parameters<typeof commitPurchase>[2]> = {}) =>
  (await commitPurchase(writer, h.db, {
    requestId: `b${++req}`, supplier, payments: [], identity: IDENTITY, actorUserId: null, now: tick(),
    lines: [{ productId: P1, qtyMilli: 24_000, unitCostPaise: 4_000 }, { productId: P2, qtyMilli: 2_500, unitCostPaise: 333 }], ...over,
  })).receiptId
const back = (receiptId: string, over: Partial<PurchaseReturnInput> = {}) =>
  commitPurchaseReturn(writer, { requestId: `r${++req}`, receiptId, lines: [{ index: 0, qtyMilli: 4_000 }], settle: 'khata', approval, identity: IDENTITY, actorUserId: null, now: tick(), ...over })
const stock = (id: string) => first<{ q: number }>(h.sqlite, 'SELECT qty_milli AS q FROM stock_balance WHERE product_id = ?', id)?.q ?? 0
const owed = () => 0 - (first<{ b: number }>(h.sqlite, 'SELECT balance_paise AS b FROM khata_balance WHERE party_id = ?', supplier.id)?.b ?? 0)
const ops = (type: string) => (h.sqlite.prepare('SELECT payload FROM op_log WHERE entity_type = ? ORDER BY local_seq').all(type) as { payload: string }[]).map((r) => JSON.parse(r.payload) as Record<string, unknown>)

describe('commitPurchaseReturn', () => {
  it('off what I owe: stock and debt fall by exactly what went back, the purchase price stays', async () => {
    const id = await buy()
    const r = await back(id)
    expect(r).toMatchObject({ label: 'A1R/26-27/1', totalPaise: 16_000, balanceAfterPaise: -(96_833 - 16_000) })
    expect(stock(P1)).toBe(20_000)
    expect(owed()).toBe(96_833 - 16_000)
    expect(ops('purchase_return')).toEqual([{
      series: 'A1R-26-27', number: 1, receiptId: id, supplierId: supplier.id, returnDate: '2026-10-17', reason: 'damaged', totalPaise: 16_000,
      lines: [{ productId: P1, qtyMilli: 4_000, unitCostPaise: 4_000, lineTotalPaise: 16_000 }], approval,
    }])
    expect(ops('stock_movement').at(-1)).toMatchObject({ productId: P1, qtyMilli: -4_000, reason: 'purchase_return', refType: 'purchase_return', refId: r.returnId })
    expect(ops('khata_entry').at(-1)).toMatchObject({ direction: 'debit', amountPaise: 16_000, refType: 'purchase_return', refId: r.returnId })
    expect((await loadLastCosts(h.db, [P1])).get(P1)).toBe(4_000)
    expect(ops('price_version')).toHaveLength(2)
  })

  it('a paid bill returned on khata leaves the supplier owing the shop', async () => {
    const id = await buy({ payments: [{ mode: 'cash', amountPaise: 96_833 }] })
    expect((await back(id)).balanceAfterPaise).toBe(16_000)
  })

  it('got money back in cash: it is in the open shift, and the khata does not move', async () => {
    const id = await buy()
    await openShift(writer, { identity: IDENTITY, actorUserId: null, openingCashPaise: 1_000, now: tick() })
    const r = await back(id, { settle: 'cash' })
    expect(owed()).toBe(96_833)
    expect(await expectedCash(h.db, (await currentShift(h.db))!)).toBe(17_000)
    expect(ops('payment')).toEqual([expect.objectContaining({ direction: 'in', mode: 'cash', amountPaise: 16_000, partyId: supplier.id, purchaseReturnId: r.returnId })])
  })

  it('a market purchase has nobody to owe: only money back', async () => {
    const id = await buy({ supplier: null, payments: [{ mode: 'cash', amountPaise: 96_833 }] })
    await expect(back(id)).rejects.toMatchObject({ code: 'supplier_needed' })
    expect((await back(id, { settle: 'upi' })).totalPaise).toBe(16_000)
  })

  it('never more than came in less what went back, and all of it in parts is worth exactly the line', async () => {
    const id = await buy()
    const dal = (qtyMilli: number) => back(id, { lines: [{ index: 1, qtyMilli }] })
    const parts = [await dal(500), await dal(1_500), await dal(500)]
    expect(parts.reduce((a, r) => a + r.totalPaise, 0)).toBe(833)
    expect(stock(P2)).toBe(0)
    await expect(dal(1)).rejects.toMatchObject({ code: 'return_exceeds_received' })
    await expect(back(id, { lines: [{ index: 0, qtyMilli: 24_001 }] })).rejects.toMatchObject({ code: 'return_exceeds_received' })
    await expect(back(id, { lines: [{ index: 0, qtyMilli: 20_000 }, { index: 0, qtyMilli: 5_000 }] })).rejects.toMatchObject({ code: 'return_exceeds_received' })
    await expect(back(id, { lines: [] })).rejects.toMatchObject({ code: 'nothing_to_return' })
    await expect(back(id, { lines: [{ index: 7, qtyMilli: 1 }] })).rejects.toMatchObject({ code: 'unknown_line' })
    await expect(back(id, { approval: { ...approval, reason: '' } })).rejects.toMatchObject({ code: 'reason_required' })
    expect((await loadPurchase(h.db, id))!.lines.map((l) => [l.name, l.returnedMilli, l.leftMilli])).toEqual([['Biscuit', 0, 24_000], ['Dal', 2_500, 0]])
  })

  it('the same item on two lines at two prices is returned at the price chosen', async () => {
    const id = await buy({ lines: [{ productId: P1, qtyMilli: 1_000, unitCostPaise: 4_000 }, { productId: P1, qtyMilli: 1_000, unitCostPaise: 0 }] })
    expect((await back(id, { lines: [{ index: 1, qtyMilli: 1_000 }] })).totalPaise).toBe(0)
    expect((await loadPurchase(h.db, id))!.lines.map((l) => l.leftMilli)).toEqual([1_000, 0])
    expect(ops('khata_entry')).toHaveLength(1)
  })

  it('a double tap is one return', async () => {
    const id = await buy()
    expect(await back(id, { requestId: 'same' })).toEqual(await back(id, { requestId: 'same' }))
    expect(ops('purchase_return')).toHaveLength(1)
    expect(stock(P1)).toBe(20_000)
  })

  it('the day book shows it off purchases, and money back is not a customer collection', async () => {
    const id = await buy()
    await back(id, { settle: 'cash' })
    const b = await dayBook(h.db, { fromDate: '2026-10-17', toDate: '2026-10-17' })
    expect(b).toMatchObject({ purchasesPaise: 96_833 - 16_000, collectionsPaise: 0, takingsPaise: 0, moneyInPaise: 16_000 })
    expect(b.entries.map((e) => e.kind)).toEqual(['purchase', 'purchase_return'])
  })

  it('leaving it out of the books puts everything back; leaving out the purchase takes both away', async () => {
    const id = await buy()
    const r = await back(id)
    await h.db.writeTransaction((tx) => removeLocalDocument(tx, 'purchase_return', r.returnId))
    expect([stock(P1), owed()]).toEqual([24_000, 96_833])
    await back(id)
    await back(id, { settle: 'cash' })
    await h.db.writeTransaction((tx) => removeLocalDocument(tx, 'purchase_receipt', id))
    expect([stock(P1), stock(P2), owed()]).toEqual([0, 0, 0])
    expect(first(h.sqlite, 'SELECT count(*) AS n FROM purchase_return')).toEqual({ n: 0 })
    expect(first(h.sqlite, 'SELECT count(*) AS n FROM payment')).toEqual({ n: 0 })
  })

  it('an old bill is found by supplier or number, and shows what went back', async () => {
    const old = await buy({ supplierRef: 'INV-77' })
    await back(old)
    const market = await buy({ supplier: null, payments: [{ mode: 'cash', amountPaise: 96_833 }] })
    expect((await listPurchases(h.db, { limit: 1 })).map((r) => r.id)).toEqual([market])
    for (const query of ['agarwal', 'inv-77', 'A1P/26-27/1', '1']) expect((await listPurchases(h.db, { query, limit: 1 })).map((r) => [r.id, r.returnedPaise]), query).toEqual([[old, 16_000]])
    expect(await listPurchases(h.db, { query: '50%' })).toEqual([])
  })

  it('numbers stay within 16 characters', () => {
    expect(`${purchaseReturnSeries({ deviceId: 'x', deviceCode: 'Z99' }, '2026-27').replace('-', '/')}/99999`.length).toBeLessThanOrEqual(16)
    expect(purchaseReturnSeries({ deviceId: IDENTITY.deviceId }, '2026-27')).toBe('A1B2C3D4-RT-2026-27')
  })
})
