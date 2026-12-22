import { deleteState, getJson, getState, setJson } from '../billing/settings'
import type { CartLine } from '../billing/types'
import type { LocalDb } from '../sync/schemaDb'
import type { BillState } from './billStore'

/** The bill in progress, kept in device_state (local only, never synced) so a reload or a killed app does not lose it. */
const KEY = 'draft_bill'

export async function saveDraft(db: LocalDb, state: BillState): Promise<void> {
  if (state.lines.length === 0 && !state.customer && !state.billDiscount) return deleteState(db, KEY)
  await setJson(db, KEY, state)
}

function isLine(l: unknown): l is CartLine {
  const line = l as Partial<CartLine> | null
  return !!line && typeof line === 'object' &&
    [line.lineId, line.productId, line.name].every((v) => typeof v === 'string') &&
    [line.qtyMilli, line.unitPricePaise, line.taxRateBp].every((v) => Number.isFinite(v))
}

function isState(s: unknown): s is BillState {
  const state = s as Partial<BillState> | null
  return !!state && typeof state === 'object' && Array.isArray(state.lines) && state.lines.every(isLine) &&
    (state.billDiscount === null || typeof state.billDiscount === 'object') &&
    (state.customer === null || (typeof state.customer?.id === 'string' && typeof state.customer.name === 'string')) &&
    (state.requestId === null || typeof state.requestId === 'string')
}

/** The saved bill, or null when there is none, it cannot be read, or it was already sold. */
export async function loadDraft(db: LocalDb): Promise<BillState | null> {
  const draft = await getJson<unknown>(db, KEY)
  if (!isState(draft)) return null
  // the app can die between saving the sale and clearing the bill: that bill must not be offered again
  if (draft.requestId && (await getState(db, `sale_req:${draft.requestId}`)) !== null) {
    await deleteState(db, KEY)
    return null
  }
  return draft
}
