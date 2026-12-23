import { PowerSyncDatabase, WASQLiteVFS } from '@powersync/web'
import { clearSyncConfig, databaseFile, loadSyncConfig, type SyncConfig } from './config'
import { TarazuConnector, type SyncSignals } from './connector'
import { checkDatabase, DataLostError } from './dataLoss'
import { countOpenIssues, pullIssues } from './issues'
import { OpLogWriter } from './oplog'
import { schema } from './schema'
import type { LocalDb } from './schemaDb'
import { syncStore } from './syncStore'

/**
 * The sync runtime: PowerSync database (SQLite WASM on OPFS in a SharedWorker), connector and op-log writer.
 * This module (and therefore @powersync/web and the WASM) is only ever imported dynamically, so it stays out of
 * the first-load bundle. Everything the UI needs lives in syncStore, which has no PowerSync dependency.
 */
export interface SyncRuntime {
  db: PowerSyncDatabase
  writer: OpLogWriter
  config: SyncConfig
  /** Re-reads queue length and open issues into syncStore. Call after local writes. */
  refresh(): Promise<void>
  connect(): Promise<void>
  /** Stops syncing but keeps every local row. */
  disconnect(): Promise<void>
  /** Makes the issue list the server's. Resolves to false when the server could not be asked; the list then stays. */
  pullIssues(): Promise<boolean>
}

const REFRESH_MS = 2000

let runtimePromise: Promise<SyncRuntime> | null = null
let activeConfig: SyncConfig | null = null

/** Sales waiting to reach the server. Zero when the queue cannot be read: the entry count is shown instead. */
async function pendingBills(db: PowerSyncDatabase): Promise<number> {
  try {
    const row = await db.get<{ n: number }>("SELECT count(*) AS n FROM ps_crud WHERE json_extract(data, '$.type') = 'op_log' AND json_extract(data, '$.data.entity_type') = 'invoice'")
    return row.n
  } catch {
    return 0
  }
}

/**
 * Unsent operations = queued op_log rows only. getUploadQueueStats() would also count the optimistic local-effect
 * writes (stock_balance, ...) that share the queue, and those are discarded, not sent.
 */
async function pendingOperations(db: PowerSyncDatabase): Promise<number> {
  try {
    const row = await db.get<{ n: number }>("SELECT count(*) AS n FROM ps_crud WHERE json_extract(data, '$.type') = 'op_log'")
    return row.n
  } catch {
    return (await db.getUploadQueueStats()).count
  }
}

/** Starts (once) and returns the runtime for the stored config. Rejects if the device is not configured. */
export function getSyncRuntime(): Promise<SyncRuntime> {
  runtimePromise ??= start().catch((e) => {
    runtimePromise = null
    throw e
  })
  return runtimePromise
}

async function start(): Promise<SyncRuntime> {
  const config = loadSyncConfig()
  if (!config) throw new Error('This device is not configured for sync (no device token)')
  activeConfig = config

  const db = new PowerSyncDatabase({
    schema,
    database: { dbFilename: databaseFile(), vfs: WASQLiteVFS.OPFSCoopSyncVFS, enableMultiTabs: typeof SharedWorker !== 'undefined' },
  })
  await db.init()
  if ((await checkDatabase(db as unknown as LocalDb, config)) === 'lost') {
    await db.close()
    throw new DataLostError(config.deviceId)
  }

  const refresh = async () => {
    const [pending, bills, issues] = await Promise.all([
      pendingOperations(db),
      pendingBills(db),
      countOpenIssues(db as unknown as LocalDb),
    ])
    syncStore.update({ pendingOps: pending, pendingBills: bills, openIssues: issues })
  }

  // one at a time, so an older answer never overwrites a newer one
  let pulling: Promise<unknown> = Promise.resolve()
  const pull = (): Promise<boolean> => {
    const next = pulling.then(async () => {
      try {
        await pullIssues(db as unknown as LocalDb, config)
        return true
      } catch {
        return false
      } finally {
        await refresh().catch(() => undefined)
      }
    })
    pulling = next
    return next
  }

  const signals: SyncSignals = {
    setAuthProblem: (code) => {
      syncStore.update({ authProblem: code })
      // revoked/invalid: stop talking to the server, keep the data. The badge turns to "Action required".
      if (code) void db.disconnect()
    },
    setUploadProblem: (uploadProblem) => syncStore.update({ uploadProblem }),
    issuesChanged: () => void pull(),
    uploaded: () => void refresh(),
  }
  const connector = new TarazuConnector({ apiBase: config.apiBase, deviceToken: config.deviceToken, signals })

  db.registerListener({
    statusChanged: (status) =>
      syncStore.update({
        connected: status.connected,
        hasSynced: status.hasSynced ?? false,
        lastSyncedAt: status.lastSyncedAt?.getTime() ?? null,
      }),
  })
  syncStore.update({
    active: true,
    connected: db.currentStatus.connected,
    hasSynced: db.currentStatus.hasSynced ?? false,
    lastSyncedAt: db.currentStatus.lastSyncedAt?.getTime() ?? null,
  })
  void navigator.storage?.persisted?.().then((storagePersistent) => syncStore.update({ storagePersistent }))
  await refresh()
  setInterval(() => void refresh().catch(() => undefined), REFRESH_MS)

  const runtime: SyncRuntime = {
    db,
    writer: new OpLogWriter(db, { deviceId: config.deviceId, storeId: config.storeId }),
    config,
    refresh,
    connect: () => db.connect(connector),
    disconnect: () => db.disconnect(),
    pullIssues: pull,
  }
  void runtime.connect().catch((e) => console.warn('sync connect failed; will stay local until retried', e))
  return runtime
}

/**
 * For a revoked or unregistered device: stop syncing and forget the credential, but DO NOT wipe the database.
 * Unsent operations are the merchant's sales; they stay on the device (and the badge says "Action required")
 * until the owner registers the device again or exports them. (PowerSync's own disconnectAndClear() deletes
 * local data including the upload queue, so it is deliberately not used here.)
 */
export async function disconnectAndClear(): Promise<void> {
  const runtime = runtimePromise ? await runtimePromise.catch(() => null) : null
  await runtime?.disconnect()
  clearSyncConfig()
  activeConfig = null
  runtimePromise = null
  syncStore.update({ active: false, connected: false })
}

export function currentConfig(): SyncConfig | null {
  return activeConfig
}
