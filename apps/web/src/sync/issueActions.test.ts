import { beforeEach, describe, expect, it, vi } from 'vitest'
import { first } from '../billing/testKit'
import { canLeaveOut, dismissIssue, IssueActionError, renumberIssue, resolveFlag, retryIssue, type ActionRuntime } from './issueActions'
import { listIssues, pullIssues, type Issue } from './issues'
import { makeSchemaDb } from './schemaDb'

const STAFF = { userId: 'owner', pin: '1234' }
let h: Awaited<ReturnType<typeof makeSchemaDb>>
/** What the server holds; `answers` are played in order, each optionally losing its reply on the way back. */
let refused: Record<string, unknown>[]
let dismissed: Record<string, unknown>[]
let renumbered: Record<string, unknown>[]
let answers: { status?: number; body?: unknown; lost?: boolean; settles?: boolean }[]
let sent: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[]

const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
  if (init?.method !== 'POST') {
    const list = url.includes('/flags') ? [] : url.includes('dismissed') ? dismissed : url.includes('renumbered') ? renumbered : refused
    return new Response(JSON.stringify(list))
  }
  sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown>, headers: init.headers as Record<string, string> })
  const a = answers.shift() ?? { body: { status: 'applied' }, settles: true }
  if (a.settles) refused = []
  if (a.lost) throw new TypeError('Failed to fetch')
  return a.status === 204 ? new Response(null, { status: 204 }) : new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200 })
})

const bill = (over: Record<string, unknown> = {}) => ({
  operationId: 'op1', entityType: 'invoice', entityId: 'inv', opType: 'create', code: 'duplicate_invoice_number', detail: 'x', receivedAt: '2026-12-23T10:00:00Z',
  deviceCode: 'B2', series: 'A1-26-27', number: 7, amountPaise: 10000, partyId: 'c1', name: null, ...over,
})
let rt: ActionRuntime
const pull = () => pullIssues(h.db, rt.config, fetchImpl as unknown as typeof fetch)
const theIssue = async (): Promise<Issue> => (await listIssues(h.db)).toFix[0]

beforeEach(async () => {
  h = await makeSchemaDb()
  refused = [bill()]
  dismissed = []
  renumbered = []
  answers = []
  sent = []
  rt = {
    db: h.db,
    config: { apiBase: '/api', deviceToken: 'tok', deviceId: 'a1b2c3d4-0000', deviceCode: 'B2' },
    pullIssues: () => pull().then(() => true, () => false),
  }
  const x = (sql: string) => h.db.execute(sql)
  await x("INSERT INTO invoice (id, tenant_id, store_id, series, number, total_paise, party_id) VALUES ('inv', 't', 's', 'A1-26-27', 7, 10000, 'c1')")
  await x("INSERT INTO invoice_line (id, invoice_id, line_no, product_id, qty_milli) VALUES ('inv:1', 'inv', 1, 'p1', 2000), ('inv:2', 'inv', 2, 'p1', 500)")
  await x("INSERT INTO payment (id, invoice_id, direction, mode, amount_paise) VALUES ('pay', 'inv', 'in', 'cash', 4000), ('other', 'inv2', 'in', 'cash', 100)")
  await x("INSERT INTO khata_entry (id, tenant_id, party_id, direction, amount_paise, ref_type, ref_id) VALUES ('k', 't', 'c1', 'debit', 6000, 'invoice', 'inv')")
  await x("INSERT INTO khata_balance (id, tenant_id, party_id, balance_paise, entry_count) VALUES ('c1', 't', 'c1', 9000, 2)")
  await x("INSERT INTO stock_balance (id, tenant_id, store_id, product_id, qty_milli, movement_count) VALUES ('s:p1', 't', 's', 'p1', 1000, 3)")
  await x("INSERT INTO device_state (id, value) VALUES ('shift_current', 'sh'), ('shift_cash:sh', '{\"inPaise\":4000,\"outPaise\":0}'), ('seq:B2-26-27', '5')")
  await pull()
})
const act = fetchImpl as unknown as typeof fetch
const num = (sql: string) => Number(Object.values(first(h.sqlite, sql) ?? { n: 0 })[0])

describe('renumberIssue', () => {
  it("a new number comes from this counter's series, in the bill's own year, and the bill here shows it", async () => {
    expect(await renumberIssue(rt, await theIssue(), STAFF, 'number was used', act)).toBe('done')
    expect(sent[0]).toMatchObject({
      url: '/api/v1/sync/rejections/op1/reapply',
      body: { payloadPatch: { series: 'B2-26-27', number: 5 }, reason: 'number was used', expectedStatus: 'rejected' },
      headers: { Authorization: 'Bearer tok', 'X-Staff-Id': 'owner', 'X-Staff-Pin': '1234' },
    })
    expect(first(h.sqlite, "SELECT series, number FROM invoice WHERE id = 'inv'")).toEqual({ series: 'B2-26-27', number: 5 })
    expect(num("SELECT value FROM device_state WHERE id = 'seq:B2-26-27'")).toBe(6)
    expect((await listIssues(h.db)).toFix).toEqual([])
  })

  it('a number taken from last year stays in last year', async () => {
    refused = [bill({ series: 'A1B2C3D4-2025-26' })]
    await pull()
    await renumberIssue(rt, await theIssue(), STAFF, 'x', act)
    expect(sent[0].body.payloadPatch).toEqual({ series: 'B2-25-26', number: 1 })
  })

  it('a request that never arrived is tried again with the same number', async () => {
    answers = [{ lost: true }]
    await expect(renumberIssue(rt, await theIssue(), STAFF, 'x', act)).rejects.toMatchObject({ code: 'offline' })
    expect(first(h.sqlite, "SELECT number FROM invoice WHERE id = 'inv'")).toEqual({ number: 7 })
    expect(await renumberIssue(rt, await theIssue(), STAFF, 'x', act)).toBe('done')
    expect(sent.map((s) => (s.body.payloadPatch as { number: number }).number)).toEqual([5, 5])
  })

  it('when only the reply was lost, tapping again says it is settled and the bill shows the number sent', async () => {
    answers = [{ lost: true, settles: true }, { status: 409, body: { code: 'not_rejected' } }]
    const issue = await theIssue()
    renumbered = [{ entityType: 'invoice', entityId: 'inv', series: 'B2-26-27', number: 5 }]
    await expect(renumberIssue(rt, issue, STAFF, 'x', act)).rejects.toBeInstanceOf(IssueActionError)
    expect(await renumberIssue(rt, issue, STAFF, 'x', act)).toBe('already')
    expect(first(h.sqlite, "SELECT series, number FROM invoice WHERE id = 'inv'")).toEqual({ series: 'B2-26-27', number: 5 })
    expect(num("SELECT count(*) FROM device_state WHERE id LIKE 'renumber:%'")).toBe(0)
  })

  it('a bill another counter renumbered first shows the number in the books, not the one tried here', async () => {
    const issue = await theIssue()
    refused = []
    renumbered = [{ entityType: 'invoice', entityId: 'inv', series: 'C3-26-27', number: 9 }]
    answers = [{ status: 409, body: { code: 'not_rejected' } }]
    expect(await renumberIssue(rt, issue, STAFF, 'x', act)).toBe('already')
    expect(first(h.sqlite, "SELECT series, number FROM invoice WHERE id = 'inv'")).toEqual({ series: 'C3-26-27', number: 9 })
    expect(num("SELECT count(*) FROM device_state WHERE id LIKE 'renumber:%'")).toBe(0)
  })

  it('a bill renumbered on another counter shows its new number here', async () => {
    refused = []
    renumbered = [{ entityType: 'invoice', entityId: 'inv', series: 'C3-26-27', number: 9 }]
    await pull()
    expect(first(h.sqlite, "SELECT series, number FROM invoice WHERE id = 'inv'")).toEqual({ series: 'C3-26-27', number: 9 })
  })

  it('a try that never arrived is forgotten once the bill was settled without a new number', async () => {
    answers = [{ lost: true }]
    await expect(renumberIssue(rt, await theIssue(), STAFF, 'x', act)).rejects.toBeInstanceOf(IssueActionError)
    refused = []
    await pull()
    expect(first(h.sqlite, "SELECT number FROM invoice WHERE id = 'inv'")).toEqual({ number: 7 })
    expect(num("SELECT count(*) FROM device_state WHERE id LIKE 'renumber:%'")).toBe(0)
  })

  it('a new number that is taken too is not tried twice', async () => {
    answers = [{ body: { status: 'rejected', code: 'duplicate_invoice_number' } }]
    expect(await renumberIssue(rt, await theIssue(), STAFF, 'x', act)).toBe('refused')
    await renumberIssue(rt, await theIssue(), STAFF, 'x', act)
    expect((sent[1].body.payloadPatch as { number: number }).number).toBe(6)
  })

  it('returns and purchases use their own series', async () => {
    for (const [type, series] of [['credit_note', 'B2C-26-27'], ['purchase_receipt', 'B2P-26-27'], ['purchase_return', 'B2R-26-27']]) {
      refused = [bill({ entityType: type, entityId: 'z' })]
      await pull()
      sent = []
      await renumberIssue(rt, await theIssue(), STAFF, 'x', act)
      expect(sent[0].body.payloadPatch).toEqual({ series, number: 1 })
    }
  })
})

describe('retryIssue', () => {
  it('sends the entry again unchanged', async () => {
    expect(await retryIssue(rt, await theIssue(), STAFF, 'try', act)).toBe('done')
    expect(sent[0].body).toEqual({ reason: 'try', expectedStatus: 'rejected' })
  })

  it('a bill whose key was reused and whose number is also taken then offers a new number', async () => {
    refused = [bill({ code: 'idempotency_key_reused' })]
    await pull()
    refused = [bill()]
    answers = [{ body: { status: 'rejected', code: 'duplicate_invoice_number' } }]
    expect(await retryIssue(rt, await theIssue(), STAFF, 'x', act)).toBe('refused')
    expect((await theIssue()).kind).toBe('duplicate_invoice_number')
  })
})

describe('canLeaveOut', () => {
  it('only what this phone can take out of its totals, never a new customer, item or stock entry', async () => {
    const issue = await theIssue()
    const can = (entityType: string, opType = 'create') => canLeaveOut({ ...issue, entityType, opType })
    for (const type of ['invoice', 'credit_note', 'purchase_receipt', 'payment', 'khata_entry']) expect(can(type), type).toBe(true)
    for (const type of ['party', 'product', 'stock_movement']) expect(can(type), type).toBe(false)
    expect(can('product', 'update')).toBe(true)
  })
})

describe('dismissIssue', () => {
  const expectGone = () => {
    expect(num('SELECT count(*) FROM invoice')).toBe(0)
    expect(num('SELECT count(*) FROM invoice_line')).toBe(0)
    expect(num('SELECT count(*) FROM khata_entry')).toBe(0)
    expect(num('SELECT count(*) FROM payment')).toBe(1)
    expect(num('SELECT balance_paise FROM khata_balance')).toBe(3000)
    expect(num('SELECT qty_milli FROM stock_balance')).toBe(3500)
    expect(JSON.parse(String(first<{ value: string }>(h.sqlite, "SELECT value FROM device_state WHERE id = 'shift_cash:sh'")!.value))).toEqual({ inPaise: 4000, outPaise: 0 })
  }

  it("leaving a bill out removes it from this phone's totals exactly once; the till's count stays", async () => {
    answers = [{ status: 204, settles: true }]
    dismissed = [bill()]
    expect(await dismissIssue(rt, await theIssue(), STAFF, 'test bill', act)).toBe('done')
    expect(sent[0]).toMatchObject({ url: '/api/v1/sync/rejections/op1/dismiss', body: { reason: 'test bill' } })
    expectGone()
    await pull()
    expectGone()
  })

  it('a bill left out on another counter leaves this phone too', async () => {
    refused = []
    dismissed = [bill()]
    await pull()
    expectGone()
  })

  it('a return left out puts the bill back as it was', async () => {
    await h.db.execute(`INSERT INTO credit_note (id, tenant_id, store_id, invoice_id, lines) VALUES ('cn', 't', 's', 'inv', '[{"productId":"p1","qtyMilli":400}]')`)
    await h.db.execute("INSERT INTO khata_entry (id, tenant_id, party_id, direction, amount_paise, ref_type, ref_id) VALUES ('kc', 't', 'c1', 'credit', 500, 'credit_note', 'cn')")
    refused = []
    dismissed = [bill({ entityType: 'credit_note', entityId: 'cn' })]
    await pull()
    expect(num('SELECT count(*) FROM credit_note')).toBe(0)
    expect(num('SELECT count(*) FROM invoice')).toBe(1)
    expect(num('SELECT qty_milli FROM stock_balance')).toBe(600)
    expect(num('SELECT balance_paise FROM khata_balance')).toBe(9500)
  })

  it('leaving out a changed name, not a new entry, removes nothing', async () => {
    refused = []
    dismissed = [bill({ opType: 'void' })]
    await pull()
    expect(num('SELECT count(*) FROM invoice')).toBe(1)
  })
})

describe('refusals', () => {
  it.each([
    [401, 'invalid_pin', 'wrong_pin'],
    [401, 'pin_locked', 'locked'],
    [403, 'owner_only', 'not_allowed'],
    [500, 'boom', 'failed'],
  ])('%i %s is told as %s and changes nothing', async (status, code, told) => {
    for (const action of [retryIssue, renumberIssue, dismissIssue]) {
      answers = [{ status, body: { code } }]
      await expect(action(rt, await theIssue(), STAFF, 'x', act)).rejects.toMatchObject({ code: told })
    }
    expect(num('SELECT number FROM invoice')).toBe(7)
    expect((await listIssues(h.db)).toFix).toHaveLength(1)
  })
})

describe('resolveFlag', () => {
  it('marks a flag as checked, and one that is gone counts as settled', async () => {
    const flag = { ...(await theIssue()), id: 'f1', severity: 'flagged' } as Issue
    answers = [{ status: 204 }, { status: 404, body: { code: 'flag_not_found' } }]
    expect(await resolveFlag(rt, flag, STAFF, 'counted again', act)).toBe('done')
    expect(sent[0]).toMatchObject({ url: '/api/v1/sync/flags/f1/resolve', body: { status: 'resolved', note: 'counted again' } })
    expect(await resolveFlag(rt, flag, STAFF, 'x', act)).toBe('already')
  })
})
