import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import i18next from 'i18next'
import { beforeAll, describe, expect, it } from 'vitest'
import { initI18n } from '../i18n'
import en from '../i18n/en.json'
import hi from '../i18n/hi.json'
import type { Issue } from '../sync/issues'
import { describeIssue } from './issueText'

/** Every refusal code and flag kind the server can send, read from its source so a new one cannot be forgotten. */
function serverCodes(): string[] {
  const root = join(__dirname, '../../../../services/api/src/main/java')
  const src = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.java')).map((f) => readFileSync(join(root, f), 'utf8')).join('\n')
  const found = [/\brejected\(\s*"([a-z_]+)"/g, /"rejected",\s*"([a-z_]+)"/g, /\bflag\(\s*"([a-z_]+)"/g].flatMap((re) => [...src.matchAll(re)].map((m) => m[1]))
  return [...new Set([...found, 'stuck_operation'])]
}

const issue = (over: Partial<Issue>): Issue => ({
  id: 'x', severity: 'rejected', kind: 'internal_error', detail: null, data: {}, entityType: 'invoice', entityId: 'i', operationId: 'x', opType: 'create', series: null,
  label: null, name: null, amountPaise: null, partyId: null, partyName: null, deviceCode: null, createdAt: '2026-12-23T10:00:00Z', ...over,
})

beforeAll(async () => {
  await initI18n()
})
const t = i18next.t.bind(i18next)

describe('describeIssue', () => {
  it('every code the server can send has words in both languages', () => {
    const codes = serverCodes()
    expect(codes.length).toBeGreaterThan(35)
    for (const words of [en, hi]) expect(codes.filter((c) => !(c in words.issues.why))).toEqual([])
  })

  it('says which bill, for how much and why', () => {
    const d = describeIssue(t, issue({ kind: 'duplicate_invoice_number', label: 'A1/26-27/7', amountPaise: 24000, partyName: 'Asha' }))
    expect(d.title).toBe('Bill A1/26-27/7, Asha, ₹240 is not in your books')
    expect(d.why).toBe('Another bill already has this number.')
  })

  it('an entry cancelled twice is left out: trying again cannot help', () => {
    expect(describeIssue(t, issue({ entityType: 'payment', kind: 'already_reversed' })).help).toBe('Someone already did this. Leave this one out.')
  })

  it('a change that was refused is not called a missing entry', () => {
    expect(describeIssue(t, issue({ entityType: 'party', opType: 'update', name: 'Asha' })).title).toBe('Customer or supplier Asha: a change was not saved in your books')
  })

  it('an unknown code or entry never shows the raw code', () => {
    const d = describeIssue(t, issue({ kind: 'weird_thing', entityType: 'spaceship' }))
    expect(d.title).toBe('Entry is not in your books')
    expect(d.why).toBe('Something went wrong with this entry.')
    expect(JSON.stringify(d)).not.toContain('weird')
  })

  it('several reasons are all told', () => {
    const d = describeIssue(t, issue({ severity: 'flagged', kind: 'approval_required,total_mismatch', label: 'A1/26-27/8' }))
    expect(d.title).toBe('Bill A1/26-27/8')
    expect(d.why).toContain('owner')
    expect(d.why.split('. ').length).toBeGreaterThan(1)
  })
})
