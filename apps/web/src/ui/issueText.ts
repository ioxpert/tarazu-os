import type { TFunction } from 'i18next'
import { formatRupees } from '../lib/numfmt'
import type { Issue } from '../sync/issues'
import { QUIET_KINDS } from '../sync/issues'
import { canRenumber } from '../sync/issueActions'

export interface IssueText {
  title: string
  why: string
  help: string
}

/** An issue in shop words. A code this app does not know gets plain words, never the code itself. */
export function describeIssue(t: TFunction, issue: Issue): IssueText {
  const entry = t(`issues.entry.${issue.entityType ?? 'unknown'}`, { defaultValue: t('issues.entry.unknown') })
  const which = [issue.label ?? issue.name, issue.partyName, issue.amountPaise === null ? null : formatRupees(issue.amountPaise, { paise: 'auto' })].filter(Boolean).join(', ')
  const what = which ? `${entry} ${which}` : entry
  const refused = issue.severity === 'rejected'
  const kinds = issue.kind.split(',')
  return {
    title: !refused ? what : issue.opType === 'create' || issue.opType === null ? t('issues.notInBooks', { what }) : t('issues.changeNotSaved', { what }),
    why: kinds.map((k) => t(`issues.why.${k || 'unknown'}`, { defaultValue: t('issues.why.unknown') })).join(' '),
    help: issue.kind === 'already_reversed' ? t('issues.help.leaveOut') : canRenumber(issue) ? t('issues.help.renumber') : refused ? t('issues.help.retry') : kinds.every((k) => QUIET_KINDS.includes(k)) ? t('issues.help.quiet') : t('issues.help.checked'),
  }
}
