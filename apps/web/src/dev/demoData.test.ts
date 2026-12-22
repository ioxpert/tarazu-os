import { describe, expect, it } from 'vitest'
import { seedStarterPack } from '../catalogue/seed'
import { OpLogWriter } from '../sync/oplog'
import { makeSchemaDb } from '../sync/schemaDb'
import { seedDemoData } from './demoData'

const SCOPE = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  storeId: '11111111-1111-4111-8111-111111111111',
  deviceId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d',
  actorUserId: null,
}
const NOW = Date.parse('2026-10-17T10:00:00.000Z')

describe('seedDemoData', () => {
  it.each(['grocery', 'general'] as const)('fills a %s shop with a fortnight of trade, once', async (type) => {
    const { db } = await makeSchemaDb()
    const writer = new OpLogWriter(db, { deviceId: SCOPE.deviceId, storeId: SCOPE.storeId }, () => NOW)
    await seedStarterPack(writer, db, SCOPE, type, undefined, { now: new Date(NOW - 30 * 86_400_000) })

    await expect(seedDemoData(writer, db, SCOPE, { now: NOW })).rejects.toThrow(/owner PIN/)
    await db.execute("INSERT INTO approver (id, display_name, pin_salt, pin_hash, iterations, fetched_at) VALUES ('owner', 'Owner', 's', 'h', 1, ?)", [new Date(NOW).toISOString()])

    const summary = await seedDemoData(writer, db, SCOPE, { now: NOW })
    expect(summary!.bills).toBeGreaterThanOrEqual(70)

    const one = async (sql: string) => Number((await db.getAll<{ n: number }>(sql))[0].n)
    expect(await one('SELECT COUNT(*) AS n FROM invoice')).toBe(summary!.bills)
    expect(await one('SELECT COUNT(DISTINCT invoice_date) AS n FROM invoice')).toBe(14)
    expect(await one(`SELECT COUNT(*) AS n FROM invoice WHERE created_at > '${new Date(NOW).toISOString()}'`)).toBe(0)
    expect(await one('SELECT COUNT(*) AS n FROM khata_balance WHERE balance_paise > 0')).toBeGreaterThan(0)
    expect(await one('SELECT COUNT(*) AS n FROM shift')).toBe(1)
    expect(await one('SELECT COUNT(*) AS n FROM stock_balance WHERE qty_milli < 0')).toBe(0)

    expect(await seedDemoData(writer, db, SCOPE, { now: NOW })).toBeNull()
    expect(await one('SELECT COUNT(*) AS n FROM invoice')).toBe(summary!.bills)
  }, 60_000)
})
