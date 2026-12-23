import type { components } from '../api/schema'
import { documentLabel } from '../billing/numbering'
import { deleteState } from '../billing/settings'
import type { SyncConfig } from './config'
import { removeLocalDocument, renumberKey, showNumber } from './localDocument'
import type { SyncTx } from './oplog'
import type { LocalDb } from './schemaDb'

type RejectedOperation = components['schemas']['RejectedOperation']
type RenumberedDocument = components['schemas']['RenumberedDocument']
type ConflictFlag = components['schemas']['ConflictFlag']

/** Close by themselves (stock comes in, the customer pays), so they are shown but never ask for action. */
export const QUIET_KINDS: readonly string[] = ['oversold', 'credit_limit_exceeded']

export interface Issue {
  /** Operation id of a refused entry, flag id of a review flag. */
  id: string
  /** rejected = not in the books; flagged = in the books, someone should look. */
  severity: 'rejected' | 'flagged'
  /** Refusal code or flag kind; several kinds joined with a comma when they come from an upload's answer. */
  kind: string
  /** The server's own words, for a refusal. For support only: never shown as the explanation. */
  detail: string | null
  /** Figures of a review flag. */
  data: Record<string, unknown>
  entityType: string | null
  entityId: string | null
  operationId: string | null
  opType: string | null
  series: string | null
  /** Document number as printed, when the entry has one. */
  label: string | null
  /** Item or party the entry is about. */
  name: string | null
  amountPaise: number | null
  partyId: string | null
  partyName: string | null
  deviceCode: string | null
  createdAt: string
}

export interface IssueLists {
  toFix: Issue[]
  toCheck: Issue[]
  goodToKnow: Issue[]
}

type Db = Pick<LocalDb, 'getAll' | 'writeTransaction'>

const isQuiet = (severity: string, code: string | null): boolean => severity === 'flagged' && (code ?? '').split(',').every((k) => QUIET_KINDS.includes(k))

/** How many entries need the owner. Drives "Action required". */
export async function countOpenIssues(db: Pick<LocalDb, 'getAll'>): Promise<number> {
  const rows = await db.getAll<{ severity: string; code: string | null; n: number }>('SELECT severity, code, count(*) AS n FROM op_issue GROUP BY severity, code')
  return rows.reduce((a, r) => a + (isQuiet(r.severity, r.code) ? 0 : Number(r.n)), 0)
}

const LIST_LIMIT = 500
const REMOVABLE = ['invoice', 'credit_note', 'purchase_receipt', 'purchase_return', 'payment', 'khata_entry']

/** Entries left out of the books, here or on another counter, leave this phone's totals. */
async function removeDismissed(tx: SyncTx, dismissed: RejectedOperation[]): Promise<void> {
  for (const type of REMOVABLE) {
    const ids = dismissed.filter((d) => d.entityType === type && d.opType === 'create').map((d) => d.entityId)
    if (ids.length === 0) continue
    const here = await tx.getAll<{ id: string }>(`SELECT id FROM ${type} WHERE id IN (SELECT value FROM json_each(?))`, [JSON.stringify(ids)])
    for (const { id } of here) await removeLocalDocument(tx, type, id)
  }
}

/** A number tried here is kept only while its entry is still refused; what the books say comes from the server. */
async function settleNumbers(tx: SyncTx, rejected: RejectedOperation[], renumbered: RenumberedDocument[]): Promise<void> {
  for (const d of renumbered) await showNumber(tx, d)
  if (rejected.length >= LIST_LIMIT) return // the list is cut off, so a missing entry proves nothing
  const still = new Set(rejected.map((r) => renumberKey(r.operationId)))
  for (const { id } of await tx.getAll<{ id: string }>("SELECT id FROM device_state WHERE id LIKE 'renumber:%'")) {
    if (!still.has(id)) await deleteState(tx, id)
  }
}

/**
 * Makes this phone's list the server's list, so an issue settled on another counter goes away here too. An issue that
 * an upload reported while the request was running is kept: the server may have answered before it knew.
 * Throws when the server cannot be asked; the list then stays as it was.
 */
export async function pullIssues(db: Db, cfg: Pick<SyncConfig, 'apiBase' | 'deviceToken'>, fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<void> {
  const before = await db.getAll<{ id: string }>('SELECT id FROM op_issue')
  const ask = async <T>(path: string): Promise<T> => {
    const res = await fetchImpl(`${cfg.apiBase}${path}`, { headers: { Authorization: `Bearer ${cfg.deviceToken}` }, signal: AbortSignal.timeout(8000) })
    if (!res.ok) throw new Error(`issues: ${res.status}`)
    return (await res.json()) as T
  }
  const [rejected, dismissed, renumbered, flags] = await Promise.all([
    ask<RejectedOperation[]>(`/v1/sync/rejected?limit=${LIST_LIMIT}`),
    ask<RejectedOperation[]>(`/v1/sync/rejected?status=dismissed&limit=${LIST_LIMIT}`),
    ask<RenumberedDocument[]>(`/v1/sync/renumbered?limit=${LIST_LIMIT}`),
    ask<ConflictFlag[]>(`/v1/sync/flags?status=open&limit=${LIST_LIMIT}`),
  ])

  await db.writeTransaction(async (tx) => {
    await removeDismissed(tx, dismissed)
    await settleNumbers(tx, rejected, renumbered)
    for (const r of before) await tx.execute('DELETE FROM op_issue WHERE id = ?', [r.id])
    const put = (v: Record<string, unknown>) => {
      const cols = Object.keys(v)
      return tx.execute(`INSERT OR REPLACE INTO op_issue (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, Object.values(v))
    }
    for (const r of rejected) {
      await put({
        id: r.operationId, severity: 'rejected', code: r.code ?? null, detail: r.detail ?? null, entity_type: r.entityType, entity_id: r.entityId,
        operation_id: r.operationId, op_type: r.opType, series: r.series ?? null, label: r.series && r.number != null ? documentLabel(r.series, r.number) : null, name: r.name ?? null,
        amount_paise: r.amountPaise ?? null, party_id: r.partyId ?? null, device_code: r.deviceCode ?? null, created_at: r.receivedAt,
      })
    }
    for (const f of flags) {
      // the upload's answer may have put the same flag here under its operation id a moment ago
      if (f.operationId) await tx.execute("DELETE FROM op_issue WHERE id = ? AND id <> ?", [f.operationId, f.id])
      await put({
        id: f.id, severity: 'flagged', code: f.kind, detail: JSON.stringify(f.detail), entity_type: f.entityType ?? null, entity_id: f.entityId ?? null,
        operation_id: f.operationId ?? null, created_at: f.createdAt,
      })
    }
  })
}

interface Row {
  id: string
  severity: 'rejected' | 'flagged'
  code: string | null
  detail: string | null
  entity_type: string | null
  entity_id: string | null
  operation_id: string | null
  op_type: string | null
  series: string | null
  label: string | null
  name: string | null
  amount_paise: number | null
  party_id: string | null
  device_code: string | null
  created_at: string
}

const LOCAL_ENTITY: Record<string, string> = {
  invoice: 'SELECT series, number, total_paise AS amount, party_id FROM invoice WHERE id = ?',
  credit_note: 'SELECT series, number, total_paise AS amount, party_id FROM credit_note WHERE id = ?',
  purchase_receipt: 'SELECT series, number, total_paise AS amount, supplier_id AS party_id FROM purchase_receipt WHERE id = ?',
  purchase_return: 'SELECT series, number, total_paise AS amount, supplier_id AS party_id FROM purchase_return WHERE id = ?',
  payment: 'SELECT amount_paise AS amount, party_id FROM payment WHERE id = ?',
  khata_entry: 'SELECT amount_paise AS amount, party_id FROM khata_entry WHERE id = ?',
  product: 'SELECT name FROM product WHERE id = ?',
  party: 'SELECT name FROM party WHERE id = ?',
}

function parse(detail: string | null): Record<string, unknown> {
  try {
    const v = JSON.parse(detail ?? '') as unknown
    return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The last known list, newest first. Works offline; what the server did not say is filled in from this phone's records. */
export async function listIssues(db: Pick<LocalDb, 'getAll'>): Promise<IssueLists> {
  const rows = await db.getAll<Row>('SELECT * FROM op_issue ORDER BY created_at DESC, id')
  const out: IssueLists = { toFix: [], toCheck: [], goodToKnow: [] }
  for (const r of rows) {
    const query = r.entity_type ? LOCAL_ENTITY[r.entity_type] : undefined
    const [local] = query && r.entity_id ? await db.getAll<{ series?: string; number?: number; amount?: number; party_id?: string | null; name?: string }>(query, [r.entity_id]) : []
    const partyId = r.party_id ?? local?.party_id ?? null
    const [party] = partyId ? await db.getAll<{ name: string | null }>('SELECT name FROM party WHERE id = ?', [partyId]) : []
    const amount = r.amount_paise ?? local?.amount
    const issue: Issue = {
      id: r.id,
      severity: r.severity,
      kind: r.code ?? '',
      detail: r.severity === 'rejected' ? r.detail : null,
      data: r.severity === 'flagged' ? parse(r.detail) : {},
      entityType: r.entity_type,
      entityId: r.entity_id,
      operationId: r.operation_id,
      opType: r.op_type,
      series: r.series,
      label: r.label ?? (local?.series && local.number != null ? documentLabel(local.series, Number(local.number)) : null),
      name: r.name ?? local?.name ?? null,
      amountPaise: amount == null ? null : Number(amount),
      partyId,
      partyName: party?.name ?? null,
      deviceCode: r.device_code,
      createdAt: r.created_at,
    }
    if (r.severity === 'rejected') out.toFix.push(issue)
    else if (isQuiet(r.severity, r.code)) out.goodToKnow.push(issue)
    else out.toCheck.push(issue)
  }
  return out
}
