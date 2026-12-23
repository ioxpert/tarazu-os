import { getState, setState } from '../billing/settings'
import { saveSyncConfig, type SyncConfig } from './config'
import type { LocalDb } from './schemaDb'

const MARKER = 'db_marker'

/** The database on this phone is gone, or is not this counter's. Nothing may be sold on it. */
export class DataLostError extends Error {
  constructor(readonly deviceId: string) {
    super('the local database is missing')
  }
}

/**
 * A browser can clear a phone's database and keep its settings. Such a counter must not carry on: it would start its bill
 * numbers and entry order again from 1, and clash with what it already sent. So the database carries the counter's id, and
 * the settings remember that it did. A database that cannot be read throws; that is a different problem.
 */
export async function checkDatabase(db: LocalDb, config: SyncConfig): Promise<'ok' | 'lost'> {
  const marker = await getState(db, MARKER)
  if (marker === null ? config.dbMarked : marker !== config.deviceId) return 'lost'
  if (marker === null) await setState(db, MARKER, config.deviceId)
  if (!config.dbMarked) {
    config.dbMarked = true
    saveSyncConfig(config)
  }
  return 'ok'
}
