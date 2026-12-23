import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { parseQtyMilli } from '../catalogue/uom'
import { formatQty, formatRupees } from '../lib/numfmt'
import { commitPurchaseReturn, loadPurchase, returnValue, type PurchaseBill, type PurchaseReturnResult, type SettleBy } from '../purchase/returns'
import { useApp } from './app'
import { ApprovalModal, errorText, nowMs, type ApprovalResult } from './common'
import { Banner, Button, Header, Screen } from './components'
import { goBack, navigate, useRoute } from './router'

/** One bill of stock that came in, what already went back of it, and "Return items". */
export function PurchaseBillScreen({ id }: { id: string }) {
  const { t } = useTranslation()
  const app = useApp()
  const [bill, setBill] = useState<PurchaseBill | null | undefined>(undefined)
  // its own page, so the phone's Back button leaves the form and not the bill
  const returning = useRoute().segments[3] === 'return'
  const [done, setDone] = useState<PurchaseReturnResult | null>(null)
  const load = useCallback(async () => {
    if (app.db) setBill(await loadPurchase(app.db, id))
  }, [app.db, id])
  useEffect(() => {
    void load()
  }, [load])

  if (!bill) return <Screen><Header title={t('purchase.history')} />{bill === null && <div className="screen-body"><p className="muted">{t('billing.error.invoice_not_found')}</p></div>}</Screen>
  if (returning) return <ReturnItems bill={bill} onDone={async (r) => { setDone(r); await load(); goBack() }} />
  const after = done?.balanceAfterPaise ?? 0
  return (
    <Screen testId="purchase-bill">
      <Header title={bill.supplierName ?? t('purchase.noSupplier')} />
      <div className="screen-body">
        {done && (
          <Banner kind="ok">
            <strong data-testid="sent-back">{t('purchase.returnSaved', { label: done.label, amount: formatRupees(done.totalPaise, { paise: 'auto' }) })}</strong>
            {after !== 0 && <div data-testid="sent-back-balance">{t(after < 0 ? 'purchase.youOwe' : 'purchase.paidAhead', { amount: formatRupees(Math.abs(after), { paise: 'auto' }) })}</div>}
          </Banner>
        )}
        <p className="muted">{bill.receiptDate} · {bill.label}{bill.supplierRef ? ` · ${bill.supplierRef}` : ''}</p>
        <ul className="list">
          {bill.lines.map((l, i) => (
            <li key={i} className="row" data-testid="purchase-line">
              <span className="row-main">
                <span className="row-title">{l.name}</span>
                <span className="muted">{formatQty(l.qtyMilli, l.unit)} × {formatRupees(l.unitCostPaise, { paise: 'auto' })}{l.returnedMilli > 0 ? ` · ${t('returns.alreadyReturned', { qty: formatQty(l.returnedMilli, l.unit) })}` : ''}</span>
              </span>
              <strong className="num">{formatRupees(l.lineTotalPaise, { paise: 'auto' })}</strong>
            </li>
          ))}
        </ul>
        <div className="total-line"><span>{t('purchase.billTotal')}</span><strong className="num">{formatRupees(bill.totalPaise, { paise: 'auto' })}</strong></div>
        {bill.returns.map((r) => (
          <div key={r.id} className="row" data-testid="purchase-return">
            <span className="row-main"><span className="row-title">{t('purchase.line.sentBack')} {r.label}</span><span className="muted">{r.returnDate} · {r.reason}</span></span>
            <strong className="num">−{formatRupees(r.totalPaise, { paise: 'auto' })}</strong>
          </div>
        ))}
      </div>
      {bill.lines.some((l) => l.leftMilli > 0) && (
        <footer className="screen-footer">
          <Button className="btn-block" onClick={() => { setDone(null); navigate(`/stock/purchase/${id}/return`) }} data-testid="return-items">{t('purchase.returnItems')}</Button>
        </footer>
      )}
    </Screen>
  )
}

function ReturnItems({ bill, onDone }: { bill: PurchaseBill; onDone: (r: PurchaseReturnResult) => Promise<void> }) {
  const { t } = useTranslation()
  const app = useApp()
  const [qty, setQty] = useState<Record<number, string>>({})
  const [reason, setReason] = useState('')
  const [settle, setSettle] = useState<SettleBy>(bill.supplierId ? 'khata' : 'cash')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // one per form: however many times it is tapped, it is one return
  const [requestId] = useState(() => crypto.randomUUID())

  const typed = bill.lines.map((_, index) => ({ index, text: (qty[index] ?? '').trim() })).filter((x) => x.text !== '')
  const lines = typed.map((x) => ({ index: x.index, qtyMilli: parseQtyMilli(x.text) ?? -1 }))
  const wrong = lines.some((l) => l.qtyMilli < 0)
  const tooMuch = lines.some((l) => l.qtyMilli > bill.lines[l.index].leftMilli)
  const picked = lines.filter((l) => l.qtyMilli > 0)
  const total = wrong || tooMuch ? null : picked.reduce((a, l) => a + returnValue(bill.lines[l.index], l.qtyMilli), 0)

  const save = async ({ approverUserId, reason: why }: ApprovalResult) => {
    setAsking(false)
    if (!app.rt) return
    setBusy(true)
    setError(null)
    try {
      const { tenantId, storeId, deviceId, deviceCode, actorUserId } = app.rt.config
      const res = await commitPurchaseReturn(app.rt.writer, {
        requestId, receiptId: bill.id, lines: picked, settle, approval: { approverUserId, reason: why },
        identity: { tenantId, storeId, deviceId, deviceCode }, actorUserId: actorUserId ?? null, now: nowMs(),
      })
      void app.rt.refresh()
      void app.reloadItems(picked.map((l) => bill.lines[l.index].productId))
      await onDone(res)
    } catch (e) {
      setError(errorText(t, e))
      setBusy(false)
    }
  }

  return (
    <Screen testId="purchase-return-form">
      <Header title={t('returns.titleFor', { label: bill.label })} />
      <div className="screen-body">
        <ul className="list">
          {bill.lines.map((l, i) => (
            <li key={i} className="row" data-testid="pr-line">
              <span className="row-main">
                <span className="row-title">{l.name}</span>
                <span className="muted">{t('purchase.canReturn', { qty: formatQty(l.leftMilli, l.unit) })}</span>
              </span>
              {l.leftMilli > 0 ? (
                <>
                  <input className="input num" style={{ maxWidth: 90 }} inputMode="decimal" aria-label={t('returns.qtyFor', { name: l.name })} value={qty[i] ?? ''} onChange={(e) => setQty({ ...qty, [i]: e.target.value })} data-testid="pr-qty" />
                  <Button onClick={() => setQty({ ...qty, [i]: String(l.leftMilli / 1000) })} data-testid="pr-all">{t('returns.all')}</Button>
                </>
              ) : <span className="badge">{t('returns.fullyReturned')}</span>}
            </li>
          ))}
        </ul>
        {tooMuch && <Banner kind="warning"><span data-testid="pr-too-much">{t('billing.error.return_exceeds_received')}</span></Banner>}
        {wrong && <Banner kind="warning">{t('billing.error.invalid_quantity')}</Banner>}
        <div className="field">
          <label htmlFor="pr-reason">{t('returns.reason')}</label>
          <input id="pr-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="pr-reason" />
          <div className="chips" role="group" aria-label={t('returns.reason')}>
            {(['returns.reasons.damaged', 'purchase.expired', 'returns.reasons.wrongItem'] as const).map((k) => <button type="button" className="chip" key={k} onClick={() => setReason(t(k))}>{t(k)}</button>)}
          </div>
        </div>
        <div className="chips" role="group" aria-label={t('purchase.settle.how')}>
          {(bill.supplierId ? (['khata', 'cash', 'upi'] as const) : (['cash', 'upi'] as const)).map((m) => (
            <button type="button" key={m} className="chip" aria-pressed={settle === m} onClick={() => setSettle(m)} data-testid={`pr-settle-${m}`}>{t(`purchase.settle.${m}`)}</button>
          ))}
        </div>
        <div className="total-line"><span>{t('purchase.worth')}</span><strong className="num" data-testid="pr-total">{total === null ? '' : formatRupees(total, { paise: 'auto' })}</strong></div>
        {error && <Banner kind="error">{error}</Banner>}
      </div>
      <footer className="screen-footer">
        <Button variant="primary" className="btn-block" disabled={busy || total === null || picked.length === 0 || !reason.trim()} onClick={() => setAsking(true)} data-testid="pr-save">{t('purchase.returnItems')}</Button>
      </footer>
      {asking && app.db && <ApprovalModal db={app.db} title={t('purchase.returnItems')} defaultReason={reason} onCancel={() => setAsking(false)} onApproved={(a) => void save(a)} />}
    </Screen>
  )
}
