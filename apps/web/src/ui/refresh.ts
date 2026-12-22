import { cacheApprovers, type ApproverFromApi } from '../billing/approvals'
import type { SyncConfig } from '../sync/config'
import type { LocalDb } from '../sync/schemaDb'

const ATTEMPTS = 3

/**
 * Take the owner PIN verifiers from the server. Retries: after a PIN is set or reset, the old one must not keep
 * approving because one request was slow. Gives up quietly; the next start or reconnect tries again.
 */
export async function refreshApprovers(
  db: LocalDb,
  { apiBase, deviceToken }: Pick<SyncConfig, 'apiBase' | 'deviceToken'>,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
  delayMs = 2000,
): Promise<void> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const res = await fetchImpl(`${apiBase}/v1/identity/approvers`, { headers: { Authorization: `Bearer ${deviceToken}` }, signal: AbortSignal.timeout(8000) })
      if (res.ok) return await cacheApprovers(db, (await res.json()) as ApproverFromApi[])
    } catch {
      // offline or server down
    }
    if (attempt < ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, delayMs * attempt))
  }
}
