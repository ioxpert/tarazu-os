import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Banner, Button } from '../ui/components'

const PIN = /^\d{6,8}$/

/** The owner PIN approves discounts, voids and settings. Six to eight digits, typed twice; it can be set later. */
export function PinStep({ onSave, onSkip }: { onSave: (pin: string) => Promise<void>; onSkip: () => void }) {
  const { t } = useTranslation()
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault()
    if (!PIN.test(pin)) return setProblem('account.pin.format')
    if (pin !== again) return setProblem('account.pin.mismatch')
    setProblem(null)
    setBusy(true)
    try {
      await onSave(pin)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="field" onSubmit={(e) => void submit(e)} noValidate>
      <h2>{t('account.pin.title')}</h2>
      <p className="muted">{t('account.pin.explain')}</p>
      <label htmlFor="pin-new">{t('account.pin.label')}</label>
      <input id="pin-new" className="input num" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value)} />
      <label htmlFor="pin-again">{t('account.pin.again')}</label>
      <input id="pin-again" className="input num" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} value={again} onChange={(e) => setAgain(e.target.value)} />
      {problem && <Banner kind="error">{t(problem)}</Banner>}
      <Button variant="primary" type="submit" disabled={busy}>{t('account.pin.save')}</Button>
      <Button variant="ghost" onClick={onSkip} disabled={busy}>{t('account.pin.skip')}</Button>
    </form>
  )
}
