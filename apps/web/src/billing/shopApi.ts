import type { components } from '../api/schema'
import { ApiProblem } from '../auth/api'
import type { SyncConfig } from '../sync/config'

export type Business = components['schemas']['Business']
export type BusinessRequest = components['schemas']['BusinessRequest']

async function refusal(res: Response): Promise<ApiProblem> {
  let problem: { code?: string; detail?: string } = {}
  try {
    problem = (await res.json()) as typeof problem
  } catch {
    /* not json */
  }
  return new ApiProblem(res.status, problem.code ?? String(res.status), problem.detail ?? `Request failed (${res.status})`)
}

/** The shop as the server has it now. */
export async function loadShop(cfg: Pick<SyncConfig, 'apiBase' | 'deviceToken'>, fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<Business> {
  const res = await fetchImpl(`${cfg.apiBase}/v1/identity/me`, { headers: { Authorization: `Bearer ${cfg.deviceToken}` }, signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw await refusal(res)
  const me = (await res.json()) as { business?: Business | null }
  if (!me.business) throw new ApiProblem(res.status, 'no_shop', 'This device has no shop')
  return me.business
}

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
  if (!res.ok) throw await refusal(res)
  return (await res.json()) as Business
}
