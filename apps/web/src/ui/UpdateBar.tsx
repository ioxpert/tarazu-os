import { useEffect, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useBill } from './billStore'
import { Button } from './components'
import { useRoute } from './router'

let pending: (() => void) | null = null
const listeners = new Set<() => void>()

/** Called by the service worker registration when a new version is waiting. */
export function offerUpdate(apply: () => void): void {
  pending = apply
  listeners.forEach((l) => l())
}

/**
 * Updating reloads the page, so it happens by itself only on the home screen with no bill open. Anywhere else something
 * typed (a purchase, a new item) would be lost, so the person chooses the moment.
 */
export function UpdateBar({ apply }: { apply: () => void }) {
  const { t } = useTranslation()
  const idle = useBill().lines.length === 0
  const home = useRoute().segments.length === 0
  useEffect(() => {
    if (idle && home) apply()
  }, [idle, home, apply])
  if (idle && home) return null
  return (
    <div className="update-bar" role="status">
      <span>{t('update.ready')}</span>
      <Button onClick={apply} data-testid="update-apply">{t('update.apply')}</Button>
    </div>
  )
}

export function UpdateSlot() {
  const apply = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => pending,
  )
  return apply ? <UpdateBar apply={apply} /> : null
}
