import { beforeEach, describe, expect, it } from 'vitest'
import { setJson } from '../billing/settings'
import type { CartLine } from '../billing/types'
import { makeSchemaDb } from '../sync/schemaDb'
import { billStore } from './billStore'
import { loadDraft, saveDraft } from './draftBill'

const line: CartLine = {
  lineId: 'l1', productId: 'p1', name: 'Parle-G', localName: null, hsn: null, qtyMilli: 2000, unit: 'piece',
  unitPricePaise: 500, priceSource: 'retail', taxInclusive: true, taxRateBp: 0, taxRateSource: 'none', discount: null,
}

beforeEach(() => billStore.clear())

describe('the bill in progress on disk', () => {
  it('comes back with its lines, discount, customer and request id', async () => {
    const { db } = await makeSchemaDb()
    billStore.addLine(line)
    billStore.setCustomer({ id: 'c1', name: 'Asha' })
    billStore.setBillDiscount({ kind: 'amount', paise: 100 })
    const requestId = billStore.ensureRequestId()
    await saveDraft(db, billStore.get())
    const back = await loadDraft(db)
    expect(back).toEqual(billStore.get())
    billStore.clear()
    billStore.restore(back!)
    expect(billStore.get().requestId).toBe(requestId)
  })

  it('announces the request id, so it is on disk before the sale is written', () => {
    billStore.addLine(line)
    let seen: string | null = null
    const stop = billStore.subscribe(() => (seen = billStore.get().requestId))
    const id = billStore.ensureRequestId()
    stop()
    expect(seen).toBe(id)
  })

  it('keeps nothing for an empty bill', async () => {
    const { db } = await makeSchemaDb()
    billStore.addLine(line)
    await saveDraft(db, billStore.get())
    billStore.clear()
    await saveDraft(db, billStore.get())
    expect(await loadDraft(db)).toBeNull()
  })

  it.each(['{bad', '{"lines":5}', '{"lines":[{"name":1}],"billDiscount":null,"customer":null,"requestId":null}', 'null'])('ignores a damaged draft %s', async (text) => {
    const { db } = await makeSchemaDb()
    await db.execute("INSERT INTO device_state (id, value) VALUES ('draft_bill', ?)", [text])
    expect(await loadDraft(db)).toBeNull()
  })

  it('drops a bill that was already sold before the app was closed', async () => {
    const { db } = await makeSchemaDb()
    billStore.addLine(line)
    const requestId = billStore.ensureRequestId()
    await saveDraft(db, billStore.get())
    await setJson(db, `sale_req:${requestId}`, { invoiceId: 'x' })
    expect(await loadDraft(db)).toBeNull()
    expect(await db.getAll("SELECT id FROM device_state WHERE id = 'draft_bill'")).toEqual([])
  })
})
