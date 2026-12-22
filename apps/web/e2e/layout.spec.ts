import { expect, test, type Locator } from '@playwright/test'
import { readyHome } from './helpers'

test.use({ viewport: { width: 360, height: 740 } })

const box = async (l: Locator) => (await l.boundingBox())!

test.describe('a 360 px phone', () => {
  test('a bill line gives the name most of the row', async ({ page }) => {
    await readyHome(page)
    await page.goto('/#/bill')
    await page.getByTestId('item-search').fill('parle g')
    await page.getByTestId('item-card').first().click()
    const line = page.getByTestId('cart-line').first()
    const name = await box(line.locator('.row-title'))
    const amount = await box(line.getByTestId('line-total'))
    const whole = await box(line)
    expect(name.width / whole.width).toBeGreaterThanOrEqual(0.6)
    expect(Math.abs(amount.y - name.y)).toBeLessThan(8)
  })

  test('lists do not run names into numbers or prices', async ({ page }) => {
    await readyHome(page)
    await page.goto('/#/khata/new')
    await page.getByTestId('kn-name').fill('Mohammed Irfan')
    await page.getByTestId('kn-phone').fill('9009705903')
    await page.getByTestId('kn-owed').fill('120')
    await page.getByTestId('kn-save').click()
    await expect(page.getByTestId('customer-screen')).toBeVisible()
    for (const [url, row] of [['/#/khata', 'khata-row'], ['/#/stock', 'stock-row']]) {
      await page.goto(url)
      const main = page.getByTestId(row).first().locator('.row-main')
      const title = await box(main.locator('.row-title'))
      const second = await box(main.locator('.muted'))
      expect(second.y).toBeGreaterThanOrEqual(title.y + title.height - 1)
    }
  })

  test('the payment screen fits', async ({ page }) => {
    await readyHome(page)
    await page.goto('/#/bill')
    await page.getByTestId('customer-chip').click()
    await page.getByTestId('customer-search').fill('Mohammed Abdul Rahman')
    await page.getByTestId('create-customer').click()
    await page.getByTestId('item-search').fill('parle g')
    await page.getByTestId('item-card').first().click()
    await page.getByTestId('pay').click()
    await page.getByTestId('mode-credit').click()
    const parts = page.locator('[data-testid^="mode-"], .keypad [data-key]')
    for (const part of await parts.all()) {
      const b = await box(part)
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(360)
    }
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.screen-body, [data-testid="owes-note"], .keypad')].filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0).map((e) => e.className || e.tagName))
    expect(overflow).toEqual([])
    const body = await box(page.locator('.screen-body'))
    const keys = await box(page.locator('.keypad'))
    expect(keys.y + keys.height).toBeLessThanOrEqual(body.y + body.height + 1) // the keypad is not cut off
  })
})
