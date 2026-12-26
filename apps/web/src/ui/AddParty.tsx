import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './components'
import { isNumberLike, mobileIn } from './parties'

/** A new number whose owner is being asked for: the second step of adding a customer or supplier from the search box. */
export function NewNumberForm({ phone, onSave, testId }: { phone: string; onSave: (name: string) => Promise<void>; testId: 'customer' | 'supplier' }) {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  return (
    <form className="field" onSubmit={(e) => { e.preventDefault(); void onSave(name) }}>
      <label htmlFor="np-name">{t('customer.nameFor', { phone })}</label>
      <input id="np-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="off" data-testid={`${testId}-name`} />
      <Button type="submit" variant="primary" disabled={!name.trim() || isNumberLike(name)} data-testid={`${testId}-save`}>{t('common.save')}</Button>
    </form>
  )
}

/**
 * The "add new" button under a customer or supplier search. A number typed there is a phone, never a name: a whole one
 * goes to `onNumber`, which asks whose it is, and an unfinished one gets a hint instead of a button.
 */
export function AddFromSearch({ text, rows, onName, onNumber, busy, testId, nameKey, numberKey }: {
  text: string
  rows: { name: string; phone: string | null }[]
  onName: (name: string) => void
  onNumber: (phone: string) => void
  busy: boolean
  testId: string
  nameKey: string
  numberKey: string
}) {
  const { t } = useTranslation()
  const q = text.trim()
  const mobile = mobileIn(q)
  if (mobile) {
    if (rows.some((r) => r.phone === mobile)) return null
    return <Button onClick={() => onNumber(mobile)} icon="plus" data-testid={testId}>{t(numberKey, { phone: mobile })}</Button>
  }
  if (isNumberLike(q)) return <p className="muted" data-testid="finish-number">{t('customer.finishNumber')}</p>
  if (!q || rows.some((r) => r.name.toLowerCase() === q.toLowerCase())) return null
  return <Button onClick={() => onName(q)} disabled={busy} icon="plus" data-testid={testId}>{t(nameKey, { name: q })}</Button>
}
