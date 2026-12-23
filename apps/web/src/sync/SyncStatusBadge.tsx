import { useTranslation } from 'react-i18next'
import { deriveSyncState } from './status'
import { useSyncSnapshot } from './syncStore'

/** Always-visible sync indicator. Reads the small store only; no PowerSync import. */
export function SyncStatusBadge() {
  const snapshot = useSyncSnapshot()
  const info = deriveSyncState(snapshot)
  const { t } = useTranslation()
  const detail = [...info.reasons, ...info.warnings].map((m) => t(m.key, m.values)).join(' ')
  const badge = (
    <span role="status" aria-live="polite" className="sync-badge" data-state={info.state} title={detail}>
      <strong>{t(info.labelKey)}</strong>
      {snapshot.pendingOps > 0 && (
        <span className="sync-badge-count">
          {' '}
          · {snapshot.pendingBills > 0 ? t('sync.badgeBills', { count: snapshot.pendingBills }) : t('sync.badge', { count: snapshot.pendingOps })}
        </span>
      )}
      <span className="sr-only"> {detail}</span>
    </span>
  )
  // what needs doing is one tap away
  if (info.state !== 'action_required') return badge
  return <a href="#/issues" className="sync-badge-link" data-testid="sync-badge-link">{badge}</a>
}
