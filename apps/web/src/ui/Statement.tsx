import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatRupees } from '../lib/numfmt'
import type { StatementLine } from '../khata/ledger'
import { reverseKhataEntry } from '../khata/reverse'
import { useApp } from './app'
import { ApprovalModal, errorText, Modal, nowMs, type ApprovalResult } from './common'
import { Banner, Button } from './components'

type Kind = 'customer' | 'supplier'

const NAMES: Record<Kind, Record<string, string>> = {
  customer: { invoice: 'khata.line.bill', opening_balance: 'khata.line.old', payment: 'khata.line.paid', credit_note: 'khata.line.return', reversal: 'khata.line.reversal' },
  supplier: { purchase_receipt: 'purchase.line.bought', payment: 'purchase.line.paid', purchase_return: 'purchase.line.sentBack', reversal: 'khata.line.reversal' },
}
const OTHER: Record<Kind, Record<'debit' | 'credit', string>> = {
  customer: { debit: 'khata.line.old', credit: 'khata.line.paid' },
  supplier: { debit: 'purchase.line.paid', credit: 'purchase.line.bought' },
}

/** The khata lines of a customer or supplier, newest first. A payment or earlier balance opens, to be cancelled. */
export function StatementList({ lines, kind, testId, onChanged }: { lines: StatementLine[]; kind: Kind; testId: string; onChanged: () => Promise<void> }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState<StatementLine | null>(null)
  const nameOf = (l: StatementLine) => t(NAMES[kind][l.refType ?? ''] ?? OTHER[kind][l.direction], { label: l.invoiceLabel ?? '' })
  const body = (l: StatementLine) => (
    <>
      <span className="row-main">
        <span className="row-title">{nameOf(l)}</span>
        <span className="muted">{new Date(l.occurredAt).toLocaleDateString()}{l.note ? ` · ${l.note}` : ''}</span>
        {l.cancelled && <span className="badge badge-warn">{t('khata.cancelled')}</span>}
      </span>
      <span className="num">
        <strong style={l.cancelled ? { textDecoration: 'line-through' } : undefined}>{kind === 'customer' ? (l.direction === 'debit' ? '+' : '−') : ''}{formatRupees(l.amountPaise, { paise: 'auto' })}</strong>
        {kind === 'customer' && <div className="muted">{t('khata.balanceAfter', { amount: formatRupees(l.balanceAfterPaise, { paise: 'auto' }) })}</div>}
      </span>
    </>
  )
  return (
    <>
      <ul className="list" data-testid={testId}>
        {[...lines].reverse().map((l) => (
          <li key={l.id} data-testid="statement-line">
            {l.reversible ? <button type="button" className="row" style={{ width: '100%', textAlign: 'left' }} onClick={() => setOpen(l)}>{body(l)}</button> : <div className="row">{body(l)}</div>}
          </li>
        ))}
      </ul>
      {open && <CancelEntry line={open} name={nameOf(open)} onClose={() => setOpen(null)} onDone={async () => { setOpen(null); await onChanged() }} />}
    </>
  )
}

function CancelEntry({ line, name, onClose, onDone }: { line: StatementLine; name: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useTranslation()
  const app = useApp()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // one per dialog: however many times it is tapped, it cancels once
  const [requestId] = useState(() => crypto.randomUUID())
  const cancel = async ({ approverUserId, reason }: ApprovalResult) => {
    setAsking(false)
    if (!app.rt) return
    setBusy(true)
    try {
      const { tenantId, storeId, deviceId, actorUserId } = app.rt.config
      await reverseKhataEntry(app.rt.writer, { requestId, entryId: line.id, approval: { approverUserId, reason }, identity: { tenantId, storeId, deviceId }, actorUserId: actorUserId ?? null, now: nowMs() })
      void app.rt.refresh()
      await onDone()
    } catch (e) {
      setError(errorText(t, e))
      setBusy(false)
    }
  }
  if (asking && app.db) return <ApprovalModal db={app.db} title={t('khata.mistake')} explain={t('khata.mistakeExplain')} onCancel={() => setAsking(false)} onApproved={(a) => void cancel(a)} />
  return (
    <Modal title={name} onClose={onClose} testId="entry-dialog">
      <div className="total-line"><span>{new Date(line.occurredAt).toLocaleDateString()}</span><strong className="num">{formatRupees(line.amountPaise, { paise: 'auto' })}</strong></div>
      {line.note && <p className="muted">{line.note}</p>}
      <p className="muted">{t('khata.mistakeHint')}</p>
      {error && <Banner kind="error">{error}</Banner>}
      <Button variant="secondary" disabled={busy} onClick={() => setAsking(true)} data-testid="entry-mistake">{t('khata.mistake')}</Button>
    </Modal>
  )
}
