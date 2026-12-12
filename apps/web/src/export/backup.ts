import { SCHEMA_VERSION } from '../sync/oplog'
import { schema } from '../sync/schema'
import type { LocalDb } from '../sync/schemaDb'

/**
 * A device backup is one text file, one JSON value per line:
 *   line 1      {"format":"tarazu-backup","version":1,"schemaVersion":N,"createdAt":...,"tables":{name:rows,...}}
 *   next lines  {"t":"table","r":{row}}
 *   last line   {"sha256":"..."}   SHA-256 of every byte before that line.
 * Reading is chunked per table. Verifying rejects a file that was cut, edited or is from a newer schema.
 * Restoring into a running device is not part of this: replaying an op-log must keep operation ids and
 * idempotency keys intact (rule 5), which needs its own slice.
 */
export const BACKUP_FORMAT = 'tarazu-backup'
export const BACKUP_VERSION = 1
/**
 * Not in a backup: queues of things already handled, and the cached owner-PIN verifiers (`approver`): a 4-digit PIN
 * behind a salted hash is brute-forceable offline, so that file must never leave the device in a backup.
 */
const SKIP = new Set(['held_bill', 'share_queue', 'consent_outbox', 'approver', 'op_log'])
/** op_log is insert-only in PowerSync (a plain SELECT sees nothing): the operations still waiting to upload are in its queue. */
const QUEUE = 'op_queue'
const CHUNK = 2000

const utf8 = new TextEncoder()
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
export const sha256 = async (bytes: Uint8Array) => hex(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

export interface BackupResult {
  blob: Blob
  bytes: Uint8Array
  checksum: string
  schemaVersion: number
  /** Rows over all tables. */
  rowCount: number
  /** Operations still waiting to upload (everything else of the history is on the server). */
  operations: number
}

export async function createBackup(db: LocalDb, now = new Date()): Promise<BackupResult> {
  const names = schema.tables.map((t) => t.name).filter((n) => !SKIP.has(n))
  const counts: Record<string, number> = {}
  for (const n of names) counts[n] = Number((await db.getAll<{ n: number }>(`SELECT COUNT(*) AS n FROM "${n}"`))[0]?.n ?? 0)
  // a test database has a real op_log and no queue table
  const source = await db.getAll<{ n: number }>('SELECT COUNT(*) AS n FROM ps_crud').then(
    () => ({ from: 'ps_crud', cols: 'id, tx_id, data' }),
    () => ({ from: 'op_log', cols: '*' }),
  )
  counts[QUEUE] = Number((await db.getAll<{ n: number }>(`SELECT COUNT(*) AS n FROM ${source.from}`))[0]?.n ?? 0)
  const chunks: Uint8Array[] = [
    utf8.encode(JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, schemaVersion: SCHEMA_VERSION, createdAt: now.toISOString(), tables: counts }) + '\n'),
  ]
  for (const n of names) {
    for (let offset = 0; offset < counts[n]; offset += CHUNK) {
      const rows = await db.getAll<Record<string, unknown>>(`SELECT * FROM "${n}" ORDER BY id LIMIT ${CHUNK} OFFSET ${offset}`)
      chunks.push(utf8.encode(rows.map((r) => JSON.stringify({ t: n, r })).join('\n') + '\n'))
      await tick()
    }
  }
  for (let offset = 0; offset < counts[QUEUE]; offset += CHUNK) {
    const rows = await db.getAll<Record<string, unknown>>(`SELECT ${source.cols} FROM ${source.from} ORDER BY ${source.from === 'ps_crud' ? 'id' : 'local_seq'} LIMIT ${CHUNK} OFFSET ${offset}`)
    chunks.push(utf8.encode(rows.map((r) => JSON.stringify({ t: QUEUE, r })).join('\n') + '\n'))
    await tick()
  }
  const body = concat(chunks)
  const checksum = await sha256(body)
  const bytes = concat([body, utf8.encode(JSON.stringify({ sha256: checksum }) + '\n')])
  return {
    blob: new Blob([bytes as BlobPart], { type: 'application/x-ndjson' }),
    bytes,
    checksum,
    schemaVersion: SCHEMA_VERSION,
    rowCount: Object.values(counts).reduce((a, b) => a + b, 0),
    operations: counts[QUEUE] ?? 0,
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export type BackupCheck =
  | { valid: true; schemaVersion: number; operations: number; rows: number; createdAt: string; tables: Record<string, number> }
  | { valid: false; reason: 'not_a_backup' | 'truncated' | 'checksum_mismatch' | 'newer_schema' | 'count_mismatch' }

/** Read-only verification of a backup file. Never writes anything. */
export async function verifyBackup(bytes: Uint8Array): Promise<BackupCheck> {
  const text = new TextDecoder().decode(bytes)
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  let header: { format?: string; version?: number; schemaVersion?: number; createdAt?: string; tables?: Record<string, number> }
  try {
    header = JSON.parse(lines[0] ?? '')
  } catch {
    return { valid: false, reason: 'not_a_backup' }
  }
  if (header.format !== BACKUP_FORMAT || header.version !== BACKUP_VERSION || typeof header.schemaVersion !== 'number' || !header.tables) return { valid: false, reason: 'not_a_backup' }
  let footer: { sha256?: string }
  try {
    footer = JSON.parse(lines.at(-1) ?? '')
  } catch {
    return { valid: false, reason: 'truncated' }
  }
  if (lines.length < 2 || typeof footer.sha256 !== 'string') return { valid: false, reason: 'truncated' }
  const bodyLen = bytes.length - utf8.encode(lines.at(-1)! + '\n').length
  if ((await sha256(bytes.subarray(0, bodyLen))) !== footer.sha256) return { valid: false, reason: 'checksum_mismatch' }
  if (header.schemaVersion > SCHEMA_VERSION) return { valid: false, reason: 'newer_schema' }
  const seen: Record<string, number> = {}
  for (const l of lines.slice(1, -1)) {
    const t = (JSON.parse(l) as { t: string }).t
    seen[t] = (seen[t] ?? 0) + 1
  }
  for (const [t, n] of Object.entries(header.tables)) if ((seen[t] ?? 0) !== n) return { valid: false, reason: 'count_mismatch' }
  return { valid: true, schemaVersion: header.schemaVersion, operations: header.tables[QUEUE] ?? 0, rows: lines.length - 2, createdAt: header.createdAt ?? '', tables: header.tables }
}
