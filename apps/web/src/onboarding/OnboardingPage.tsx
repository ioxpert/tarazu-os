import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiProblem, authApi, messageKeyFor, type Channel, type OtpConfig, type Session } from '../auth/api'
import { clearSession, loadSession, saveSession } from '../auth/session'
import { loadSyncConfig, saveSyncConfig } from '../sync/config'
import { uuidv7 } from '../sync/uuid7'
import { Banner, Button, Screen } from '../ui/components'
import { PinStep } from './PinStep'

export type AccountMode = 'signup' | 'signin' | 'pin'
type Step = 'details' | 'codes' | 'contact' | 'code' | 'device' | 'pin'

function useCountdown(until: number | null) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (until === null) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [until])
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 1000))
}

function ResendButton({ resendAfter, onResend }: { resendAfter: number | null; onResend: () => void }) {
  const { t } = useTranslation()
  const left = useCountdown(resendAfter)
  return (
    <Button onClick={onResend} disabled={left > 0}>
      {left > 0 ? t('account.sendAgainIn', { seconds: left }) : t('account.sendNew')}
    </Button>
  )
}

export interface OnboardingPageProps {
  mode: AccountMode
  apiBase?: string
  fetchImpl?: typeof fetch
  /** Leave the account screens (default: leaveAccount). */
  onDone?: () => void
}

/**
 * Back to the app. After setup it reloads, so the app starts with the config just saved. After a PIN change it must
 * not: the bill in progress lives in memory, and a PIN is often set in the middle of a sale.
 */
export function leaveAccount(mode: AccountMode, reload: () => void = () => window.location.reload()) {
  window.location.hash = '#/'
  if (mode !== 'pin') reload()
}

export default function OnboardingPage({ mode, apiBase = '/api', fetchImpl, onDone = () => leaveAccount(mode) }: OnboardingPageProps) {
  const { t } = useTranslation()
  const api = useMemo(() => authApi(apiBase, fetchImpl), [apiBase, fetchImpl])
  // read once: saving the config on this screen must not count as "was already set up"
  const [linked] = useState(() => loadSyncConfig())
  const alreadySetUp = mode !== 'pin' && linked !== null
  // Changing the PIN always takes a fresh code: a session left on a counter phone must not be enough.
  const [session, setSession] = useState<Session | null>(() => {
    if (mode !== 'pin' && linked === null) return loadSession()
    clearSession()
    return null
  })
  const [step, setStep] = useState<Step>(() => (session ? 'device' : mode === 'signup' ? 'details' : 'contact'))
  const [config, setConfig] = useState<OtpConfig | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [ownerName, setOwnerName] = useState('')
  const [businessName, setBusinessName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')

  const [signupToken, setSignupToken] = useState('')
  const [pending, setPending] = useState<Channel[]>([])
  const [codes, setCodes] = useState<Record<string, string>>({})
  const [resendAt, setResendAt] = useState<Record<string, number>>({})
  const [sentTo, setSentTo] = useState<Record<string, string>>({})

  const [loginChannel, setLoginChannel] = useState<Channel>('email')
  const [loginContact, setLoginContact] = useState('')
  const [loginToken, setLoginToken] = useState('')
  const [loginCode, setLoginCode] = useState('')
  const [loginResendAt, setLoginResendAt] = useState<number | null>(null)

  const [stores, setStores] = useState<{ id: string; name: string }[]>([])
  const codeRef = useRef<HTMLInputElement>(null)
  const registering = useRef(false)

  useEffect(() => {
    if (alreadySetUp) window.location.hash = '#/'
  }, [alreadySetUp])

  useEffect(() => {
    let live = true
    api
      .config()
      .then((c) => {
        if (!live) return
        setConfig(c)
        setLoginChannel(c.channels.includes('email') ? 'email' : 'phone')
        if (!c.enabled) setError('account.error.not_configured')
      })
      .catch((e) => live && setError((current) => current ?? messageKeyFor(e)))
    return () => {
      live = false
    }
  }, [api, attempt])

  useEffect(() => {
    if (step === 'codes' || step === 'code') codeRef.current?.focus()
  }, [step])

  const showEmail = !!config && config.channels.includes('email')
  const showPhone = !!config && config.channels.includes('phone')
  const required = new Set(config?.signupRequires ?? [])

  const run = useCallback(
    async (work: () => Promise<void>) => {
      setBusy(true)
      setError(null)
      setInfo(null)
      try {
        await work()
      } catch (e) {
        const key = messageKeyFor(e)
        setError(key)
        if (key === 'account.error.signup_expired') setStep('details')
        if (key === 'account.error.session_expired') {
          clearSession()
          setSession(null)
          setStep('contact')
        }
      } finally {
        setBusy(false)
      }
    },
    [],
  )

  /** End the owner's session: after setup only this phone's device token stays. */
  const endSession = useCallback(
    async (s: Session) => {
      clearSession()
      try {
        await api.logout(s.token)
      } catch {
        // offline: the session expires by itself
      }
    },
    [api],
  )

  const register = useCallback(
    (s: Session, storeId: string | null) => {
      if (registering.current) return
      registering.current = true
      void run(async () => {
        let store = storeId
        if (!store) {
          const list = await api.listStores(s.token)
          setStores(list)
          if (list.length !== 1) return
          store = list[0].id
        }
        const deviceId = uuidv7()
        const reg = await api.registerDevice(s.token, deviceId, store, 'This device')
        if (!reg.token) throw new ApiProblem(0, 'no_token', 'no device token')
        saveSyncConfig({ apiBase, deviceToken: reg.token, deviceId, storeId: store, tenantId: s.tenantId, actorUserId: s.userId, deviceCode: reg.code })
        // from here only this phone's device token is kept; the owner's session stays in memory for the PIN step
        clearSession()
        setError(null)
        setStep('pin')
      }).finally(() => {
        registering.current = false
      })
    },
    [api, apiBase, run],
  )

  // a sign-up or sign-in that was interrupted resumes here
  const resumed = useRef(false)
  useEffect(() => {
    if (resumed.current || step !== 'device' || !session) return
    resumed.current = true
    register(session, null)
  }, [step, session, register])

  const signedIn = async (s: Session, storeId: string | null) => {
    if (mode === 'pin') {
      const refusal = linked && s.tenantId !== linked.tenantId ? 'account.wrongShop' : !s.roles.includes('owner') ? 'account.ownerOnly' : null
      if (refusal) {
        await endSession(s)
        setError(refusal)
        setStep('contact')
        return
      }
      setSession(s)
      setStep('pin')
      return
    }
    saveSession(s)
    setSession(s)
    setStep('device')
    resumed.current = true
    register(s, storeId)
  }

  const startSignup = (ev: React.FormEvent) => {
    ev.preventDefault()
    if (config?.mode === 'either' && !email.trim() && !phone.trim()) {
      setError('account.error.contact_needed')
      return
    }
    void run(async () => {
      const started = await api.startSignup({
        ownerName,
        businessName,
        email: showEmail && email.trim() ? email.trim() : null,
        phone: showPhone && phone.trim() ? phone.trim() : null,
      })
      setSignupToken(started.signupToken)
      setPending(started.challenges.map((c) => c.channel))
      setResendAt(Object.fromEntries(started.challenges.map((c) => [c.channel, Date.parse(c.resendAfter)])))
      setSentTo(Object.fromEntries(started.challenges.map((c) => [c.channel, c.sentTo])))
      setCodes({})
      setStep('codes')
    })
  }

  const verify = (channel: Channel) => {
    void run(async () => {
      const out = await api.verifySignup(signupToken, channel, codes[channel] ?? '')
      if (out.status === 'completed' && out.session) {
        await signedIn(out.session, out.storeId ?? null)
      } else {
        setPending(out.remainingChannels as Channel[])
        setInfo(`account.confirmed.${channel}`)
      }
    })
  }

  const resend = (channel: Channel) => {
    void run(async () => {
      await api.resendSignup(signupToken, channel)
      setResendAt((r) => ({ ...r, [channel]: Date.now() + (config?.resendSeconds ?? 60) * 1000 }))
      setInfo('account.codeSentAgain')
    })
  }

  const sendLoginCode = async () => {
    const started = await api.startLogin(loginChannel, loginContact)
    setLoginToken(started.challengeToken)
    setLoginResendAt(Date.parse(started.resendAfter))
  }

  const startLogin = (ev: React.FormEvent) => {
    ev.preventDefault()
    void run(async () => {
      await sendLoginCode()
      setLoginCode('')
      setStep('code')
    })
  }

  const finishLogin = (ev: React.FormEvent) => {
    ev.preventDefault()
    void run(async () => signedIn(await api.verifyLogin(loginToken, loginCode), null))
  }

  /** The signed-in account cannot set up this phone (or is the wrong one): sign it out and start over. */
  const switchAccount = async () => {
    if (session) await endSession(session)
    setSession(null)
    setStores([])
    setError(null)
    setStep('contact')
  }

  const finishPin = async () => {
    if (session) await endSession(session)
    onDone()
  }

  const savePin = (pin: string) =>
    run(async () => {
      if (!session) return
      await api.setPin(session.token, session.userId, pin, 'Owner PIN set by the owner')
      await finishPin()
    })

  if (alreadySetUp) return null

  const title = mode === 'pin' ? 'account.pinTitle' : mode === 'signin' ? 'account.signInTitle' : 'account.newShopTitle'
  const digits = (value: string) => value.replace(/\D/g, '').slice(0, 6)

  return (
    <Screen testId="account-screen">
      <div className="screen-body">
        <h1>{t(title)}</h1>
        {mode === 'signin' && <Banner kind="info">{t('account.oldDataNotice')}</Banner>}

        {!config && error && step !== 'device' && <Button variant="primary" onClick={() => { setError(null); setAttempt((n) => n + 1) }}>{t('account.tryAgain')}</Button>}

        {step === 'details' && config && (
          <form className="field" onSubmit={startSignup}>
            <label htmlFor="ac-owner">{t('account.yourName')}</label>
            <input id="ac-owner" className="input" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} required autoComplete="name" />
            <label htmlFor="ac-shop">{t('account.shopName')}</label>
            <input id="ac-shop" className="input" value={businessName} onChange={(e) => setBusinessName(e.target.value)} required autoComplete="organization" />
            {showEmail && (
              <>
                <label htmlFor="ac-email">{t(!required.has('email') && config.mode === 'either' ? 'account.emailOptional' : 'account.email')}</label>
                <input id="ac-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required={required.has('email')} autoComplete="email" />
              </>
            )}
            {showPhone && (
              <>
                <label htmlFor="ac-phone">{t(!required.has('phone') && config.mode === 'either' ? 'account.phoneOptional' : 'account.phone')}</label>
                <input id="ac-phone" className="input" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required={required.has('phone')} autoComplete="tel" />
              </>
            )}
            <Button variant="primary" type="submit" disabled={busy}>{t('account.sendCode', { count: showEmail && showPhone && config.mode !== 'either' ? 2 : 1 })}</Button>
          </form>
        )}

        {step === 'codes' && (
          <section className="field">
            <p>{t('account.enterCodes', { count: pending.length })}</p>
            {pending.map((ch, i) => (
              <form key={ch} className="field" onSubmit={(e) => { e.preventDefault(); verify(ch) }}>
                <label htmlFor={`ac-code-${ch}`}>{t('account.codeSentTo', { contact: sentTo[ch] })}</label>
                <input
                  id={`ac-code-${ch}`}
                  className="input num"
                  ref={i === 0 ? codeRef : undefined}
                  value={codes[ch] ?? ''}
                  onChange={(e) => setCodes((c) => ({ ...c, [ch]: digits(e.target.value) }))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                />
                <Button variant="primary" type="submit" disabled={busy || (codes[ch] ?? '').length !== 6}>{t(`account.confirm.${ch}`)}</Button>
                <ResendButton resendAfter={resendAt[ch] ?? null} onResend={() => resend(ch)} />
              </form>
            ))}
          </section>
        )}

        {step === 'contact' && config && (
          <form className="field" onSubmit={startLogin}>
            {config.channels.length > 1 && (
              <>
                <label htmlFor="ac-channel">{t('account.signInWith')}</label>
                <select id="ac-channel" className="input" value={loginChannel} onChange={(e) => setLoginChannel(e.target.value as Channel)}>
                  {config.channels.map((c) => <option key={c} value={c}>{t(`account.${c}`)}</option>)}
                </select>
              </>
            )}
            <label htmlFor="ac-contact">{t(`account.${loginChannel}`)}</label>
            <input
              id="ac-contact"
              className="input"
              type={loginChannel === 'email' ? 'email' : 'tel'}
              value={loginContact}
              onChange={(e) => setLoginContact(e.target.value)}
              required
              autoComplete={loginChannel === 'email' ? 'email' : 'tel'}
            />
            <Button variant="primary" type="submit" disabled={busy}>{t('account.sendCode', { count: 1 })}</Button>
          </form>
        )}

        {step === 'code' && (
          <form className="field" onSubmit={finishLogin}>
            <label htmlFor="ac-login-code">{t('account.code')}</label>
            <input id="ac-login-code" className="input num" ref={codeRef} value={loginCode} onChange={(e) => setLoginCode(digits(e.target.value))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} required />
            <Button variant="primary" type="submit" disabled={busy || loginCode.length !== 6}>{t('account.signIn')}</Button>
            <ResendButton resendAfter={loginResendAt} onResend={() => void run(async () => { await sendLoginCode(); setInfo('account.codeSentAgain') })} />
          </form>
        )}

        {step === 'device' && session && (
          <section className="field">
            <p role="status">{t('account.settingUp')}</p>
            {stores.length > 1 && (
              <>
                <label htmlFor="ac-store">{t('account.store')}</label>
                <select id="ac-store" className="input" defaultValue="" onChange={(e) => register(session, e.target.value)}>
                  <option value="" disabled>{t('account.chooseStore')}</option>
                  {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </>
            )}
            {error && !busy && <Button variant="primary" onClick={() => { setError(null); if (!config) setAttempt((n) => n + 1); register(session, null) }}>{t('account.tryAgain')}</Button>}
            {!busy && <Button variant="ghost" onClick={() => void switchAccount()}>{t('account.otherAccount')}</Button>}
          </section>
        )}

        {step === 'pin' && <PinStep onSave={savePin} onSkip={() => void finishPin()} />}

        {info && <Banner kind="ok">{t(info)}</Banner>}
        {error && <Banner kind="error">{t(error)}</Banner>}

        {mode === 'signup' && step === 'details' && <a className="btn btn-ghost" href="#/account/signin">{t('account.haveShop')}</a>}
        {mode === 'signin' && step === 'contact' && <a className="btn btn-ghost" href="#/account/new">{t('account.noShop')}</a>}
      </div>
    </Screen>
  )
}
