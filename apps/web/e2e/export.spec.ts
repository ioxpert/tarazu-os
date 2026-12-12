import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { readZip } from '../src/export/zip'
import { cacheOwnerPin, queuedOps, readyHome, sellFirstResult, sql, typeKeypad } from './helpers'

// the browser's save dialog cannot be driven: use the plain download path
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined
  })
})

async function approve(page: Page) {
  await typeKeypad(page, '1234')
  await page.getByTestId('approval-confirm').click()
}

test.describe('data export and backup', () => {
  test('owner-PIN export gives CSVs that match the bill and leaves an audit operation; a backup verifies and a damaged one does not', async ({ page }) => {
    await readyHome(page)
    await sellFirstResult(page)
    await cacheOwnerPin(page)
    const [inv] = await sql<{ total_paise: number }>(page, 'SELECT total_paise FROM invoice')

    await page.goto('/#/settings')
    // a wrong PIN exports nothing
    await page.getByTestId('data-export_csv').click()
    await typeKeypad(page, '9999')
    await page.getByTestId('approval-confirm').click()
    await expect(page.getByTestId('approval-modal')).toBeVisible() // still asking
    expect((await queuedOps(page)).some((o) => o.entity_type === 'data_export')).toBe(false)
    await page.getByTestId('approval-modal').getByRole('button', { name: /close/i }).click()

    const csv = page.waitForEvent('download')
    await page.getByTestId('data-export_csv').click()
    await approve(page)
    const zip = await csv
    expect(zip.suggestedFilename()).toMatch(/^tarazu-export-\d{4}-\d{2}-\d{2}\.zip$/)
    const files = Object.fromEntries(readZip(new Uint8Array(readFileSync(await zip.path()!))).map((f) => [f.name, new TextDecoder().decode(f.data)]))
    expect(files['invoices.csv']).toContain((inv.total_paise / 100).toFixed(2))
    expect(files['invoice_lines.csv'].trim().split('\r\n')).toHaveLength(2)

    const ops = await queuedOps(page)
    const audit = ops.find((o) => o.entity_type === 'data_export')!.payload
    expect(audit).toMatchObject({ kind: 'export_csv', scope: 'all', approval: { approverUserId: '99999999-9999-4999-8999-999999999999' } })
    expect(audit.rowCount).toBeGreaterThan(0)

    const backup = page.waitForEvent('download')
    await page.getByTestId('data-backup').click()
    await approve(page)
    const file = await backup
    const path = (await file.path())!
    await page.getByTestId('data-verify-file').setInputFiles(path)
    await expect(page.getByTestId('data-verify-result')).toContainText('valid')
    expect((await queuedOps(page)).filter((o) => o.entity_type === 'data_export')).toHaveLength(2)

    const text = readFileSync(path, 'utf8')
    expect(text).toMatch(/Parle/i)
    expect(text).toContain('"t":"op_queue"')
    expect(text).not.toContain('pin_hash') // the owner PIN verifier is never in a backup
    await page.getByTestId('data-verify-file').setInputFiles({ name: 'bad.tarazu-backup', mimeType: 'text/plain', buffer: Buffer.from(text.replace(/Parle/i, 'Parlx')) })
    await expect(page.getByTestId('data-verify-result')).toContainText('changed or damaged')
  })
})
