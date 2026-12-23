import { beforeEach, describe, expect, it } from 'vitest'
import { first } from '../billing/testKit'
import { countOpenIssues, listIssues, pullIssues } from './issues'
import { makeSchemaDb } from './schemaDb'

const CFG = { apiBase: '/api', deviceToken: 'tok' }
const rejected = (id: string, over: Record<string, unknown> = {}) => ({
  operationId: id, entityType: 'invoice', entityId: `e-${id}`, opType: 'create', code: 'integrity_violation', detail: 'x', receivedAt: '2026-12-23T10:00:00Z',
  deviceCode: 'A1', series: 'A1-26-27', number: 7, amountPaise: 24000, partyId: null, name: null, ...over,
})
const flag = (id: string, kind: string, over: Record<string, unknown> = {}) => ({
  id, kind, entityType: 'product', entityId: 'p1', operationId: `op-${id}`, status: 'open', detail: { availableMilli: -2000 }, createdAt: '2026-12-23T10:00:00Z', ...over,
})

function server(rej: unknown[], flags: unknown[], onCall?: (url: string) => void | Promise<void>, status = 200): typeof fetch {
  return (async (url: string) => {
    await onCall?.(url)
    return new Response(JSON.stringify(/status=dismissed|renumbered/.test(url) ? [] : url.includes('/rejected') ? rej : flags), { status })
  }) as unknown as typeof fetch
}

let db: Awaited<ReturnType<typeof makeSchemaDb>>['db']
let sqlite: Awaited<ReturnType<typeof makeSchemaDb>>['sqlite']
beforeEach(async () => {
  ;({ db, sqlite } = await makeSchemaDb())
})
const recorded = (id: string) => db.execute("INSERT INTO op_issue (id, severity, code, operation_id, created_at) VALUES (?, 'rejected', 'x', ?, '2099-01-01')", [id, id])

describe('pullIssues', () => {
  it('takes the server list and asks with the device token only', async () => {
    const seen: [string, HeadersInit | undefined][] = []
    await pullIssues(db, CFG, (async (url: string, init?: RequestInit) => {
      seen.push([url, init?.headers])
      return new Response(JSON.stringify(/status=dismissed|renumbered/.test(url) ? [] : url.includes('/rejected') ? [rejected('a')] : [flag('f', 'approval_required')]))
    }) as unknown as typeof fetch)
    expect(seen.map((s) => s[0]).sort()).toEqual(['/api/v1/sync/flags?status=open&limit=500', '/api/v1/sync/rejected?limit=500', '/api/v1/sync/rejected?status=dismissed&limit=500', '/api/v1/sync/renumbered?limit=500'])
    expect(seen[0][1]).toEqual({ Authorization: 'Bearer tok' })
    const { toFix, toCheck, goodToKnow } = await listIssues(db)
    expect(toFix).toMatchObject([{ id: 'a', kind: 'integrity_violation', label: 'A1/26-27/7', amountPaise: 24000, deviceCode: 'A1', operationId: 'a' }])
    expect(toCheck).toMatchObject([{ id: 'f', kind: 'approval_required', operationId: 'op-f' }])
    expect(goodToKnow).toEqual([])
  })

  it('an issue solved elsewhere disappears after a pull', async () => {
    await recorded('gone')
    await pullIssues(db, CFG, server([], []))
    expect(await countOpenIssues(db)).toBe(0)
  })

  it('an issue recorded while the pull was running is kept', async () => {
    let once = false
    await pullIssues(db, CFG, server([], [], async () => {
      if (!once) {
        once = true
        await recorded('new')
      }
    }))
    expect((await listIssues(db)).toFix.map((i) => i.id)).toEqual(['new'])
  })

  it('a flag recorded while the pull was running is not listed twice', async () => {
    await pullIssues(db, CFG, server([], [flag('f', 'approval_required', { operationId: 'op1' })], async (url) => {
      if (url.includes('/flags')) await recorded('op1')
    }))
    expect(await countOpenIssues(db)).toBe(1)
  })

  it.each([401, 500])('a failed pull (%i) changes nothing', async (status) => {
    await recorded('kept')
    await expect(pullIssues(db, CFG, server([], [], undefined, status))).rejects.toThrow()
    expect(await countOpenIssues(db)).toBe(1)
  })

  it('an unreachable server changes nothing', async () => {
    await recorded('kept')
    await expect(pullIssues(db, CFG, (async () => { throw new TypeError('offline') }) as unknown as typeof fetch)).rejects.toThrow()
    expect(await countOpenIssues(db)).toBe(1)
  })
})

describe('what counts', () => {
  it('selling below zero and passing a credit limit do not ask for action', async () => {
    await pullIssues(db, CFG, server([], [flag('1', 'oversold'), flag('2', 'credit_limit_exceeded'), flag('3', 'cash_variance')]))
    expect(await countOpenIssues(db)).toBe(1)
    const l = await listIssues(db)
    expect(l.goodToKnow.map((i) => i.kind).sort()).toEqual(['credit_limit_exceeded', 'oversold'])
    expect(l.toCheck.map((i) => i.kind)).toEqual(['cash_variance'])
  })

  it('an upload answer with several flags is quiet only when all of them are', async () => {
    const put = (id: string, code: string) => db.execute("INSERT INTO op_issue (id, severity, code, created_at) VALUES (?, 'flagged', ?, '')", [id, code])
    await put('a', 'oversold')
    await put('b', 'oversold,approval_required')
    expect(await countOpenIssues(db)).toBe(1)
  })
})

describe('listIssues', () => {
  it('adds names and numbers this phone knows', async () => {
    await db.execute("INSERT INTO invoice (id, series, number, total_paise, party_id) VALUES ('inv', 'A1-26-27', 9, 5000, 'c1')")
    await db.execute("INSERT INTO party (id, name) VALUES ('c1', 'Asha')")
    await db.execute("INSERT INTO product (id, name) VALUES ('p1', 'Sugar')")
    await pullIssues(db, CFG, server([rejected('r', { partyId: 'c1' })], [flag('f', 'total_mismatch', { entityType: 'invoice', entityId: 'inv' }), flag('o', 'oversold')]))
    const l = await listIssues(db)
    expect(l.toFix[0].partyName).toBe('Asha')
    expect(l.toCheck[0]).toMatchObject({ label: 'A1/26-27/9', amountPaise: 5000, partyName: 'Asha' })
    expect(l.goodToKnow[0]).toMatchObject({ name: 'Sugar', data: { availableMilli: -2000 } })
    expect(first(sqlite, 'SELECT count(*) AS n FROM op_issue')).toEqual({ n: 3 })
  })
})
