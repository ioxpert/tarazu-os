import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatRupees } from '../lib/numfmt'
import { AddFromSearch, NewNumberForm } from './AddParty'
import { useApp } from './app'
import { Button } from './components'
import { Modal } from './common'
import { createParty, searchParties, type PartyRow } from './parties'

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
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (app.db) void searchParties(app.db, q).then(setRows)
  }, [app.db, q])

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
        <NewNumberForm phone={phone} testId="customer" onSave={(name) => create(name, phone)} />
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
      <AddFromSearch text={q} rows={rows} busy={busy} testId="create-customer" nameKey="customer.create" numberKey="customer.newNumber" onNumber={setPhone} onName={(name) => void create(name, null)} />
    </Modal>
  )
}
