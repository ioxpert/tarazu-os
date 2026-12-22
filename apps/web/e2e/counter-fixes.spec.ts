import { expect, test, type Page } from '@playwright/test'
import { cacheOwnerPin, goOffline, queuedOps, readyHome, sellFirstResult, sql, typeKeypad, waitForOfflineReady } from './helpers'

async function addCustomer(page: Page, name: string, phone = '') {
  await page.goto('/#/khata/new')
  await page.getByTestId('kn-name').fill(name)
  await page.getByTestId('kn-phone').fill(phone)
  await page.getByTestId('kn-save').click()
  await expect(page.getByTestId('customer-screen')).toBeVisible()
}

/** Bill one Parle-G to a customer on credit. */
async function billTo(page: Page, name: string) {
  await page.goto('/#/bill')
  await page.getByTestId('customer-chip').click()
  await page.getByTestId('customer-modal').getByRole('button', { name }).click()
  await page.getByTestId('item-search').fill('parle g')
  await page.getByTestId('item-card').first().click()
}

test('a return on a credit sale names the customer and what came off their khata', async ({ page }) => {
  await readyHome(page)
  await cacheOwnerPin(page)
  await addCustomer(page, 'Mohammed Irfan')
  await billTo(page, 'Mohammed Irfan')
  await page.getByTestId('pay').click()
  await page.getByTestId('mode-credit').click()
  await page.getByTestId('complete-sale').click()
  await expect(page.getByTestId('sale-saved')).toBeVisible()

  await page.goto('/#/returns')
  await page.getByTestId('invoice-row').first().click()
  await page.getByTestId('return-all').first().click()
  await page.getByTestId('return-reason').fill('Damaged')
  await page.getByTestId('return-confirm').click()
  await typeKeypad(page, '1234')
  await page.getByTestId('approval-confirm').click()
  await expect(page.getByTestId('sale-saved')).toContainText(/\/\d/)
  await expect(page.getByTestId('receipt-screen')).toContainText('Mohammed Irfan')
  await expect(page.getByTestId('receipt-screen')).toContainText(/off.*khata|khata.*adjust|adjusted/i)
})

test('two fast taps on Save record one old balance', async ({ page }) => {
  await readyHome(page)
  await addCustomer(page, 'Asha')
  await page.getByTestId('add-old').click()
  await typeKeypad(page, '120')
  await page.getByTestId('amount-confirm').evaluate((b: HTMLButtonElement) => {
    b.click()
    b.click()
  })
  await expect(page.getByTestId('statement-line')).toHaveCount(1)
  expect((await queuedOps(page)).filter((o) => o.entity_type === 'khata_entry')).toHaveLength(1)
})

for (const [field, value] of [['kn-phone', '12345'], ['kn-owed', 'abc']]) {
  test(`a new customer with ${value} in ${field} is not created`, async ({ page }) => {
    await readyHome(page)
    await page.goto('/#/khata/new')
    await page.getByTestId('kn-name').fill('Ravi')
    await page.getByTestId(field).fill(value)
    await page.getByTestId('kn-save').click()
    await expect(page.getByTestId('khata-new').getByRole('alert')).toBeVisible()
    expect((await queuedOps(page)).filter((o) => o.entity_type === 'party')).toHaveLength(0)
    expect(await sql(page, 'SELECT id FROM party')).toHaveLength(0)
  })
}

test('a resumed held bill shows whose it is', async ({ page }) => {
  await readyHome(page)
  await addCustomer(page, 'Sunita Devi')
  await billTo(page, 'Sunita Devi')
  await page.getByTestId('hold-bill').click()
  await expect(page.getByTestId('empty-cart')).toBeVisible()
  await page.getByTestId('held-bills').click()
  await page.getByTestId('resume-bill').click()
  await expect(page.getByTestId('customer-chip')).toContainText('Sunita Devi')
})

test('the backup badge counts bills, and entries when no bill is waiting', async ({ page, context }) => {
  await readyHome(page)
  await waitForOfflineReady(page)
  await goOffline(context)
  await addCustomer(page, 'Asha')
  await page.goto('/#/')
  await expect(page.getByTestId('home-screen')).toContainText(/entr(y|ies) waiting to back up/)
  await sellFirstResult(page)
  await sellFirstResult(page)
  await page.goto('/#/')
  await expect(page.getByTestId('home-screen')).toContainText('2 bills waiting to back up')
  await expect(page.locator('.sync-badge').first()).toContainText('2 bills unsent')
})

async function changeUnit(page: Page, to: string) {
  await page.goto('/#/stock')
  await page.getByTestId('stock-search').fill('parle g')
  await page.getByTestId('stock-row').first().click()
  await page.getByTestId('item-edit').click()
  await page.getByTestId('if-unit').selectOption(to)
  await page.getByTestId('if-save').click()
  await expect(page.getByTestId('stock-screen')).toBeVisible()
}

test('a bill line still opens after the item changes its unit', async ({ page }) => {
  await readyHome(page)
  await page.goto('/#/bill')
  await page.getByTestId('item-search').fill('parle g')
  await page.getByTestId('item-card').first().click()
  await changeUnit(page, 'box')
  await page.goto('/#/bill')
  await page.getByTestId('cart-line').locator('.row-main').click()
  await expect(page.getByTestId('line-editor')).toBeVisible()
  await page.getByTestId('line-save').click()
  await expect(page.getByTestId('cart-line')).toHaveCount(1)
})

test('a purchase line still opens after the item changes its unit', async ({ page }) => {
  await readyHome(page)
  await page.goto('/#/stock/in')
  await page.getByTestId('pu-search').fill('parle g')
  await page.getByTestId('pu-result').first().click()
  await typeKeypad(page, '10')
  await page.getByTestId('pu-field-cost').click()
  await typeKeypad(page, '4')
  await page.getByTestId('pu-line-done').click()
  await changeUnit(page, 'box')
  await page.goto('/#/stock/in')
  await page.getByTestId('pu-line').locator('.row-main').click()
  await expect(page.getByTestId('pu-line-dialog')).toBeVisible()
})

// history.back() is asynchronous: what the app does right after a pop-up closes must not be undone by it
for (const [name, then, check] of [
  ['a navigation right after a pop-up closes is kept', '[data-testid="item-edit"]', 'item-form'],
  ['a pop-up opened right after another closes stays open', '[data-testid="count-stock"]', 'stock-modal'],
] as const) {
  test(name, async ({ page }) => {
    await readyHome(page)
    await page.goto('/#/stock')
    await page.getByTestId('stock-row').first().click()
    await page.getByTestId('count-stock').click()
    await expect(page.getByTestId('stock-modal')).toBeVisible()
    await page.evaluate(async (selector) => {
      document.querySelector<HTMLButtonElement>('.modal button')!.click()
      await new Promise((r) => setTimeout(r, 0))
      document.querySelector<HTMLButtonElement>(selector)!.click()
    }, then)
    await page.waitForTimeout(500)
    await expect(page.getByTestId(check)).toBeVisible()
  })
}
