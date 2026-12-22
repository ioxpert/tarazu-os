import type { SyncSnapshot } from './syncStore'

/** The three states a merchant sees (PRD). */
export type SyncState = 'saved_on_device' | 'backed_up' | 'action_required'

/** Text the UI translates: a key under `sync.` in the language files, plus its values. */
export interface Msg {
  key: string
  values?: Record<string, string | number>
}

export interface SyncStateInfo {
  state: SyncState
  labelKey: string
  /** Why; shown in the badge detail. */
  reasons: Msg[]
  /** Non-blocking advice that does not change the state. */
  warnings: Msg[]
}

/** How long after the last server contact an offline, fully-uploaded device still counts as backed up. */
export const OFFLINE_GRACE_MS = 15 * 60 * 1000

const AUTH_KEYS: Record<string, string> = {
  device_revoked: 'sync.revoked',
  invalid_token: 'sync.invalidToken',
  authentication_required: 'sync.authRequired',
}

const info = (state: SyncState, reasons: Msg[], warnings: Msg[]): SyncStateInfo => ({ state, labelKey: `sync.label.${state}`, reasons, warnings })

export function deriveSyncState(s: SyncSnapshot, now: number = Date.now()): SyncStateInfo {
  const actions: Msg[] = []
  if (s.authProblem) actions.push(AUTH_KEYS[s.authProblem] ? { key: AUTH_KEYS[s.authProblem] } : { key: 'sync.authOther', values: { code: s.authProblem } })
  if (s.uploadProblem) {
    actions.push({ key: 'sync.uploadRefused', values: { code: s.uploadProblem.code || s.uploadProblem.status, detail: s.uploadProblem.detail } })
  }
  if (s.openIssues > 0) actions.push({ key: 'sync.issues', values: { count: s.openIssues } })

  const warnings: Msg[] = []
  if (s.storagePersistent === false && s.pendingOps > 0) warnings.push({ key: 'sync.storage' })

  if (actions.length > 0) return info('action_required', actions, warnings)

  const saved: Msg[] = []
  if (s.pendingOps > 0) saved.push({ key: 'sync.pending', values: { count: s.pendingOps } })
  if (!s.hasSynced) saved.push({ key: 'sync.neverSynced' })
  else if (!s.connected && (s.lastSyncedAt === null || now - s.lastSyncedAt > OFFLINE_GRACE_MS)) saved.push({ key: 'sync.offline' })
  if (saved.length > 0) return info('saved_on_device', saved, warnings)
  return info('backed_up', [{ key: 'sync.allSent' }], warnings)
}
