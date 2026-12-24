import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatRupees } from '../lib/numfmt'
import { useApp } from './app'
import { Button } from './components'
import { Modal } from './common'
import { createParty, mobileIn, searchParties, type PartyRow } from './parties'

/**
 * Pick a saved customer, or create one from just a name. A number typed here is a phone, never a name: it asks whose it
 * is. Walk-in (nobody) is the default and one tap.
 */
export function CustomerPicker({ onPicked, onClose }: { onPicked: (c: { id: string; name: string } | null) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const app = useApp()
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<PartyRow[]>([])
  /** The new number whose owner is being asked for. */
  const [phone, setPhone] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (app.db) void searchParties(app.db, q).then(setRows)
  }, [app.db, q])

  const text = q.trim()
  const mobile = mobileIn(text)
  const numberLike = /^[\d\s+()-]+$/.test(text)

  const create = async (newName: string, newPhone: string | null) => {
    if (!app.rt || !newName.trim() || busy) return
    setBusy(true)
    try {
      const p = await createParty(app.rt.writer, { tenantId: app.rt.config.tenantId, actorUserId: app.rt.config.actorUserId }, newName, newPhone)
      onPicked({ id: p.id, name: p.name })
    } finally {
      setBusy(false)
    }
  }

  if (phone) {
    return (
      <Modal title={t('customer.title')} onClose={onClose} testId="customer-modal">
        <form className="field" onSubmit={(e) => { e.preventDefault(); void create(name, phone) }}>
          <label htmlFor="cp-name">{t('customer.nameFor', { phone })}</label>
          <input id="cp-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="off" data-testid="customer-name" />
          <Button type="submit" variant="primary" disabled={busy || !name.trim()} data-testid="customer-save">{t('common.save')}</Button>
        </form>
      </Modal>
    )
  }

  return (
    <Modal title={t('customer.title')} onClose={onClose} testId="customer-modal">
      <Button variant="primary" onClick={() => onPicked(null)} data-testid="walk-in">{t('bill.walkIn')}</Button>
      <input
        className="input"
        placeholder={t('customer.search')}
        aria-label={t('customer.search')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        // no on-screen keyboard over the list on a phone
        autoFocus={window.matchMedia?.('(pointer: fine)').matches}
        data-testid="customer-search"
      />
      <ul className="list">
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" className="row" style={{ width: '100%' }} onClick={() => onPicked({ id: r.id, name: r.name })}>
              <span className="row-main"><span className="row-title">{r.name}</span></span>
              {r.balancePaise > 0 && <span className="badge badge-warn">{t('khata.owes', { amount: formatRupees(r.balancePaise) })}</span>}
            </button>
          </li>
        ))}
      </ul>
      {mobile ? (
        !rows.some((r) => r.phone === mobile) && <Button onClick={() => setPhone(mobile)} icon="plus" data-testid="create-customer">{t('customer.newNumber', { phone: mobile })}</Button>
      ) : numberLike ? (
        <p className="muted" data-testid="finish-number">{t('customer.finishNumber')}</p>
      ) : (
        text && !rows.some((r) => r.name.toLowerCase() === text.toLowerCase()) && (
          <Button onClick={() => void create(text, null)} disabled={busy} icon="plus" data-testid="create-customer">{t('customer.create', { name: text })}</Button>
        )
      )}
    </Modal>
  )
}
