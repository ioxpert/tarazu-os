import { expect, test, type Page } from '@playwright/test'
import { queuedOps, readyHome, setProfile, sql, typeKeypad } from './helpers'

async function addToBill(page: Page, query = 'parle g') {
  await page.goto('/#/bill')
  await page.getByTestId('item-search').fill(query)
  await page.getByTestId('item-card').first().click()
  await expect(page.getByTestId('cart-line')).toHaveCount(1)
}

async function newCustomer(page: Page, fields: Record<string, string>) {
  await page.goto('/#/khata/new')
  for (const [id, value] of Object.entries(fields)) await page.getByTestId(id).fill(value)
  await page.getByTestId('kn-save').click()
  await expect(page.getByTestId('customer-screen')).toBeVisible()
}

async function billFor(page: Page, name: string) {
  await addToBill(page)
  await page.getByTestId('customer-chip').click()
  await page.getByTestId('customer-modal').getByRole('button', { name }).click()
}

test('the UPI code is full size and in view on every screen size', async ({ page }) => {
  await readyHome(page)
  await setProfile(page, { upiVpa: 'shop@okaxis' })
  await page.reload()
  await addToBill(page)
  await page.getByTestId('pay').click()
  await page.getByTestId('mode-upi').click()
  const qr = page.getByRole('img', { name: /UPI payment code/ })
  for (const [width, height] of [[360, 740], [393, 851], [412, 915], [1366, 768], [1920, 1080]]) {
    await page.setViewportSize({ width, height })
    const b = (await qr.boundingBox())!
    expect([Math.round(b.width), Math.round(b.height)], `${width}x${height}`).toEqual([180, 180])
    const footer = (await page.locator('.screen-footer').boundingBox())!
    expect(b.y + b.height, `${width}x${height}`).toBeLessThanOrEqual(footer.y)
  }
})

test('"customer owes" with nobody chosen asks who, and never fails silently', async ({ page }) => {
  await readyHome(page)
  await addToBill(page)
  await page.getByTestId('pay').click()
  await page.getByTestId('mode-credit').click()
  await expect(page.getByTestId('customer-modal')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('customer-modal')).toBeHidden()
  await page.getByTestId('complete-sale').click()
  await page.getByTestId('customer-search').fill('Asha')
  await page.getByTestId('create-customer').click()
  await page.getByTestId('complete-sale').click()
  await expect(page.getByTestId('receipt-owes')).toContainText('Asha')
})

test('an error on the payment screen is above the bottom bar', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await readyHome(page)
  await addToBill(page)
  await page.getByTestId('pay').click()
  await page.getByTestId('mode-upi').click()
  await typeKeypad(page, '999') // more than the bill: only cash can be given back
  await page.getByTestId('complete-sale').click()
  const alert = page.getByRole('alert')
  await expect(alert).toBeInViewport({ ratio: 1 })
  const [a, f] = [(await alert.boundingBox())!, (await page.locator('.screen-footer').boundingBox())!]
  expect(a.y + a.height).toBeLessThanOrEqual(f.y)
})

test('a whole sale from the keyboard', async ({ page }) => {
  await readyHome(page)
  await page.goto('/#/bill')
  await expect(page.getByTestId('item-search')).toBeFocused()
  await page.keyboard.type('3*parle g', { delay: 60 })
  const second = await page.getByTestId('item-card').nth(1).locator('.row-title').textContent()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('cart-line')).toHaveCount(1)
  await expect(page.getByTestId('cart-line')).toContainText(second!)
  await expect(page.getByTestId('cart-line')).toContainText('3 pkt')
  await page.keyboard.press('F9')
  await expect(page.getByTestId('tender-screen')).toBeVisible()
  await page.keyboard.type('500', { delay: 60 })
  await expect(page.getByTestId('amount-display')).toHaveText('₹500')
  await page.keyboard.press('Backspace')
  await expect(page.getByTestId('amount-display')).toHaveText('₹50')
  await page.keyboard.type('0', { delay: 60 })
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('receipt-change')).toBeVisible()
  await page.keyboard.press('F2')
  await expect(page.getByTestId('empty-cart')).toBeVisible()
})

test('a scan on the payment screen is neither an amount nor a Done', async ({ page }) => {
  await readyHome(page)
  await addToBill(page)
  await page.getByTestId('pay').click()
  await expect(page.getByTestId('tender-screen')).toBeVisible()
  const before = await page.getByTestId('amount-display').textContent()
  await page.evaluate(() => {
    for (const key of [...'8901719101236', 'Enter']) window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  await expect(page.getByTestId('amount-display')).toHaveText(before!)
  await expect(page.getByTestId('tender-screen')).toBeVisible()
  expect((await queuedOps(page)).filter((o) => o.entity_type === 'invoice')).toHaveLength(0)
})

test('half a packet is refused, half a kilo is not', async ({ page }) => {
  await readyHome(page)
  await page.goto('/#/bill')
  await page.getByTestId('item-search').fill('1.5*parle g')
  await page.getByTestId('item-search').press('Enter')
  await expect(page.getByTestId('whole-only')).toBeVisible()
  await expect(page.getByTestId('cart-line')).toHaveCount(0)
  await page.getByTestId('item-search').fill('1.5*sugar loose')
  await page.getByTestId('item-search').press('Enter')
  await expect(page.getByTestId('cart-line')).toContainText('1.5 kg')
})

test('a number typed as a customer is saved as the phone, and WhatsApp knows it', async ({ page }) => {
  await readyHome(page)
  await addToBill(page)
  await page.getByTestId('customer-chip').click()
  await page.getByTestId('customer-search').fill('98765')
  await expect(page.getByTestId('finish-number')).toBeVisible()
  await expect(page.getByTestId('create-customer')).toBeHidden()
  await page.getByTestId('customer-search').fill('+91 98765 43210')
  await page.getByTestId('create-customer').click()
  await page.getByTestId('customer-name').fill('Ramesh')
  await page.getByTestId('customer-save').click()
  await expect(page.getByTestId('customer-chip')).toContainText('Ramesh')
  expect(await sql(page, 'SELECT name, phone FROM party')).toEqual([{ name: 'Ramesh', phone: '9876543210' }])
  await page.getByTestId('pay').click()
  await page.getByTestId('complete-sale').click()
  await page.getByTestId('share').click()
  await expect(page.getByTestId('share-phone')).toHaveValue('9876543210')
})

test('a customer GSTIN is checked, printed on the bill and fills the B2B part of the GST summary', async ({ page }) => {
  await readyHome(page)
  await setProfile(page, { gstMode: 'regular', gstin: '27AAPFU0939F1ZV', stateCode: '27' })
  await page.reload()
  await page.goto('/#/khata/new')
  await page.getByTestId('kn-name').fill('Delhi Traders')
  await page.getByTestId('kn-gstin').fill('07BBB')
  await page.getByTestId('kn-save').click()
  await expect(page.getByRole('alert')).toContainText('15-character GSTIN')
  expect(await sql(page, 'SELECT id FROM party')).toHaveLength(0)
  await newCustomer(page, { 'kn-name': 'Delhi Traders', 'kn-gstin': '07bbbbb1111b1z5' })
  expect((await queuedOps(page)).filter((o) => o.entity_type === 'party').at(-1)!.payload).toEqual({ gstin: '07BBBBB1111B1Z5' })
  await billFor(page, 'Delhi Traders')
  await page.getByTestId('pay').click()
  await page.getByTestId('complete-sale').click()
  const paper = page.locator('.receipt-preview')
  await expect(paper).toContainText('07BBBBB1111B1Z5')
  await expect(paper).toContainText('IGST')
  await expect(paper).not.toContainText('CGST')
  await page.goto('/#/reports/gst')
  await expect(page.locator('body')).toContainText('07BBBBB1111B1Z5')
})

test('a number typed as a supplier is saved as the phone, on the bill and in the supplier list', async ({ page }) => {
  await readyHome(page)
  await page.goto('/#/stock/in')
  await page.getByTestId('supplier-chip').click()
  await page.getByTestId('supplier-search').fill('98111')
  await expect(page.getByTestId('finish-number')).toBeVisible()
  await expect(page.getByTestId('create-supplier')).toBeHidden()
  await page.getByTestId('supplier-search').fill('+91 98111 00000')
  await page.getByTestId('create-supplier').click()
  await page.getByTestId('supplier-name').fill('Agarwal Traders')
  await page.getByTestId('supplier-save').click()
  await expect(page.getByTestId('supplier-chip')).toContainText('Agarwal Traders')
  // the same number, however it is written, now finds them instead of offering to add them again
  await page.getByTestId('supplier-chip').click()
  await page.getByTestId('supplier-search').fill('098111 00000')
  await expect(page.getByTestId('supplier-modal').getByRole('button', { name: 'Agarwal Traders' })).toBeVisible()
  await expect(page.getByTestId('create-supplier')).toBeHidden()

  await page.goto('/#/stock/suppliers')
  await page.getByTestId('add-supplier').click()
  await page.getByTestId('as-name').fill('9822200000')
  await expect(page.getByTestId('as-name-hint')).toBeVisible()
  await expect(page.getByTestId('as-save')).toBeDisabled()
  await page.getByTestId('as-name').fill('Gupta Stores')
  await page.getByTestId('as-phone').fill('12345')
  await page.getByTestId('as-save').click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByTestId('as-phone').fill('98222 00000')
  await page.getByTestId('as-save').click()
  await expect(page.getByTestId('supplier-row')).toHaveCount(2)
  expect(await sql(page, 'SELECT name, phone, party_type FROM party ORDER BY name')).toEqual([
    { name: 'Agarwal Traders', phone: '9811100000', party_type: 'supplier' },
    { name: 'Gupta Stores', phone: '9822200000', party_type: 'supplier' },
  ])
})
