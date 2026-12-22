import type { components } from '../api/schema'
import { ApiProblem } from '../auth/api'
import type { SyncConfig } from '../sync/config'

export type Business = components['schemas']['Business']
export type BusinessRequest = components['schemas']['BusinessRequest']

/** Change the shop on the server: this device's token plus the owner's PIN (ADR 0004). Needs the internet. */
export async function saveShop(
  cfg: Pick<SyncConfig, 'apiBase' | 'deviceToken'>,
  staff: { userId: string; pin: string },
  businessId: string,
  body: BusinessRequest,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
): Promise<Business> {
  const res = await fetchImpl(`${cfg.apiBase}/v1/identity/businesses/${businessId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.deviceToken}`,
      'X-Staff-Id': staff.userId,
      'X-Staff-Pin': staff.pin,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let problem: { code?: string; detail?: string } = {}
    try {
      problem = (await res.json()) as typeof problem
    } catch {
      /* not json */
    }
    throw new ApiProblem(res.status, problem.code ?? String(res.status), problem.detail ?? `Request failed (${res.status})`)
  }
  return (await res.json()) as Business
}
