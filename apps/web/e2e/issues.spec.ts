import { expect, test, type Page } from '@playwright/test'
import { cacheOwnerPin, readyHome, sellFirstResult, sql, typeKeypad } from './helpers'

/** A server that refused the bill sold on this phone, and holds one flag of each kind. */
async function fakeServer(page: Page) {
  const [inv] = await sql<{ id: string; total_paise: number }>(page, 'SELECT id, total_paise FROM invoice')
  const state = { refused: true, flag: true, dismissed: false, posts: [] as { path: string; body: Record<string, unknown> }[] }
  const entry = {
    operationId: '018f0000-0000-7000-8000-000000000001', entityType: 'invoice', entityId: inv.id, opType: 'create', code: 'duplicate_invoice_number', detail: 'Invoice number taken',
    receivedAt: '2026-12-23T10:00:00Z', deviceCode: 'A1', series: 'A1-26-27', number: 1, amountPaise: Number(inv.total_paise), partyId: null, name: null,
  }
  const flag = (id: string, kind: string) => ({ id, kind, entityType: 'product', entityId: '018f0000-0000-7000-8000-000000000009', operationId: null, status: 'open', detail: {}, createdAt: '2026-12-23T09:00:00Z' })
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (route.request().method() === 'POST' && /reapply|dismiss|resolve/.test(url.pathname)) {
      state.posts.push({ path: url.pathname, body: route.request().postDataJSON() as Record<string, unknown> })
      if (route.request().headers()['x-staff-pin'] !== '1234') return json({ code: 'invalid_pin' }, 401)
      if (url.pathname.endsWith('/resolve')) state.flag = false
      else state.refused = false
      if (url.pathname.endsWith('/dismiss')) state.dismissed = true
      return url.pathname.endsWith('/reapply') ? json({ operationId: entry.operationId, status: 'applied' }) : route.fulfill({ status: 204 })
    }
    if (url.pathname.endsWith('/v1/sync/rejected')) return json(url.searchParams.get('status') === 'dismissed' ? (state.dismissed ? [entry] : []) : state.refused ? [entry] : [])
    if (url.pathname.endsWith('/v1/sync/renumbered')) return json([])
    if (url.pathname.endsWith('/v1/sync/flags')) return json([...(state.flag ? [flag('018f0000-0000-7000-8000-0000000000f1', 'duplicate_barcode')] : []), flag('018f0000-0000-7000-8000-0000000000f2', 'oversold')])
    return route.abort()
  })
  return state
}

async function approve(page: Page, reason?: string) {
  await typeKeypad(page, '1234')
  if (reason) await page.getByRole('dialog').getByRole('textbox').fill(reason)
  await page.getByTestId('approval-confirm').click()
}

test.beforeEach(async ({ page }) => {
  await readyHome(page)
  await cacheOwnerPin(page)
  await sellFirstResult(page)
})

test('a bill whose number was taken gets a new number, and a flag is checked', async ({ page }) => {
  const server = await fakeServer(page)
  await page.goto('/#/settings')
  await page.getByTestId('open-issues').click()
  const fix = page.getByTestId('issues-fix')
  await expect(fix.getByTestId('issue')).toHaveCount(1)
  await expect(fix).toContainText('Another bill already has this number.')
  await expect(page.getByTestId('issues-check').getByTestId('issue')).toHaveCount(1)
  // stock below zero is only for information: no button, and it does not count
  await expect(page.getByTestId('issues-know')).toContainText('More was sold')
  await expect(page.getByTestId('issues-know').getByRole('button')).toHaveCount(0)

  await fix.getByTestId('issue-renumber').click()
  await approve(page)
  await expect(page.getByTestId('issues-fix')).toHaveCount(0)
  const patch = server.posts[0].body.payloadPatch as { series: string; number: number }
  expect(await sql(page, 'SELECT series, number FROM invoice')).toEqual([patch])
  expect(await sql(page, "SELECT id FROM device_state WHERE value LIKE '%1234%' AND id NOT LIKE 'profile'")).toEqual([])

  await page.getByTestId('issue-checked').click()
  await approve(page, 'looked at it')
  await expect(page.getByTestId('issues-check')).toHaveCount(0)
  expect(server.posts[1].body).toEqual({ status: 'resolved', note: 'looked at it' })
})

test('the badge leads here, and a bill left out leaves the day total', async ({ page }) => {
  await fakeServer(page)
  await page.goto('/#/issues')
  await expect(page.getByTestId('issues-fix')).toBeVisible()
  await page.goto('/#/')
  await page.getByTestId('sync-badge-link').click()
  await page.getByTestId('issue-leaveOut').click()
  await approve(page, 'test bill')
  await expect(page.getByTestId('issues-fix')).toHaveCount(0)
  expect(await sql(page, 'SELECT id FROM invoice')).toEqual([])
})

test('without internet the last list is still readable and the buttons say why they cannot work', async ({ page, context }) => {
  await fakeServer(page)
  await page.goto('/#/issues')
  await expect(page.getByTestId('issues-fix')).toBeVisible()
  await context.setOffline(true)
  await page.getByTestId('issue-renumber').click()
  await expect(page.getByRole('alert')).toContainText('No internet')
  await expect(page.getByTestId('issue')).toHaveCount(3)
})

test('fits a 360 px phone in Hindi', async ({ page }) => {
  await fakeServer(page)
  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('/#/settings')
  await page.getByTestId('lang-hi').click()
  await page.getByTestId('open-issues').click()
  await expect(page.getByTestId('issues-fix')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  for (const b of await page.getByTestId('issues-screen').getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(48)
})
