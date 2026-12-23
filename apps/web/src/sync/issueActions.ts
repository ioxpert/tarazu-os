import type { components } from '../api/schema'
import { allocateNumber, creditNoteSeries, invoiceSeries, purchaseReturnSeries, purchaseSeries, type SeriesOwner } from '../billing/numbering'
import { deleteState, getJson, setJson } from '../billing/settings'
import type { SyncConfig } from './config'
import type { Issue } from './issues'
import { removeLocalDocument, renumberKey, showNumber, type PendingNumber } from './localDocument'
import type { LocalDb } from './schemaDb'

type OperationResult = components['schemas']['OperationResult']

/** What an action needs from the sync runtime. */
export interface ActionRuntime {
  db: Pick<LocalDb, 'getAll' | 'writeTransaction'>
  config: Pick<SyncConfig, 'apiBase' | 'deviceToken' | 'deviceId' | 'deviceCode'>
  pullIssues(): Promise<boolean>
}
export interface Staff {
  userId: string
  pin: string
}
/** done = settled now; already = someone settled it before; refused = the server still cannot take it (the list says why). */
export type ActionOutcome = 'done' | 'already' | 'refused'

export type ActionErrorCode = 'offline' | 'wrong_pin' | 'locked' | 'not_allowed' | 'failed'
export class IssueActionError extends Error {
  constructor(readonly code: ActionErrorCode) {
    super(code)
  }
}

const NUMBERED = { invoice: invoiceSeries, credit_note: creditNoteSeries, purchase_receipt: purchaseSeries, purchase_return: purchaseReturnSeries } as const
type Numbered = keyof typeof NUMBERED
const isNumbered = (type: string | null): type is Numbered => type !== null && type in NUMBERED

const NUMBER_TAKEN = new Set(['duplicate_invoice_number', 'duplicate_credit_note_number', 'duplicate_receipt_number', 'duplicate_purchase_return_number'])
export const canRenumber = (issue: Issue): boolean => NUMBER_TAKEN.has(issue.kind) && isNumbered(issue.entityType) && issue.series !== null

/**
 * Later bills and stock name a customer or an item, so one that is left out would keep all of those out of the books too;
 * a stock entry cannot be found again on this phone to take it back. Sending them again is what helps.
 */
export const canLeaveOut = (issue: Pick<Issue, 'entityType' | 'opType'>): boolean =>
  issue.opType !== 'create' || !['party', 'product', 'stock_movement'].includes(issue.entityType ?? '')

/** Null = the server says this was settled before. */
async function post(rt: ActionRuntime, staff: Staff, path: string, body: unknown, fetchImpl: typeof fetch): Promise<Response | null> {
  let res: Response
  try {
    res = await fetchImpl(`${rt.config.apiBase}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rt.config.deviceToken}`, 'X-Staff-Id': staff.userId, 'X-Staff-Pin': staff.pin },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
  } catch {
    throw new IssueActionError('offline')
  }
  if (res.ok) return res
  const { code } = (await res.json().catch(() => ({}))) as { code?: string }
  if (code === 'not_rejected' || code === 'flag_not_found') return null
  if (code === 'pin_locked') throw new IssueActionError('locked')
  if (code === 'invalid_pin' || code === 'pin_not_set') throw new IssueActionError('wrong_pin')
  throw new IssueActionError(res.status === 403 ? 'not_allowed' : 'failed')
}

const forget = (rt: ActionRuntime, issue: Issue) => rt.db.writeTransaction((tx) => tx.execute('DELETE FROM op_issue WHERE id = ?', [issue.id]))

async function reapply(rt: ActionRuntime, issue: Issue, staff: Staff, body: Record<string, unknown>, fetchImpl: typeof fetch): Promise<OperationResult | null> {
  const res = await post(rt, staff, `/v1/sync/rejections/${issue.operationId ?? issue.id}/reapply`, { ...body, expectedStatus: 'rejected' }, fetchImpl)
  return res ? ((await res.json()) as OperationResult) : null
}

/** Sends the entry to the books again as it is. */
export async function retryIssue(rt: ActionRuntime, issue: Issue, staff: Staff, reason: string, fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<ActionOutcome> {
  const result = await reapply(rt, issue, staff, { reason }, fetchImpl)
  if (result?.status !== 'rejected') await forget(rt, issue)
  await rt.pullIssues()
  return result === null ? 'already' : result.status === 'rejected' ? 'refused' : 'done'
}

/** 'A1-26-27' or 'A1B2C3D4-CN-2025-26' -> '2026-27', '2025-26': the document stays in the year it was made in. */
function yearOf(series: string): string {
  const m = /(\d{2})-(\d{2})$/.exec(series)
  if (!m) throw new IssueActionError('failed')
  return `20${m[1]}-${m[2]}`
}

/**
 * Gives a document whose number was taken the next number of this counter. The number is written down before it is sent
 * and sent again until the server answers, so a lost reply uses up one number, not two.
 */
export async function renumberIssue(rt: ActionRuntime, issue: Issue, staff: Staff, reason: string, fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<ActionOutcome> {
  const { entityType, entityId, series: oldSeries } = issue
  if (!isNumbered(entityType) || !entityId || !oldSeries) throw new IssueActionError('failed')
  const operationId = issue.operationId ?? issue.id
  const owner: SeriesOwner = rt.config
  const next = await rt.db.writeTransaction(async (tx) => {
    const kept = await getJson<PendingNumber>(tx, renumberKey(operationId))
    if (kept) return kept
    const series = NUMBERED[entityType](owner, yearOf(oldSeries))
    const fresh: PendingNumber = { entityType, entityId, series, number: await allocateNumber(tx, series) }
    await setJson(tx, renumberKey(operationId), fresh)
    return fresh
  })
  const result = await reapply(rt, issue, staff, { payloadPatch: { series: next.series, number: next.number }, reason }, fetchImpl)
  if (result?.status === 'rejected') {
    // that number is taken as well: the next try must use another one
    if (NUMBER_TAKEN.has(result.code ?? '')) await rt.db.writeTransaction((tx) => deleteState(tx, renumberKey(operationId)))
    await rt.pullIssues()
    return 'refused'
  }
  // settled by someone else: the number in the books is not this one, the pull brings the right one
  if (result) await rt.db.writeTransaction((tx) => showNumber(tx, next))
  await forget(rt, issue)
  await rt.pullIssues()
  return result === null ? 'already' : 'done'
}

/** Leaves the entry out of the books for good, and out of this phone's totals. */
export async function dismissIssue(rt: ActionRuntime, issue: Issue, staff: Staff, reason: string, fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<ActionOutcome> {
  const res = await post(rt, staff, `/v1/sync/rejections/${issue.operationId ?? issue.id}/dismiss`, { reason }, fetchImpl)
  if (res) {
    await rt.db.writeTransaction(async (tx) => {
      if (issue.opType === 'create' && issue.entityType && issue.entityId) await removeLocalDocument(tx, issue.entityType, issue.entityId)
      await deleteState(tx, renumberKey(issue.operationId ?? issue.id))
    })
  }
  await forget(rt, issue)
  await rt.pullIssues()
  return res ? 'done' : 'already'
}

/** "I looked at it": closes a review flag. */
export async function resolveFlag(rt: ActionRuntime, issue: Issue, staff: Staff, reason: string, fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<ActionOutcome> {
  const res = await post(rt, staff, `/v1/sync/flags/${issue.id}/resolve`, { status: 'resolved', note: reason }, fetchImpl)
  await forget(rt, issue)
  await rt.pullIssues()
  return res ? 'done' : 'already'
}
