import { describe, expect, it } from 'vitest'
import { DATASETS } from '../export/datasets'
import { gstSummary, monthPeriod } from '../gst/summary'
import { OpLogWriter } from '../sync/oplog'
import { makeSchemaDb } from '../sync/schemaDb'
import { priceCart } from './calc'
import { commitSale } from './commit'
import { loadInvoiceDetail } from './history'
import { stockReport } from './reports'
import { loadInvoiceForReturn } from './returns'
import { defaultProfile } from './settings'
import { line } from './testKit'

const ID = { tenantId: '00000000-0000-4000-8000-000000000001', storeId: '11111111-1111-4111-8111-111111111111', deviceId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d' }
const EGGS = '22222222-2222-4222-8222-222222222221'
const NOW = Date.parse('2026-10-17T10:00:00.000Z')

describe('an item counted in pieces but usually sold by the dozen', () => {
  it('24 eggs read as 24 pieces, never 24 dozen, wherever the sale is shown again', async () => {
    const { sqlite, db } = await makeSchemaDb()
    sqlite.exec(`INSERT INTO product (id, tenant_id, name, unit, uom) VALUES ('${EGGS}', '${ID.tenantId}', 'Eggs', 'dozen', '{"base":"piece","units":[{"unit":"dozen","qtyMilli":12000}]}')`)
    const profile = { ...defaultProfile(), gstMode: 'regular' as const, gstin: '27ABCDE1234F1Z5' }
    const lines = [line({ productId: EGGS, name: 'Eggs', qtyMilli: 24_000, unit: 'piece', unitPricePaise: 700, hsn: '0407' })]
    const bill = priceCart({ lines, billDiscount: null }, { gstMode: 'regular', rounding: 'nearest_rupee', onDate: '2026-10-17' })
    const { invoiceId } = await commitSale(new OpLogWriter(db, ID, () => NOW), db, {
      requestId: 'r1', bill, lines, party: null, tenders: [{ mode: 'cash', amountPaise: bill.totalPaise }], profile, identity: ID, actorUserId: null, now: NOW,
    })
    expect((await loadInvoiceDetail(db, invoiceId)).lines[0].unit).toBe('piece')
    expect((await loadInvoiceForReturn(db, invoiceId)).lines[0].unit).toBe('piece')
    expect((await stockReport(db)).rows[0].unit).toBe('piece')
    expect((await gstSummary(db, monthPeriod('2026-10'), { mode: 'regular', stateCode: '27' })).hsn[0].unit).toBe('piece')
    const items = DATASETS.find((d) => d.id === 'items')!
    const unit = items.cols[items.headers.indexOf('Unit')]
    expect(await db.getAll(`SELECT ${unit} AS unit ${items.from}`)).toEqual([{ unit: 'piece' }])
  })
})
