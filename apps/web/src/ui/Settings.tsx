import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { savePolicy } from '../billing/policy'
import { LANGUAGES, setLanguage, storedLanguage, type LanguageCode } from '../i18n'
import { SyncStatusBadge } from '../sync/SyncStatusBadge'
import { useSyncSnapshot } from '../sync/syncStore'
import { useApp } from './app'
import { ApprovalModal } from './common'
import { Banner, Button, Header, Screen } from './components'
import { DataSettings } from './DataSettings'
import { PairCounter } from './PairCounter'
import { navigate } from './router'
import { ShopSettings } from './ShopSettings'
import { connectPrinter, DEFAULT_PRINTER, loadPrinterSettings, savePrinterSettings, type PrinterSettings } from './printing'

export default function SettingsScreen() {
  const { t } = useTranslation()
  const app = useApp()
  const { openIssues } = useSyncSnapshot()
  const [lang, setLang] = useState<LanguageCode>(storedLanguage())
  const [rounding, setRounding] = useState(app.profile.rounding)
  const [maxDiscount, setMaxDiscount] = useState(String(app.policy.maxCashierDiscountBp / 100))
  const [printer, setPrinter] = useState<PrinterSettings>(DEFAULT_PRINTER)
  const [kinds, setKinds] = useState<string[]>([])
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const [askOwner, setAskOwner] = useState(false)

  useEffect(() => {
    if (app.db) void loadPrinterSettings(app.db).then(setPrinter)
    void import('../print/transports').then((m) => setKinds(m.availableTransports()))
  }, [app.db])

  const discountBp = () => Math.min(10000, Math.max(0, Math.round(Number(maxDiscount) * 100) || 0))

  // The limit is what stops a cashier discounting freely, so changing it is the owner's call.
  const requestSave = () => (app.db && discountBp() !== app.policy.maxCashierDiscountBp ? setAskOwner(true) : void saveBilling())

  const saveBilling = async () => {
    setAskOwner(false)
    await app.setProfile({ ...app.profile, rounding })
    if (app.db) {
      const next = { ...app.policy, maxCashierDiscountBp: discountBp() }
      await savePolicy(app.db, next)
      app.setPolicy(next)
    }
    setMsg({ kind: 'ok', text: t('settings.saved') })
  }

  const updatePrinter = async (patch: Partial<PrinterSettings>) => {
    const next = { ...printer, ...patch }
    setPrinter(next)
    if (app.db) await savePrinterSettings(app.db, next)
  }

  const connect = async (kind: PrinterSettings['kind']) => {
    if (!kind) return
    try {
      const tr = await connectPrinter(kind)
      await updatePrinter({ kind, name: tr.name })
      setMsg({ kind: 'ok', text: t('settings.printerConnected', { name: tr.name }) })
    } catch {
      setMsg({ kind: 'error', text: t('settings.printerFailed') })
    }
  }

  return (
    <Screen testId="settings-screen">
      <Header title={t('settings.title')} />
      <div className="screen-body">
        {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
        <section className="field">
          <span className="label">{t('settings.language')}</span>
          <div className="chips" role="group">
            {LANGUAGES.map((l) => (
              <button type="button" key={l.code} className="chip" aria-pressed={lang === l.code} onClick={() => { setLang(l.code); void setLanguage(l.code) }} data-testid={`lang-${l.code}`}>{l.label}</button>
            ))}
          </div>
        </section>

        <ShopSettings key={app.profile.businessId ?? 'new'} />

        <section className="field">
          <span className="label">{t('settings.billing')}</span>
          <label className="row"><input type="checkbox" style={{ width: 24, height: 24 }} checked={rounding === 'nearest_rupee'} onChange={(e) => setRounding(e.target.checked ? 'nearest_rupee' : 'none')} />{t('settings.roundOff')}</label>
          <label htmlFor="s-disc">{t('settings.maxDiscount')}</label>
          <input id="s-disc" className="input num" inputMode="decimal" value={maxDiscount} onChange={(e) => setMaxDiscount(e.target.value)} data-testid="set-max-discount" />
          <span className="hint">{t('settings.maxDiscountHint')}</span>
          <Button variant="primary" onClick={requestSave} data-testid="save-settings">{t('common.save')}</Button>
        </section>

        <section className="field">
          <span className="label">{t('settings.printer')}</span>
          <div className="row"><span className="row-main">{printer.kind ? `${printer.name ?? ''} (${printer.kind})` : t('settings.noPrinter')}</span></div>
          <div className="tender-row">
            {kinds.length === 0 && <span className="muted">{t('settings.noPrinterSupport')}</span>}
            {kinds.map((k) => <Button key={k} onClick={() => void connect(k as PrinterSettings['kind'])}>{t(`settings.connect.${k}`)}</Button>)}
          </div>
          <div className="chips" role="group" aria-label={t('settings.paperWidth')}>
            {([58, 80] as const).map((w) => <button type="button" key={w} className="chip" aria-pressed={printer.widthMm === w} onClick={() => void updatePrinter({ widthMm: w })}>{w} mm</button>)}
          </div>
          <div className="chips" role="group" aria-label={t('settings.receiptLanguage')}>
            {(['en', 'hi', 'en+hi'] as const).map((l) => <button type="button" key={l} className="chip" aria-pressed={printer.lang === l} onClick={() => void updatePrinter({ lang: l })}>{t(`settings.receiptLang.${l}`)}</button>)}
          </div>
          <label className="row"><input type="checkbox" style={{ width: 24, height: 24 }} checked={printer.autoPrint} onChange={(e) => void updatePrinter({ autoPrint: e.target.checked })} />{t('settings.autoPrint')}</label>
        </section>

        <PairCounter />

        <DataSettings />

        <section className="field">
          <span className="label">{t('settings.sync')}</span>
          <SyncStatusBadge />
          <button type="button" className="row" onClick={() => navigate('/issues')} data-testid="open-issues">
            <span className="row-main"><span className="row-title">{t('issues.row')}</span></span>
            <span className="muted">{openIssues > 0 ? t('issues.rowCount', { count: openIssues }) : t('issues.rowNone')}</span>
          </button>
        </section>
      </div>
      {askOwner && app.db && (
        <ApprovalModal db={app.db} title={t('settings.discountApprovalTitle')} explain={t('settings.discountApprovalExplain')} askReason={false} onCancel={() => setAskOwner(false)} onApproved={() => void saveBilling()} />
      )}
    </Screen>
  )
}
