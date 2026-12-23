import { beforeEach, describe, expect, it } from 'vitest'
import { makeSchemaDb } from './schemaDb'
import { getState, setState } from '../billing/settings'
import { databaseFile, loadSyncConfig, saveSyncConfig, startOnFreshDatabase, type SyncConfig } from './config'
import { checkDatabase } from './dataLoss'
import type { LocalDb } from './schemaDb'

const IDENTITY = { tenantId: '00000000-0000-4000-8000-000000000001', storeId: '11111111-1111-4111-8111-111111111111', deviceId: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d' }
const config = (over: Partial<SyncConfig> = {}): SyncConfig => ({ apiBase: '/api', deviceToken: 'tzd.t.d.s', deviceId: IDENTITY.deviceId, storeId: IDENTITY.storeId, tenantId: IDENTITY.tenantId, ...over })
/** What the next start of the app would read. */
const stored = () => loadSyncConfig()!

describe('a phone that lost its data', () => {
  beforeEach(() => localStorage.clear())

  it('a new phone, and one set up before this check, are fine and get marked', async () => {
    const { db } = await makeSchemaDb()
    saveSyncConfig(config())
    expect(await checkDatabase(db, stored())).toBe('ok')
    expect(stored().dbMarked).toBe(true)
    expect(await getState(db, 'db_marker')).toBe(IDENTITY.deviceId)
    expect(await checkDatabase(db, stored())).toBe('ok')
  })

  it('an empty database under a phone that had one is lost, and stays lost until someone signs in', async () => {
    const { db } = await makeSchemaDb()
    saveSyncConfig(config({ dbMarked: true }))
    expect(await checkDatabase(db, stored())).toBe('lost')
    expect(await checkDatabase(db, stored())).toBe('lost')
    expect(await getState(db, 'db_marker')).toBeNull()
  })

  it("another counter's database is not taken over", async () => {
    const { db } = await makeSchemaDb()
    await setState(db, 'db_marker', 'another-device')
    saveSyncConfig(config())
    expect(await checkDatabase(db, stored())).toBe('lost')
    expect(await getState(db, 'db_marker')).toBe('another-device')
  })

  it('closed between the two marks: still fine', async () => {
    const { db } = await makeSchemaDb()
    await setState(db, 'db_marker', IDENTITY.deviceId)
    saveSyncConfig(config())
    expect(await checkDatabase(db, stored())).toBe('ok')
    expect(stored().dbMarked).toBe(true)
  })

  it('a database that cannot be read is an error, never "lost"', async () => {
    const broken = { getAll: async () => Promise.reject(new Error('disk')), execute: async () => Promise.reject(new Error('disk')) } as unknown as LocalDb
    await expect(checkDatabase(broken, config({ dbMarked: true }))).rejects.toThrow('disk')
  })

  it('signing in again forgets the old counter and leaves its file alone', () => {
    saveSyncConfig(config({ dbMarked: true }))
    expect(databaseFile()).toBe('tarazu.db')
    expect(startOnFreshDatabase(IDENTITY.deviceId)).toBe(true)
    expect(loadSyncConfig()).toBeNull()
    const next = databaseFile()
    expect(next).toMatch(/^tarazu-[0-9a-f-]{36}\.db$/)
    expect(databaseFile()).toBe(next)
  })

  it('a second tab left open on the "gone" screen cannot throw away the new counter', () => {
    saveSyncConfig(config({ dbMarked: true }))
    startOnFreshDatabase(IDENTITY.deviceId)
    const file = databaseFile()
    saveSyncConfig(config({ deviceId: 'new-counter' }))
    expect(startOnFreshDatabase(IDENTITY.deviceId)).toBe(false)
    expect(loadSyncConfig()?.deviceId).toBe('new-counter')
    expect(databaseFile()).toBe(file)
  })

  it('a second tab, while the first is still signing in, keeps the file already chosen', () => {
    saveSyncConfig(config({ dbMarked: true }))
    startOnFreshDatabase(IDENTITY.deviceId)
    const file = databaseFile()
    expect(startOnFreshDatabase(IDENTITY.deviceId)).toBe(true)
    expect(databaseFile()).toBe(file)
  })
})
