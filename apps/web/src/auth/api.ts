import type { components } from '../api/schema'

type S = components['schemas']

export type OtpConfig = S['OtpConfig']
export type SignupStarted = S['SignupStarted']
export type SignupProgress = S['SignupProgress']
export type LoginStarted = S['LoginStarted']
export type Session = S['Session']
export type Channel = 'email' | 'phone'

/** A server refusal. `code` is the stable problem+json code (invalid_code, code_expired, too_many_attempts, ...). */
export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string,
  ) {
    super(detail)
  }
}

export const DEFAULT_API_BASE = '/api'

async function call<T>(
  base: string,
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; fetchImpl?: typeof fetch } = {},
): Promise<T> {
  const headers: Record<string, string> = {}
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const res = await doFetch(`${base}${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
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
  if (res.status === 204 || res.status === 202) {
    const text = await res.text().catch(() => '')
    return (text ? JSON.parse(text) : undefined) as T
  }
  return (await res.json()) as T
}

/** Public onboarding/login calls (no credential) and the two session-authenticated ones. */
export function authApi(base: string = DEFAULT_API_BASE, fetchImpl?: typeof fetch) {
  const f = { fetchImpl }
  return {
    config: () => call<OtpConfig>(base, 'GET', '/v1/auth/otp/config', f),
    startSignup: (body: components['schemas']['SignupStartRequest']) =>
      call<SignupStarted>(base, 'POST', '/v1/auth/signup/start', { ...f, body }),
    verifySignup: (signupToken: string, channel: Channel, code: string) =>
      call<SignupProgress>(base, 'POST', '/v1/auth/signup/verify', { ...f, body: { signupToken, channel, code } }),
    resendSignup: (signupToken: string, channel: Channel) =>
      call<void>(base, 'POST', '/v1/auth/signup/resend', { ...f, body: { signupToken, channel } }),
    startLogin: (channel: Channel, contact: string) =>
      call<LoginStarted>(base, 'POST', '/v1/auth/login/start', { ...f, body: { channel, contact } }),
    verifyLogin: (challengeToken: string, code: string) =>
      call<Session>(base, 'POST', '/v1/auth/login/verify', { ...f, body: { challengeToken, code } }),
    logout: (token: string) => call<void>(base, 'POST', '/v1/auth/logout', { ...f, token }),
    listStores: (token: string) => call<components['schemas']['Store'][]>(base, 'GET', '/v1/identity/stores', { ...f, token }),
    registerDevice: (token: string, deviceId: string, storeId: string, label: string) =>
      call<components['schemas']['DeviceRegistered']>(base, 'PUT', `/v1/identity/devices/${deviceId}`, {
        ...f,
        token,
        body: { storeId, label },
      }),
    setPin: (token: string, userId: string, pin: string, reason: string) =>
      call<void>(base, 'PUT', `/v1/identity/users/${userId}/pin`, { ...f, token, body: { pin, reason } }),
  }
}

/** Server codes with their own words, and the codes that share them. */
const ERROR_KEYS: Record<string, string> = {
  invalid_code: 'invalid_code',
  code_expired: 'code_expired',
  too_many_attempts: 'too_many_attempts',
  resend_too_soon: 'resend_too_soon',
  too_many_requests: 'too_many_requests',
  contact_in_use: 'contact_in_use',
  contact_required: 'contact_required',
  invalid_contact: 'invalid_contact',
  otp_not_configured: 'not_configured',
  otp_channel_unavailable: 'not_configured',
  otp_delivery_failed: 'delivery_failed',
  signup_closed: 'signup_expired',
  signup_not_found: 'signup_expired',
  token_invalid: 'signup_expired',
  session_expired: 'session_expired',
  invalid_token: 'session_expired',
  permission_denied: 'ask_owner',
}

/** The translation key for a failure; anything that never reached the server is "offline". */
export function messageKeyFor(p: unknown): string {
  if (!(p instanceof ApiProblem)) return 'account.error.offline'
  return `account.error.${ERROR_KEYS[p.code] ?? 'generic'}`
}
