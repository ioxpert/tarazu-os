import { describe, expect, it } from 'vitest'
import { priceCart } from '../billing/calc'
import { commitSale } from '../billing/commit'
import { defaultProfile } from '../billing/settings'
import { line } from '../billing/testKit'
import { OpLogWriter } from '../sync/oplog'
import { makeSchemaDb } from '../sync/schemaDb'
import { recordExport } from './audit'
import { createBackup, verifyBackup } from './backup'
import { csvBundle, excelBundle } from './bundle'
import { csvCell, toCsv } from './csv'
import { makeXlsx } from './xlsx'
import { crc32, makeZip, readZip } from './zip'

const ID = { tenantId: '00000000-0000-4000-8000-000000000001', storeId: '11111111-1111-4111-8111-111111111111', deviceId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d' }
const P1 = '22222222-2222-4222-8222-222222222221'
const T0 = Date.parse('2026-10-17T10:00:00.000Z')
const dec = new TextDecoder()
const profile = { ...defaultProfile(), businessName: 'Sharma Store', gstMode: 'regular' as const, gstin: '27ABCDE1234F1Z5', stateCode: '27' }

async function world() {
  const { sqlite, db } = await makeSchemaDb()
  sqlite.exec(`INSERT INTO product (id, tenant_id, name, unit, hsn, tax_rate_bp, active) VALUES ('${P1}','${ID.tenantId}','चावल Rice','kg','1006',500,1)`)
  const writer = new OpLogWriter(db, { deviceId: ID.deviceId, storeId: ID.storeId }, () => T0)
  const lines = [line({ productId: P1, name: 'Rice', qtyMilli: 3500, unitPricePaise: 11850, taxRateBp: 500, unit: 'kg', hsn: '1006' })]
  const bill = priceCart({ lines, billDiscount: null }, { gstMode: 'regular', rounding: 'nearest_rupee', onDate: '2026-10-17' })
  const sale = await commitSale(writer, db, { requestId: 's1', bill, lines, party: null, tenders: [{ mode: 'cash', amountPaise: bill.totalPaise }], profile, identity: ID, actorUserId: null, now: T0 })
  return { sqlite, db, writer, bill, sale }
}

describe('zip and xlsx writers', () => {
  it('a zip round-trips and its checksums are the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
    const files = [{ name: 'a.csv', data: new TextEncoder().encode('x,y\r\n1,2') }, { name: 'हिन्दी.txt', data: new Uint8Array([0, 1, 2, 255]) }]
    const back = readZip(makeZip(files))
    expect(back.map((f) => f.name)).toEqual(['a.csv', 'हिन्दी.txt'])
    expect([...back[1].data]).toEqual([0, 1, 2, 255])
  })
  it('a damaged zip is refused', () => {
    const z = makeZip([{ name: 'a', data: new TextEncoder().encode('hello world') }])
    z[40] ^= 0xff
    expect(() => readZip(z)).toThrow()
  })
  it('xlsx has one worksheet per sheet, escapes text and never writes a formula', () => {
    const files = readZip(makeXlsx([{ name: 'Items/2', rows: [['Name', 'Qty'], ['=1+1 <&>', 2.5], [null, 'a\u0001b']] }]))
    const names = files.map((f) => f.name)
    expect(names).toContain('xl/worksheets/sheet1.xml')
    const sheet = dec.decode(files.find((f) => f.name === 'xl/worksheets/sheet1.xml')!.data)
    expect(sheet).toContain('=1+1 &lt;&amp;&gt;')
    expect(sheet).toContain('<v>2.5</v>')
    expect(sheet).not.toContain('<f>')
    expect(sheet).not.toContain('\u0001')
    expect(dec.decode(files.find((f) => f.name === 'xl/workbook.xml')!.data)).toContain('name="Items 2"')
  })
})

describe('csv', () => {
  it('quotes, escapes formulas, keeps numbers', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)")
    expect(csvCell('-5.00')).toBe('-5.00')
    expect(toCsv([['x']], false)).toBe('x\r\n')
  })
})

describe('data export', () => {
  it('the CSV bundle has every dataset and invoice totals equal the bill on screen', async () => {
    const w = await world()
    const b = await csvBundle(w.db)
    const files = Object.fromEntries(readZip(b.bytes).map((f) => [f.name, dec.decode(f.data)]))
    expect(Object.keys(files)).toEqual(['items.csv', 'parties.csv', 'invoices.csv', 'invoice_lines.csv', 'credit_notes.csv', 'payments.csv', 'khata_entries.csv', 'purchases.csv', 'purchase_returns.csv'])
    const invoices = files['invoices.csv'].trim().split('\r\n')
    expect(invoices).toHaveLength(2)
    expect(invoices[1]).toContain(`,${(w.bill.totalPaise / 100).toFixed(2)},`)
    expect(invoices[1]).toContain(',2026-10-17,tax_invoice,')
    expect(files['invoice_lines.csv']).toContain(',3.5,') // 3500 milli-kg shown as 3.5
    expect(files['items.csv']).toContain('चावल Rice')
    expect(files['payments.csv'].trim().split('\r\n')).toHaveLength(2)
    expect(b.counts.invoices).toBe(1)
  })
  it('a return to a supplier names the purchase as the purchases sheet does', async () => {
    const w = await world()
    w.sqlite.exec(`INSERT INTO purchase_receipt (id, series, number, receipt_date, total_paise) VALUES ('r', 'A1P-26-27', 1, '2026-10-17', 500)`)
    w.sqlite.exec(`INSERT INTO purchase_return (id, series, number, receipt_id, return_date, reason, total_paise) VALUES ('s', 'A1R-26-27', 1, 'r', '2026-10-18', 'damaged', 200)`)
    const b = await csvBundle(w.db, ['purchases', 'purchase_returns'])
    const files = Object.fromEntries(readZip(b.bytes).map((f) => [f.name, dec.decode(f.data)]))
    expect(files['purchases.csv']).toContain('A1P/26-27/1,')
    expect(files['purchase_returns.csv'].trim().split('\r\n')[1]).toBe('A1R/26-27/1,A1P/26-27/1,2026-10-18,,damaged,2.00')
  })
  it('the Excel bundle opens as a workbook with a sheet per dataset', async () => {
    const w = await world()
    const x = await excelBundle(w.db, ['invoices', 'items'])
    const wb = dec.decode(readZip(x.bytes).find((f) => f.name === 'xl/workbook.xml')!.data)
    expect(wb).toContain('name="items"')
    expect(wb).toContain('name="invoices"')
  })
  it('a big table is read in chunks without losing a row', async () => {
    const w = await world()
    for (let i = 0; i < 4500; i++) w.sqlite.exec(`INSERT INTO party (id, tenant_id, name, party_type, active) VALUES ('p${i}','${ID.tenantId}','Party ${String(i).padStart(5, '0')}','customer',1)`)
    const b = await csvBundle(w.db, ['parties'])
    expect(b.counts.parties).toBe(4500)
  })
})

describe('backup', () => {
  it('writes schema version, counts and a checksum that verifies', async () => {
    const w = await world()
    w.sqlite.exec(`INSERT INTO approver (id, display_name, pin_salt, pin_hash, iterations, fetched_at) VALUES ('o','Owner','salt','hash',1,'x')`)
    const b = await createBackup(w.db, new Date(T0))
    expect(b.operations).toBeGreaterThan(0)
    expect(dec.decode(b.bytes)).not.toContain('"hash"') // owner PIN verifiers never leave the device
    const check = await verifyBackup(b.bytes)
    expect(check).toMatchObject({ valid: true, schemaVersion: 1, operations: b.operations })
  })
  it('refuses a damaged, cut, foreign or newer-schema file', async () => {
    const w = await world()
    const good = (await createBackup(w.db, new Date(T0))).bytes
    const text = dec.decode(good)
    const enc = new TextEncoder()
    expect(text).toContain('चावल Rice')
    expect(await verifyBackup(enc.encode(text.replace('चावल Rice', 'चावल Rica')))).toEqual({ valid: false, reason: 'checksum_mismatch' })
    expect(await verifyBackup(good.subarray(0, good.length - 20))).toMatchObject({ valid: false })
    expect(await verifyBackup(enc.encode('hello'))).toEqual({ valid: false, reason: 'not_a_backup' })
    const newer = text.replace('"schemaVersion":1', '"schemaVersion":99')
    const reSigned = await resign(newer)
    expect(await verifyBackup(reSigned)).toEqual({ valid: false, reason: 'newer_schema' })
  })
})

async function resign(text: string): Promise<Uint8Array> {
  const { sha256 } = await import('./backup')
  const lines = text.split('\n')
  lines.pop() // trailing ''
  lines.pop() // old footer
  const body = new TextEncoder().encode(lines.join('\n') + '\n')
  return new Uint8Array([...body, ...new TextEncoder().encode(JSON.stringify({ sha256: await sha256(body) }) + '\n')])
}

describe('audit of an export', () => {
  it('is a normal data_export operation carrying the approval', async () => {
    const w = await world()
    await recordExport(w.writer, { kind: 'backup', scope: 'all', rowCount: 12, checksum: 'ab', schemaVersion: 1, approval: { approverUserId: '33333333-3333-4333-8333-333333333333', reason: 'monthly' }, actorUserId: null, now: T0 })
    const rows = await w.db.getAll<{ payload: string }>(`SELECT payload FROM op_log WHERE entity_type = 'data_export'`)
    expect(rows).toHaveLength(1)
    expect(JSON.parse(rows[0].payload)).toMatchObject({ kind: 'backup', rowCount: 12, approval: { reason: 'monthly' } })
  })
})

describe('GST workbook', () => {
  it('has the four sheets and numeric amounts', async () => {
    const { gstWorkbook } = await import('../gst/export')
    const base = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0, cessPaise: 0, taxablePaise: 10000, rateBp: 1800, cessRateBp: 0 }
    const s = { businessState: '27', b2c: [{ ...base, cgstPaise: 900, sgstPaise: 900 }], b2b: [], creditNotes: [], hsn: [] } as never
    const files = readZip(gstWorkbook(s))
    const wb = dec.decode(files.find((f) => f.name === 'xl/workbook.xml')!.data)
    for (const n of ['b2b', 'b2cs', 'cdnr', 'hsn']) expect(wb).toContain(`name="${n}"`)
    const b2cs = dec.decode(files.find((f) => f.name === 'xl/worksheets/sheet2.xml')!.data)
    expect(b2cs).toContain('<v>100</v>')
    expect(b2cs).toContain('<v>9</v>')
  })
})

describe('a big shop', () => {
  it('exports and backs up 100k rows in chunks, every row present', async () => {
    const w = await world()
    w.sqlite.exec('BEGIN')
    for (let i = 0; i < 100_000; i++) {
      w.sqlite.exec(`INSERT INTO khata_entry (id, tenant_id, party_id, direction, amount_paise, ref_type, occurred_at) VALUES ('k${i}','${ID.tenantId}','x','debit',${i + 1},'invoice','2026-10-17T10:00:00.000Z')`)
    }
    w.sqlite.exec('COMMIT')
    const t0 = Date.now()
    const b = await csvBundle(w.db, ['khata_entries'])
    const back = await createBackup(w.db)
    expect(b.counts.khata_entries).toBe(100_000)
    expect(back.rowCount).toBeGreaterThanOrEqual(100_000)
    expect((await verifyBackup(back.bytes)).valid).toBe(true)
    expect(Date.now() - t0).toBeLessThan(30_000)
  }, 60_000)
})
