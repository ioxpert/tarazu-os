import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BillingError } from '../billing/errors'
import type { CustomerRow } from '../khata/ledger'
import { updateCustomer, type PartyPatch } from '../khata/party'
import { parseRupeesToPaise } from '../lib/numfmt'
import { useApp } from './app'
import { errorText, GstinField, Modal } from './common'
import { Banner, Button } from './components'

/** Name, phone and GSTIN of a customer or supplier; only a customer has a credit limit. Sends only what was changed. */
export function EditParty({ party, kind, onSaved, onClose }: { party: CustomerRow; kind: 'customer' | 'supplier'; onSaved: () => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation()
  const app = useApp()
  const was = { name: party.name, phone: party.phone ?? '', gstin: party.gstin ?? '', limit: party.creditLimitPaise === null ? '' : String(party.creditLimitPaise / 100) }
  const [name, setName] = useState(was.name)
  const [phone, setPhone] = useState(was.phone)
  const [gstin, setGstin] = useState(was.gstin)
  const [limit, setLimit] = useState(was.limit)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (!app.rt) return
    try {
      const patch: PartyPatch = {}
      if (name.trim() !== was.name) patch.name = name
      if (phone.trim() !== was.phone) patch.phone = phone.trim() || null
      if (gstin.trim() !== was.gstin) patch.gstin = gstin.trim() || null
      if (limit.trim() !== was.limit) {
        patch.creditLimitPaise = limit.trim() ? parseRupeesToPaise(limit) : null
        // a limit that cannot be read must not become "no limit"
        if (limit.trim() && patch.creditLimitPaise === null) throw new BillingError('invalid_credit_limit')
      }
      await updateCustomer(app.rt.writer, party.id, patch, app.rt.config.actorUserId ?? null)
      void app.rt.refresh()
      await onSaved()
    } catch (e) {
      setError(errorText(t, e))
    }
  }
  return (
    <Modal title={t('khata.edit')} onClose={onClose} testId="edit-dialog">
      <div className="field"><label htmlFor="ec-name">{t(kind === 'supplier' ? 'purchase.supplierName' : 'khata.name')}</label><input id="ec-name" className="input" value={name} onChange={(e) => setName(e.target.value)} data-testid="ec-name" /></div>
      <div className="field"><label htmlFor="ec-phone">{t('khata.phoneOptional')}</label><input id="ec-phone" className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} data-testid="ec-phone" /></div>
      <GstinField id="ec-gstin" value={gstin} onChange={setGstin} hint={kind === 'customer'} />
      {kind === 'customer' && (
        <div className="field">
          <label htmlFor="ec-limit">{t('khata.creditLimit')}</label>
          <input id="ec-limit" className="input num" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} data-testid="ec-limit" />
          <span className="hint">{t('khata.creditLimitHint')}</span>
        </div>
      )}
      {error && <Banner kind="error">{error}</Banner>}
      <Button variant="primary" disabled={!name.trim()} onClick={() => void save()} data-testid="ec-save">{t('common.save')}</Button>
    </Modal>
  )
}
