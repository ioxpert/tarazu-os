import type { components } from '../api/schema'
import type { SyncConfig } from '../sync/config'
import type { LocalDb } from '../sync/schemaDb'

type TaxRulePage = components['schemas']['TaxRulePage']

/**
 * Takes the GST rules this phone does not have yet, oldest first, and returns how many came. Rules are only ever added
 * (a new rate is a new row with a later date), so the highest stored id says where to go on. Never throws: billing uses
 * the stored rules, and the next start or reconnect asks again.
 */
export async function pullTaxRules(
  db: Pick<LocalDb, 'getAll' | 'writeTransaction'>,
  { apiBase, deviceToken }: Pick<SyncConfig, 'apiBase' | 'deviceToken'>,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): Promise<number> {
  let added = 0
  try {
    for (;;) {
      const [{ last }] = await db.getAll<{ last: number | null }>('SELECT max(CAST(id AS INTEGER)) AS last FROM tax_rule')
      const res = await fetchImpl(`${apiBase}/v1/tax/rules?sinceId=${last ?? 0}`, { headers: { Authorization: `Bearer ${deviceToken}` }, signal: AbortSignal.timeout(8000) })
      if (!res.ok) return added
      const page = (await res.json()) as TaxRulePage
      if (page.rules.length === 0) return added
      await db.writeTransaction(async (tx) => {
        for (const r of page.rules) {
          await tx.execute('INSERT OR REPLACE INTO tax_rule (id, hsn_prefix, description, rate_bp, cess_bp, effective_from, notification_ref) VALUES (?, ?, ?, ?, ?, ?, ?)', [
            String(r.id), r.hsnPrefix, r.description, r.rateBp, r.cessBp, r.effectiveFrom, r.notificationRef ?? null,
          ])
        }
      })
      added += page.rules.length
      if (!page.more) return added
    }
  } catch {
    return added // offline or server down: what came so far is stored
  }
}
