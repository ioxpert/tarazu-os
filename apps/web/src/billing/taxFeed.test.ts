import { describe, expect, it, vi } from 'vitest'
import { makeSchemaDb } from '../sync/schemaDb'
import { loadTaxRules } from './tax'
import { pullTaxRules } from './taxFeed'

const cfg = { apiBase: '/api', deviceToken: 'tzd.t.d.s' }
const rule = (id: number, hsnPrefix: string, rateBp: number) => ({ id, hsnPrefix, description: `Rule ${id}`, rateBp, cessBp: 0, effectiveFrom: '2025-09-22', notificationRef: '9/2025' })
const page = (rules: ReturnType<typeof rule>[], more = false) => new Response(JSON.stringify({ rules, maxId: rules.at(-1)?.id ?? 0, more }), { status: 200 })
const asked = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => String(c[0]))

describe('GST rules from the server', () => {
  it('stores new rules, page after page, and next time asks only for later ones', async () => {
    const { db } = await makeSchemaDb()
    const f = vi.fn().mockResolvedValueOnce(page([rule(9, '1507', 500), rule(10, '2501', 0)], true)).mockResolvedValueOnce(page([rule(11, '8506', 1800)])).mockResolvedValueOnce(page([]))
    expect(await pullTaxRules(db, cfg, f)).toBe(3)
    expect((await loadTaxRules(db)).map((r) => [r.hsnPrefix, r.rateBp]).sort()).toEqual([['1507', 500], ['2501', 0], ['8506', 1800]])
    expect(await pullTaxRules(db, cfg, f)).toBe(0)
    expect(asked(f)).toEqual(['/api/v1/tax/rules?sinceId=0', '/api/v1/tax/rules?sinceId=10', '/api/v1/tax/rules?sinceId=11'])
    expect(f.mock.calls[0][1].headers.Authorization).toBe('Bearer tzd.t.d.s')
  })

  it('keeps what it has when a call fails, and goes on from there', async () => {
    const { db } = await makeSchemaDb()
    const f = vi.fn().mockResolvedValueOnce(page([rule(1, '1507', 500)], true)).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(page([rule(2, '1508', 500)]))
    expect(await pullTaxRules(db, cfg, f)).toBe(1)
    expect(await pullTaxRules(db, cfg, f)).toBe(0)
    expect(await pullTaxRules(db, cfg, f)).toBe(1)
    expect(await loadTaxRules(db)).toHaveLength(2)
    expect(asked(f).at(-1)).toBe('/api/v1/tax/rules?sinceId=1')
  })

  it('a server that says "more" without sending any cannot keep it busy for ever', async () => {
    const { db } = await makeSchemaDb()
    const f = vi.fn().mockImplementation(async () => page([], true))
    expect(await pullTaxRules(db, cfg, f)).toBe(0)
    expect(f).toHaveBeenCalledTimes(1)
  })
})
