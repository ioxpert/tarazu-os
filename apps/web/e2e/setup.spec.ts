import { expect, test, type Page } from '@playwright/test'
import { DEVICE, pickPack, readyHome, sellFirstResult, sql } from './helpers'

// page.route cannot see requests a service worker handles, and these tests answer the API themselves
test.use({ serviceWorkers: 'block' })

const TENANT = '11111111-1111-4111-8111-111111111111'
const USER = '33333333-3333-4333-8333-333333333333'
const STORE = '22222222-2222-4222-8222-222222222222'
const later = () => new Date(Date.now() + 3600_000).toISOString()

/** The sign-up, device and PIN calls a new shop makes; everything else answers 503, as when the server is away. */
async function fakeApi(page: Page) {
  const calls: string[] = []
  await page.route('**/api/**', async (route) => {
    const path = `${route.request().method()} ${new URL(route.request().url()).pathname.replace('/api', '')}`
    calls.push(path)
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === 'GET /v1/auth/otp/config') return json({ enabled: true, mode: 'phone', channels: ['phone'], signupRequires: ['phone'], codeTtlMinutes: 10, resendSeconds: 60 })
    if (path === 'POST /v1/auth/signup/start') return json({ signupToken: 't', challenges: [{ channel: 'phone', sentTo: '+91*******10', expiresAt: later(), resendAfter: later() }] }, 202)
    if (path === 'POST /v1/auth/signup/verify')
      return json({ status: 'completed', remainingChannels: [], businessId: TENANT, storeId: STORE, session: { token: 'tzs.e2e', expiresAt: later(), tenantId: TENANT, userId: USER, roles: ['owner'] } })
    if (path === 'POST /v1/auth/login/start') return json({ challengeToken: 'c', expiresAt: later(), resendAfter: later() }, 202)
    if (path === 'POST /v1/auth/login/verify') return json({ token: 'tzs.e2e', expiresAt: later(), tenantId: TENANT, userId: USER, roles: ['owner'] })
    if (path === 'GET /v1/identity/stores') return json([{ id: STORE, name: 'Main' }])
    if (path.startsWith('PUT /v1/identity/devices/')) return json({ id: path.split('/').pop(), storeId: STORE, label: 'This device', code: 'A2', token: `tzd.${TENANT}.d.s` }, 201)
    if (path === `PUT /v1/identity/users/${USER}/pin` || path === 'POST /v1/auth/logout') return route.fulfill({ status: 204 })
    return json({ code: 'unavailable' }, 503)
  })
  return calls
}

test.describe('a new shop', () => {
  test('newShopReachesTheFirstBill', async ({ page }) => {
    const calls = await fakeApi(page)
    await page.goto('/')
    await page.getByRole('link', { name: 'New shop' }).click()
    await page.getByLabel('Your name').fill('Asha')
    await page.getByLabel('Shop or business name').fill('Rao Stores')
    await page.getByLabel(/^Phone/).fill('9876543210')
    await page.getByRole('button', { name: 'Send code' }).click()
    await page.getByLabel(/Code sent to/).fill('123456')
    await page.getByRole('button', { name: 'Confirm phone' }).click()
    await page.getByLabel(/^Owner PIN/).fill('482915')
    await page.getByLabel('Enter the PIN again').fill('482915')
    await page.getByRole('button', { name: 'Save PIN' }).click()

    await expect(page.getByTestId('onboarding-screen')).toBeVisible({ timeout: 30_000 })
    await pickPack(page)
    await sellFirstResult(page, 'parle g')
    expect(await sql(page, 'SELECT id FROM invoice')).toHaveLength(1)
    expect(calls).toContain(`PUT /v1/identity/users/${USER}/pin`)
    expect(await page.evaluate(() => localStorage.getItem('tarazu.auth.session'))).toBeNull()
  })

  test('offlineFirstRunExplainsItself', async ({ page }) => {
    await page.route('**/api/**', (route) => route.abort())
    await page.goto('/')
    await page.getByRole('link', { name: 'New shop' }).click()
    await expect(page.getByRole('alert')).toContainText('Could not reach the server')

    await page.unroute('**/api/**')
    await fakeApi(page)
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByLabel('Your name')).toBeVisible()
  })
})

test.describe('a phone that lost its data', () => {
  /** What a browser does under storage pressure: the database goes, the small settings stay. */
  async function wipeDatabase(page: Page) {
    await page.route('**/blank', (route) => route.fulfill({ contentType: 'text/html', body: '<p>blank</p>' }))
    await page.goto('/blank')
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const root = (await navigator.storage.getDirectory()) as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }
          const names: string[] = []
          for await (const n of root.keys()) names.push(n)
          for (const n of names) await root.removeEntry(n, { recursive: true }).catch(() => undefined)
          let left = 0
          for await (const n of root.keys()) if (n) left++
          return left
        }),
      )
      .toBe(0)
  }

  test('aWipedPhoneCannotSellAndSignsInAsANewCounter', async ({ page }) => {
    const calls = await fakeApi(page)
    await readyHome(page)
    await sellFirstResult(page, 'parle g')
    await wipeDatabase(page)
    calls.length = 0

    await page.goto('/#/bill')
    await expect(page.getByTestId('data-lost-screen')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('bill-screen')).toHaveCount(0)
    // closing the app here changes nothing
    await page.reload()
    await expect(page.getByTestId('data-lost-screen')).toBeVisible({ timeout: 30_000 })
    expect(calls, 'nothing was sent').toEqual([])

    await page.getByTestId('data-lost-signin').click()
    await page.getByLabel(/phone/i).first().fill('9876543210')
    await page.getByRole('button', { name: 'Send code' }).click()
    await page.getByLabel('6-digit code', { exact: true }).fill('123456')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await page.getByLabel(/^Owner PIN/).fill('482915')
    await page.getByLabel('Enter the PIN again').fill('482915')
    await page.getByRole('button', { name: 'Save PIN' }).click()

    await expect(page.getByTestId('onboarding-screen')).toBeVisible({ timeout: 30_000 })
    const config = await page.evaluate(() => JSON.parse(localStorage.getItem('tarazu.sync.config')!) as { deviceId: string; deviceCode: string; dbMarked: boolean })
    expect(config.deviceId).not.toBe(DEVICE.deviceId)
    expect(config).toMatchObject({ deviceCode: 'A2', dbMarked: true })
    await pickPack(page)
    await sellFirstResult(page, 'parle g')
    expect((await sql<{ series: string }>(page, 'SELECT series FROM invoice'))[0].series).toMatch(/^A2/)
  })
})
