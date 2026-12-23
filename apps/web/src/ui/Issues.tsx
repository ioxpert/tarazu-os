import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatIst } from '../print/receipt'
import { canLeaveOut, canRenumber, dismissIssue, IssueActionError, renumberIssue, resolveFlag, retryIssue } from '../sync/issueActions'
import { listIssues, type Issue, type IssueLists } from '../sync/issues'
import { deriveSyncState } from '../sync/status'
import { useSyncSnapshot } from '../sync/syncStore'
import { useApp } from './app'
import { ApprovalModal, type ApprovalResult } from './common'
import { Banner, Button, Header, Screen } from './components'
import { describeIssue } from './issueText'

const ACTIONS = { renumber: renumberIssue, retry: retryIssue, leaveOut: dismissIssue, checked: resolveFlag } as const
type Action = keyof typeof ACTIONS

function actionsFor(issue: Issue): Action[] {
  if (issue.severity === 'flagged') return ['checked']
  return [canRenumber(issue) ? 'renumber' : 'retry', ...(canLeaveOut(issue) ? (['leaveOut'] as const) : [])]
}

/** What the server refused or wants someone to look at. Anyone can read it, offline too; settling it needs the owner. */
export default function IssuesScreen() {
  const { t } = useTranslation()
  const { rt, db, reload } = useApp()
  const snapshot = useSyncSnapshot()
  const [lists, setLists] = useState<IssueLists | null>(null)
  const [reached, setReached] = useState(true)
  const [ask, setAsk] = useState<{ issue: Issue; action: Action } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error' | 'warning'; text: string } | null>(null)

  const show = useCallback(async () => {
    if (db) setLists(await listIssues(db))
  }, [db])

  useEffect(() => {
    if (!rt) return
    let live = true
    const refresh = async () => {
      await show()
      const ok = await rt.pullIssues()
      if (!live) return
      setReached(ok)
      await show()
    }
    void refresh()
    const again = () => void refresh()
    window.addEventListener('online', again)
    return () => {
      live = false
      window.removeEventListener('online', again)
    }
  }, [rt, show])

  // an upload that finishes while the screen is open
  useEffect(() => {
    const id = setTimeout(() => void show(), 0)
    return () => clearTimeout(id)
  }, [show, snapshot.openIssues])

  const start = (issue: Issue, action: Action) => {
    setMsg(null)
    if (!navigator.onLine) return setMsg({ kind: 'error', text: t('issues.error.offline') })
    setAsk({ issue, action })
  }

  const run = async (a: ApprovalResult) => {
    if (!ask || !rt || !a.pin) return
    const { issue, action } = ask
    setAsk(null)
    setBusy(true)
    try {
      const outcome = await ACTIONS[action]({ db: rt.db as never, config: rt.config, pullIssues: rt.pullIssues }, issue, { userId: a.approverUserId, pin: a.pin }, a.reason)
      setMsg({ kind: outcome === 'refused' ? 'warning' : 'ok', text: t(`issues.done.${outcome}`) })
      if (action === 'leaveOut') await reload()
    } catch (e) {
      setMsg({ kind: 'error', text: t(`issues.error.${e instanceof IssueActionError ? e.code : 'failed'}`) })
    } finally {
      setBusy(false)
      await show()
    }
  }

  // sign-in and upload problems are not entries, but the badge leads here for them too
  const sync = deriveSyncState(snapshot)
  const connection = sync.state === 'action_required' ? sync.reasons.filter((r) => r.key !== 'sync.issues') : []
  const empty = lists !== null && lists.toFix.length + lists.toCheck.length + lists.goodToKnow.length === 0

  const section = (title: string, issues: Issue[], hint: string | null, act: boolean, testId: string) =>
    issues.length > 0 && (
      <section className="field" data-testid={testId}>
        <h2 className="label">{title}</h2>
        {hint && <span className="hint">{hint}</span>}
        {issues.map((issue) => {
          const text = describeIssue(t, issue)
          return (
            <article className="issue" key={issue.id} data-testid="issue">
              <strong>{text.title}</strong>
              <span>{text.why}</span>
              <span className="muted">{text.help}</span>
              <span className="muted">{[issue.deviceCode && t('issues.counter', { code: issue.deviceCode }), formatIst(issue.createdAt)].filter(Boolean).join(' · ')}</span>
              {act && (
                <div className="issue-actions">
                  {actionsFor(issue).map((a) => (
                    <Button key={a} disabled={busy} onClick={() => start(issue, a)} data-testid={`issue-${a}`}>{t(`issues.action.${a}`)}</Button>
                  ))}
                </div>
              )}
            </article>
          )
        })}
      </section>
    )

  return (
    <Screen testId="issues-screen">
      <Header title={t('issues.title')} />
      <div className="screen-body">
        {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
        {!reached && <Banner kind="info">{t('issues.offlineList')}</Banner>}
        {connection.map((r) => <Banner kind="error" key={r.key}>{t(r.key, r.values)}</Banner>)}
        {empty && connection.length === 0 && <Banner kind="ok">{t('issues.allWell')}</Banner>}
        {lists && (
          <>
            {section(t('issues.needsFixing'), lists.toFix, t('issues.needsFixingHint'), true, 'issues-fix')}
            {section(t('issues.pleaseCheck'), lists.toCheck, null, true, 'issues-check')}
            {section(t('issues.goodToKnow'), lists.goodToKnow, null, false, 'issues-know')}
          </>
        )}
      </div>
      {ask && db && (
        <ApprovalModal
          db={db}
          online
          title={t(`issues.action.${ask.action}`)}
          explain={t(`issues.explain.${ask.action}`)}
          defaultReason={ask.action === 'renumber' || ask.action === 'retry' ? t(`issues.defaultReason.${ask.action}`) : ''}
          onCancel={() => setAsk(null)}
          onApproved={(a) => void run(a)}
        />
      )}
    </Screen>
  )
}
