import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '../auth/api'
import { loadSession, saveSession } from '../auth/session'
import { initI18n } from '../i18n'
import { loadSyncConfig, saveSyncConfig } from '../sync/config'
import OnboardingPage, { leaveAccount } from './OnboardingPage'

type Handler = (body: Record<string, unknown>, init: RequestInit) => { status?: number; body?: unknown }

function mockApi(routes: Record<string, Handler>) {
  const calls: { path: string; body: Record<string, unknown>; auth?: string }[] = []
  const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = `${init.method ?? 'GET'} ${url.replace('/api', '')}`
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {}
    calls.push({ path, body, auth: (init.headers as Record<string, string> | undefined)?.Authorization })
    const route = Object.entries(routes).find(([k]) => path.startsWith(k))
    if (!route) return new Response('{}', { status: 404 })
    const out = route[1](body, init)
    const status = out.status ?? 200
    return new Response(status === 204 ? null : JSON.stringify(out.body ?? {}), { status })
  })
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls }
}

const config = (over: Record<string, unknown>) => ({
  enabled: true,
  mode: 'either',
  channels: ['email', 'phone'],
  signupRequires: [],
  codeTtlMinutes: 10,
  resendSeconds: 60,
  ...over,
})

const session = (over: Partial<Session> = {}): Session => ({
  token: 'tzs.t.s.x',
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  tenantId: '00000000-0000-7000-8000-000000000001',
  userId: '00000000-0000-7000-8000-000000000004',
  roles: ['owner'],
  ...over,
})

const challenge = (channel: string, sentTo: string) => ({
  channel,
  sentTo,
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  resendAfter: new Date(Date.now() + 60_000).toISOString(),
})

const onDone = vi.fn()

function renderPage(routes: Record<string, Handler>, mode: 'signup' | 'signin' | 'pin' = 'signup') {
  const api = mockApi(routes)
  render(<OnboardingPage mode={mode} fetchImpl={api.fetchImpl} onDone={onDone} />)
  return api
}

const TENANT = '00000000-0000-7000-8000-000000000001'
const STORE = '00000000-0000-7000-8000-000000000003'
const linked = () => saveSyncConfig({ apiBase: '/api', deviceToken: 'tzd.t.d.s', deviceId: 'd', storeId: STORE, tenantId: TENANT })
const registers = (api: { calls: { path: string }[] }) => api.calls.filter((c) => c.path.startsWith('PUT /v1/identity/devices/'))

beforeAll(async () => {
  await initI18n()
})
beforeEach(() => {
  localStorage.clear()
  window.location.hash = '#/account/new'
  onDone.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('config-driven fields', () => {
  const cases: [string, string[], string[], boolean, boolean][] = [
    ['email', ['email'], ['email'], true, false],
    ['phone', ['phone'], ['phone'], false, true],
    ['either', ['email', 'phone'], [], true, true],
    ['both', ['email', 'phone'], ['email', 'phone'], true, true],
  ]
  it.each(cases)('mode %s', async (mode, channels, signupRequires, email, phone) => {
    renderPage({ 'GET /v1/auth/otp/config': () => ({ body: config({ mode, channels, signupRequires }) }) })
    await screen.findByLabelText(/your name/i)
    expect(!!screen.queryByLabelText(/^email/i)).toBe(email)
    expect(!!screen.queryByLabelText(/^phone/i)).toBe(phone)
    if (mode === 'both') {
      expect(screen.getByLabelText(/^email/i)).toBeRequired()
      expect(screen.getByLabelText(/^phone/i)).toBeRequired()
    }
    if (mode === 'either') expect(screen.getByLabelText(/^email/i)).not.toBeRequired()
  })

  it('says so when sign-in is not configured', async () => {
    renderPage({ 'GET /v1/auth/otp/config': () => ({ body: config({ enabled: false }) }) })
    expect(await screen.findByText(/not configured on this server/i)).toBeInTheDocument()
  })
})

describe('sign-up', () => {
  const both = {
    'GET /v1/auth/otp/config': () => ({ body: config({ mode: 'both', signupRequires: ['email', 'phone'] }) }),
    'POST /v1/auth/signup/start': () => ({ status: 202, body: { signupToken: 'tok.1', challenges: [challenge('email', 'a***@x.in'), challenge('phone', '+91*******10')] } }),
  }

  async function fillDetails() {
    fireEvent.change(await screen.findByLabelText(/your name/i), { target: { value: 'Asha' } })
    fireEvent.change(screen.getByLabelText(/business name/i), { target: { value: 'Rao Stores' } })
    fireEvent.change(screen.getByLabelText(/^email/i), { target: { value: 'a@x.in' } })
    fireEvent.change(screen.getByLabelText(/^phone/i), { target: { value: '9876543210' } })
    fireEvent.click(screen.getByRole('button', { name: /send codes/i }))
  }

  it('verifies both contacts, saves the session and sets up the device', async () => {
    let verified = 0
    const api = renderPage({
      ...both,
      'POST /v1/auth/signup/verify': () =>
        ++verified === 1
          ? { body: { status: 'pending', remainingChannels: ['phone'] } }
          : { body: { status: 'completed', remainingChannels: [], session: session(), businessId: 'b', storeId: '00000000-0000-7000-8000-000000000003' } },
      'PUT /v1/identity/devices/': () => ({ status: 201, body: { id: 'd', storeId: 's', token: 'tzd.00000000-0000-7000-8000-000000000001.00000000-0000-7000-8000-0000000000dd.secret' } }),
      'PUT /v1/identity/users/': () => ({ status: 204 }),
      'POST /v1/auth/logout': () => ({ status: 204 }),
    })
    await fillDetails()
    const email = await screen.findByLabelText(/code sent to a\*\*\*@x.in/i)
    await waitFor(() => expect(email).toHaveFocus())
    expect(email).toHaveAttribute('autocomplete', 'one-time-code')
    expect(email).toHaveAttribute('inputmode', 'numeric')
    fireEvent.change(email, { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: /confirm email/i }))
    await screen.findByText(/email confirmed/i)
    expect(screen.queryByLabelText(/a\*\*\*@x.in/i)).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/code sent to \+91/i), { target: { value: '654321' } })
    fireEvent.click(screen.getByRole('button', { name: /confirm phone/i }))

    // registered at once, no extra button, then the owner PIN
    await screen.findByLabelText(/^owner pin/i)
    expect(api.calls.find((c) => c.path.startsWith('POST /v1/auth/signup/start'))?.body).toMatchObject({ email: 'a@x.in', phone: '9876543210' })
    expect(api.calls.find((c) => c.path.startsWith('POST /v1/auth/signup/start'))?.auth).toBeUndefined()
    const reg = registers(api)[0] as unknown as { auth: string; body: Record<string, unknown> }
    expect(reg.auth).toBe('Bearer tzs.t.s.x')
    expect(reg.body).toMatchObject({ storeId: STORE })
    expect(loadSyncConfig()).toMatchObject({ deviceToken: expect.stringMatching(/^tzd\./), storeId: STORE, tenantId: TENANT })

    fireEvent.change(screen.getByLabelText(/^owner pin/i), { target: { value: '482915' } })
    fireEvent.change(screen.getByLabelText(/enter the pin again/i), { target: { value: '482915' } })
    fireEvent.click(screen.getByRole('button', { name: /save pin/i }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    const pin = api.calls.find((c) => c.path.startsWith('PUT /v1/identity/users/'))!
    expect(pin.path).toBe(`PUT /v1/identity/users/${session().userId}/pin`)
    expect(pin.body).toMatchObject({ pin: '482915' })
    // the owner's session does not stay on the counter phone
    expect(loadSession()).toBeNull()
    expect(api.calls.some((c) => c.path.startsWith('POST /v1/auth/logout'))).toBe(true)
  })

  it.each([
    ['invalid_code', 401, /not right/i],
    ['code_expired', 410, /expired/i],
    ['too_many_attempts', 429, /too many wrong codes/i],
  ])('shows a clear message for %s', async (code, status, text) => {
    renderPage({ ...both, 'POST /v1/auth/signup/verify': () => ({ status, body: { code, detail: 'x' } }) })
    await fillDetails()
    fireEvent.change(await screen.findByLabelText(/code sent to a\*\*\*@x.in/i), { target: { value: '111111' } })
    fireEvent.click(screen.getByRole('button', { name: /confirm email/i }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(text))
  })

  it('counts down before a code can be sent again, then resends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const api = renderPage({ ...both, 'POST /v1/auth/signup/resend': () => ({ status: 202 }) })
    await fillDetails()
    const resend = await screen.findAllByRole('button', { name: /send again in \d+s/i })
    expect(resend[0]).toBeDisabled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000)
    })
    const ready = await screen.findAllByRole('button', { name: /send a new code/i }, { timeout: 4000 })
    fireEvent.click(ready[0])
    await waitFor(() => expect(api.calls.some((c) => c.path.startsWith('POST /v1/auth/signup/resend'))).toBe(true))
    expect(await screen.findAllByRole('button', { name: /send again in \d+s/i })).toHaveLength(1) // only the resent contact restarts its countdown
  })

  it('shows the already-have-an-account message', async () => {
    renderPage({ ...both, 'POST /v1/auth/signup/start': () => ({ status: 409, body: { code: 'contact_in_use', detail: 'x' } }) })
    await fillDetails()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/already has an account/i))
  })

  it('either mode needs at least one contact', async () => {
    const api = renderPage({ 'GET /v1/auth/otp/config': () => ({ body: config({}) }) })
    fireEvent.change(await screen.findByLabelText(/your name/i), { target: { value: 'A' } })
    fireEvent.change(screen.getByLabelText(/business name/i), { target: { value: 'B' } })
    fireEvent.click(screen.getByRole('button', { name: /send code/i }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/email, a phone number, or both/i))
    expect(api.calls.some((c) => c.path.includes('signup/start'))).toBe(false)
  })
})

const codeSent = () => ({ status: 202, body: { challengeToken: 'c.1', expiresAt: new Date(Date.now() + 600_000).toISOString(), resendAfter: new Date(Date.now() + 60_000).toISOString() } })
const device = () => ({ status: 201, body: { id: 'd', storeId: STORE, token: 'tzd.t.d.secret' } })
const stores = (...names: string[]) => () => ({ body: names.map((name, i) => ({ id: `s${i + 1}`, businessId: 'b', name })) })

async function signIn() {
  fireEvent.change(await screen.findByLabelText(/^phone/i), { target: { value: '9876543210' } })
  fireEvent.click(screen.getByRole('button', { name: /send code/i }))
  const code = await screen.findByLabelText(/6-digit code/i)
  await waitFor(() => expect(code).toHaveFocus())
  fireEvent.change(code, { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }))
}

const phoneOnly = {
  'GET /v1/auth/otp/config': () => ({ body: config({ mode: 'phone', channels: ['phone'] }) }),
  'POST /v1/auth/login/start': codeSent,
  'POST /v1/auth/logout': () => ({ status: 204 }),
}

describe('sign-in', () => {
  it('signs in with a code, sets up this phone and says old bills are not downloaded', async () => {
    const api = renderPage({ ...phoneOnly, 'POST /v1/auth/login/verify': () => ({ body: session() }), 'GET /v1/identity/stores': stores('Main'), 'PUT /v1/identity/devices/': device }, 'signin')
    expect(await screen.findByText(/old items and bills are not downloaded/i)).toBeInTheDocument()
    expect(screen.queryByLabelText(/sign in with/i)).not.toBeInTheDocument() // only one channel enabled
    await signIn()
    await screen.findByLabelText(/^owner pin/i)
    expect(loadSyncConfig()?.deviceToken).toBe('tzd.t.d.secret')
    expect(registers(api)).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(loadSession()).toBeNull()
  })

  it('resumes at device setup when a session exists and this phone has no config', async () => {
    saveSession(session())
    const api = renderPage({ 'GET /v1/auth/otp/config': () => ({ body: config({}) }), 'GET /v1/identity/stores': stores('Main'), 'PUT /v1/identity/devices/': device })
    await screen.findByLabelText(/^owner pin/i)
    expect(api.calls.some((c) => c.path.includes('signup/start'))).toBe(false)
    expect(registers(api)).toHaveLength(1)
  })

  it('offers to try again when registering the phone fails', async () => {
    saveSession(session())
    let tries = 0
    renderPage({ 'GET /v1/auth/otp/config': () => ({ body: config({}) }), 'GET /v1/identity/stores': stores('Main'), 'PUT /v1/identity/devices/': () => (++tries === 1 ? { status: 500 } : device()) })
    fireEvent.click(await screen.findByRole('button', { name: /try again/i }))
    await screen.findByLabelText(/^owner pin/i)
  })

  it('asks which store when there are several', async () => {
    saveSession(session())
    const api = renderPage({ 'GET /v1/auth/otp/config': () => ({ body: config({}) }), 'GET /v1/identity/stores': stores('Main', 'Godown'), 'PUT /v1/identity/devices/': device })
    fireEvent.change(await screen.findByLabelText(/store for this phone/i), { target: { value: 's2' } })
    await screen.findByLabelText(/^owner pin/i)
    expect((registers(api)[0] as unknown as { body: unknown }).body).toMatchObject({ storeId: 's2' })
  })

  it('tells a cashier to ask the owner instead of failing', async () => {
    saveSession(session())
    renderPage({ 'GET /v1/auth/otp/config': () => ({ body: config({}) }), 'GET /v1/identity/stores': () => ({ status: 403, body: { code: 'permission_denied' } }) })
    expect(await screen.findByText(/ask the owner or a manager/i)).toBeInTheDocument()
  })

  it.each(['signup', 'signin'] as const)('does not register again when this phone is already set up (%s)', async (mode) => {
    linked()
    saveSession(session())
    const api = renderPage({ 'GET /v1/auth/otp/config': () => ({ body: config({}) }) }, mode)
    await waitFor(() => expect(window.location.hash).toBe('#/'))
    expect(registers(api)).toHaveLength(0)
    expect(loadSyncConfig()?.deviceToken).toBe('tzd.t.d.s')
  })

  it('says it needs the internet, and works once back', async () => {
    let online = false
    const api = mockApi({ 'GET /v1/auth/otp/config': () => ({ body: config({}) }) })
    const flaky = ((url: string, init?: RequestInit) => (online ? api.fetchImpl(url, init) : Promise.reject(new TypeError('offline')))) as typeof fetch
    render(<OnboardingPage mode="signup" fetchImpl={flaky} onDone={onDone} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i)
    online = true
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByLabelText(/your name/i)).toBeInTheDocument()
  })
})

describe('a setup that is interrupted or cannot go on', () => {
  const ok = { 'GET /v1/auth/otp/config': () => ({ body: config({}) }), 'GET /v1/identity/stores': stores('Main'), 'PUT /v1/identity/devices/': device }

  it('keeps no owner session on the phone once it is registered, even if closed at the PIN step', async () => {
    saveSession(session())
    renderPage(ok)
    await screen.findByLabelText(/^owner pin/i)
    expect(loadSession()).toBeNull()
  })

  it('lets someone else sign in when this account cannot set up the phone', async () => {
    saveSession(session())
    const api = renderPage({ ...phoneOnly, 'GET /v1/identity/stores': () => ({ status: 403, body: { code: 'permission_denied' } }) }, 'signin')
    fireEvent.click(await screen.findByRole('button', { name: /use a different account/i }))
    expect(await screen.findByLabelText(/^phone/i)).toBeInTheDocument()
    expect(loadSession()).toBeNull()
    expect(api.calls.some((c) => c.path.startsWith('POST /v1/auth/logout'))).toBe(true)
  })

  it('resumed offline, has one Try again button that finishes the setup', async () => {
    saveSession(session())
    let online = false
    const api = mockApi(ok)
    const flaky = ((url: string, init?: RequestInit) => (online ? api.fetchImpl(url, init) : Promise.reject(new TypeError('offline')))) as typeof fetch
    render(<OnboardingPage mode="signup" fetchImpl={flaky} onDone={onDone} />)
    await screen.findByRole('alert')
    expect(screen.getAllByRole('button', { name: /try again/i })).toHaveLength(1)
    online = true
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    await screen.findByLabelText(/^owner pin/i)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('owner PIN', () => {
  const pinRoutes = (s: Session) => ({ ...phoneOnly, 'POST /v1/auth/login/verify': () => ({ body: s }), 'PUT /v1/identity/users/': () => ({ status: 204 }) })

  it('asks for a fresh code even with a stored session, then sets the PIN without registering a device', async () => {
    linked()
    saveSession(session())
    const api = renderPage(pinRoutes(session()), 'pin')
    await signIn()
    fireEvent.change(await screen.findByLabelText(/^owner pin/i), { target: { value: '482915' } })
    fireEvent.change(screen.getByLabelText(/enter the pin again/i), { target: { value: '482915' } })
    fireEvent.click(screen.getByRole('button', { name: /save pin/i }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(registers(api)).toHaveLength(0)
    expect(loadSession()).toBeNull()
  })

  it("refuses another shop's account", async () => {
    linked()
    const api = renderPage(pinRoutes(session({ tenantId: '00000000-0000-7000-8000-00000000000f' })), 'pin')
    await signIn()
    expect(await screen.findByRole('alert')).toHaveTextContent(/different shop/i)
    expect(screen.queryByLabelText(/^owner pin/i)).not.toBeInTheDocument()
    expect(loadSession()).toBeNull()
    expect(api.calls.some((c) => c.path.startsWith('POST /v1/auth/logout'))).toBe(true)
  })

  it('is for the owner only', async () => {
    linked()
    renderPage(pinRoutes(session({ roles: ['cashier'] })), 'pin')
    await signIn()
    expect(await screen.findByRole('alert')).toHaveTextContent(/only the owner/i)
    expect(loadSession()).toBeNull()
  })

  it('an expired stored session counts as signed out', async () => {
    saveSession(session({ expiresAt: new Date(Date.now() - 1000).toISOString() }))
    expect(loadSession()).toBeNull()
  })
})

describe('leaving the account screens', () => {
  it('reloads after setup, but not after setting a PIN (the bill in progress is in memory)', () => {
    const reload = vi.fn()
    leaveAccount('pin', reload)
    expect(reload).not.toHaveBeenCalled()
    expect(window.location.hash).toBe('#/')
    leaveAccount('signup', reload)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
