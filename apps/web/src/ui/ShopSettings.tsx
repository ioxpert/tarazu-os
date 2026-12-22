import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiProblem } from '../auth/api'
import { APPROVERS_CHANGED } from '../billing/approvals'
import { GSTIN_PATTERN, VPA_PATTERN } from '../billing/settings'
import { loadShop, saveShop, type Business } from '../billing/shopApi'
import type { GstMode } from '../billing/types'
import { stateOfGstin } from '../gst/states'
import { useApp } from './app'
import { Banner, Button } from './components'

type Owner = { id: string; display_name: string }

const MODES: GstMode[] = ['non_gst', 'regular', 'composition']
/** Server refusals that deserve their own words. */
const ERRORS: Record<string, string> = {
  invalid_pin: 'shop.wrongPin',
  pin_locked: 'shop.locked',
  pin_not_set: 'shop.noPin',
  gstin_required: 'shop.badGstin',
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return online
}

/** Settings > Shop: what is printed on bills and decides tax. Saved on the server, with the owner PIN. */
export function ShopSettings() {
  const { t } = useTranslation()
  const app = useApp()
  const online = useOnline()
  const p = app.profile
  const [name, setName] = useState(p.businessName)
  const [gstMode, setGstMode] = useState<GstMode>(p.gstMode)
  const [gstin, setGstin] = useState(p.gstin ?? '')
  const [stateCode, setStateCode] = useState(p.stateCode ?? '')
  const [vpa, setVpa] = useState(p.upiVpa ?? '')
  const [address, setAddress] = useState(p.address ?? '')
  const [phone, setPhone] = useState(p.phone ?? '')
  const [owners, setOwners] = useState<Owner[] | null>(null)
  const [ownerId, setOwnerId] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; key: string } | null>(null)

  useEffect(() => {
    const db = app.db
    if (!db) return
    const read = () =>
      void db.getAll<Owner>('SELECT id, display_name FROM approver ORDER BY display_name').then((rows) => {
        setOwners(rows)
        setOwnerId((cur) => (rows.some((r) => r.id === cur) ? cur : (rows[0]?.id ?? '')))
      })
    read()
    window.addEventListener(APPROVERS_CHANGED, read)
    return () => window.removeEventListener(APPROVERS_CHANGED, read)
  }, [app.db])

  // Saving replaces every field, so start from what the server has now: another phone may have changed it.
  const [server, setServer] = useState<Business | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const touched = useRef(new Set<string>())
  const apiBase = app.config?.apiBase
  const deviceToken = app.config?.deviceToken
  useEffect(() => {
    if (!online || !apiBase || !deviceToken) return
    let live = true
    loadShop({ apiBase, deviceToken })
      .then((shop) => {
        if (!live) return
        const fill = (field: string, set: (v: string) => void, value: string | null | undefined) => {
          if (!touched.current.has(field)) set(value ?? '')
        }
        fill('name', setName, shop.name)
        fill('gstMode', (v) => setGstMode(v as GstMode), shop.gstMode)
        fill('gstin', setGstin, shop.gstin)
        fill('stateCode', setStateCode, shop.stateCode)
        fill('vpa', setVpa, shop.upiVpa)
        fill('address', setAddress, shop.address)
        fill('phone', setPhone, shop.phone)
        setServer(shop)
        setLoadFailed(false)
      })
      .catch(() => live && setLoadFailed(true))
    return () => {
      live = false
    }
  }, [online, apiBase, deviceToken, attempt])

  const edit = (field: string, set: (v: string) => void) => (value: string) => {
    touched.current.add(field)
    set(value)
  }

  const changeGstin = (value: string) => {
    touched.current.add('gstin')
    const next = value.toUpperCase().trim()
    setGstin(next)
    const state = stateOfGstin(next)
    if (state) edit('stateCode', setStateCode)(state)
  }

  const save = async () => {
    setMsg(null)
    const needsGstin = gstMode !== 'non_gst'
    if (!name.trim()) return setMsg({ kind: 'error', key: 'shop.needName' })
    if (needsGstin && !GSTIN_PATTERN.test(gstin)) return setMsg({ kind: 'error', key: 'shop.badGstin' })
    if (stateCode && !/^\d{2}$/.test(stateCode)) return setMsg({ kind: 'error', key: 'shop.badState' })
    if (vpa && !VPA_PATTERN.test(vpa)) return setMsg({ kind: 'error', key: 'settings.badVpa' })
    if (!app.config || !server) return
    setBusy(true)
    try {
      const saved = await saveShop(app.config, { userId: ownerId, pin }, server.id, {
        name: name.trim(),
        gstMode,
        gstin: needsGstin ? gstin : null,
        stateCode: stateCode || null,
        upiVpa: vpa || null,
        address: address.trim() || null,
        phone: phone.trim() || null,
      })
      await app.setProfile({
        ...p,
        businessId: saved.id,
        businessName: saved.name,
        gstMode: saved.gstMode,
        gstin: saved.gstin ?? null,
        stateCode: saved.stateCode ?? null,
        upiVpa: saved.upiVpa ?? null,
        address: saved.address ?? null,
        phone: saved.phone ?? null,
      })
      setMsg({ kind: 'ok', key: 'shop.saved' })
    } catch (e) {
      setMsg({ kind: 'error', key: e instanceof ApiProblem ? (ERRORS[e.code] ?? 'shop.failed') : 'shop.offline' })
    } finally {
      setPin('')
      setBusy(false)
    }
  }

  const noPinYet = owners !== null && owners.length === 0

  return (
    <section className="field" data-testid="shop-settings">
      <span className="label">{t('settings.business')}</span>
      <label htmlFor="shop-name">{t('shop.name')}</label>
      <input id="shop-name" className="input" value={name} onChange={(e) => edit('name', setName)(e.target.value)} data-testid="shop-name" />
      <div className="chips" role="group" aria-label={t('shop.gstMode')}>
        {MODES.map((m) => (
          <button type="button" key={m} className="chip" aria-pressed={gstMode === m} onClick={() => edit('gstMode', (v) => setGstMode(v as GstMode))(m)} data-testid={`shop-gst-${m}`}>{t(`settings.gst.${m}`)}</button>
        ))}
      </div>
      {gstMode !== 'non_gst' && (
        <>
          <label htmlFor="shop-gstin">{t('shop.gstin')}</label>
          <input id="shop-gstin" className="input" autoCapitalize="characters" maxLength={15} value={gstin} onChange={(e) => changeGstin(e.target.value)} data-testid="shop-gstin" />
          <label htmlFor="shop-state">{t('shop.stateCode')}</label>
          <input id="shop-state" className="input num" inputMode="numeric" maxLength={2} value={stateCode} onChange={(e) => edit('stateCode', setStateCode)(e.target.value.replace(/\D/g, ''))} />
        </>
      )}
      <label htmlFor="s-vpa">{t('settings.upiId')}</label>
      <input id="s-vpa" className="input" value={vpa} onChange={(e) => edit('vpa', setVpa)(e.target.value.trim())} placeholder="shopname@bank" data-testid="set-vpa" />
      <label htmlFor="s-addr">{t('settings.address')}</label>
      <input id="s-addr" className="input" maxLength={300} value={address} onChange={(e) => edit('address', setAddress)(e.target.value)} data-testid="shop-address" />
      <label htmlFor="s-phone">{t('settings.phone')}</label>
      <input id="s-phone" className="input" inputMode="tel" maxLength={20} value={phone} onChange={(e) => edit('phone', setPhone)(e.target.value)} data-testid="shop-phone" />

      {noPinYet ? (
        <a className="btn btn-secondary" href="#/account/pin">{t('shop.setPin')}</a>
      ) : (
        owners !== null && (
          <>
            {owners.length > 1 && (
              <select className="input" aria-label={t('shop.owner')} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                {owners.map((o) => <option key={o.id} value={o.id}>{o.display_name}</option>)}
              </select>
            )}
            <label htmlFor="shop-pin">{t('shop.ownerPin')}</label>
            <input id="shop-pin" className="input num" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} data-testid="shop-pin" />
          </>
        )
      )}
      {!online && <span className="hint">{t('shop.offline')}</span>}
      {online && loadFailed && !server && (
        <>
          <Banner kind="warning">{t('shop.loadFailed')}</Banner>
          <Button onClick={() => { setLoadFailed(false); setAttempt((n) => n + 1) }}>{t('account.tryAgain')}</Button>
        </>
      )}
      {msg && <Banner kind={msg.kind}>{t(msg.key)}</Banner>}
      <Button variant="primary" onClick={() => void save()} disabled={busy || !online || !pin || !server || !app.config} data-testid="shop-save">{t('shop.save')}</Button>
    </section>
  )
}
