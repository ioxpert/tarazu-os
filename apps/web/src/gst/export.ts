import { placeOfSupply, uqcOf } from './states'
import type { GstSummary } from './summary'

/**
 * CSV files laid out like the GST offline tool's import templates for GSTR-1 (b2b, b2cs, cdnr, hsn).
 * Amounts are rupees with 2 decimals, dates dd-MMM-yyyy, UTF-8 with a BOM so Excel opens it correctly.
 * The header text follows the templates from memory: have the accountant import one file before relying on it.
 */
export type GstCsv = 'b2b' | 'b2cs' | 'cdnr' | 'hsn'
export const GST_CSVS: readonly GstCsv[] = ['b2b', 'b2cs', 'cdnr', 'hsn']

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const rupees = (paise: number) => (paise / 100).toFixed(2)
const rate = (bp: number) => (bp / 100).toFixed(2).replace(/\.00$/, '')
/** '2026-10-17' -> '17-Oct-2026' */
export function offlineDate(ymd: string): string {
  const [y, m, d] = ymd.split('-')
  return `${d}-${MON[Number(m) - 1]}-${y}`
}
const cell = (v: string | number): string => {
  const s = String(v)
  const safe = /^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s // spreadsheet formula injection
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
const toCsv = (rows: (string | number)[][]) => '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'

export function gstCsv(kind: GstCsv, s: GstSummary): string {
  const pos = (r: { placeOfSupply: string }) => placeOfSupply(r.placeOfSupply || s.businessState)
  switch (kind) {
    case 'b2b':
      return toCsv([
        ['GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice date', 'Invoice Value', 'Place Of Supply', 'Reverse Charge', 'Invoice Type', 'Rate', 'Taxable Value', 'Cess Amount', 'Integrated Tax', 'Central Tax', 'State/UT Tax'],
        ...s.b2b.map((r) => [r.gstin, r.partyName, r.label, offlineDate(r.date), rupees(r.invoiceValuePaise), pos(r), 'N', 'Regular', rate(r.rateBp), rupees(r.taxablePaise), rupees(r.cessPaise), rupees(r.igstPaise), rupees(r.cgstPaise), rupees(r.sgstPaise)]),
      ])
    case 'b2cs':
      return toCsv([
        ['Type', 'Place Of Supply', 'Rate', 'Taxable Value', 'Cess Amount', 'Integrated Tax', 'Central Tax', 'State/UT Tax'],
        ...s.b2c.map((r) => ['OE', placeOfSupply(s.businessState), rate(r.rateBp), rupees(r.taxablePaise), rupees(r.cessPaise), rupees(r.igstPaise), rupees(r.cgstPaise), rupees(r.sgstPaise)]),
      ])
    case 'cdnr':
      return toCsv([
        ['GSTIN/UIN of Recipient', 'Receiver Name', 'Note Number', 'Note Date', 'Note Type', 'Original Invoice', 'Place Of Supply', 'Note Value', 'Rate', 'Taxable Value', 'Cess Amount', 'Integrated Tax', 'Central Tax', 'State/UT Tax'],
        ...s.creditNotes.filter((r) => r.gstin).map((r) => [r.gstin ?? '', r.partyName ?? '', r.label, offlineDate(r.date), 'C', r.againstLabel, pos(r), rupees(r.noteValuePaise), rate(r.rateBp), rupees(r.taxablePaise), rupees(r.cessPaise), rupees(r.igstPaise), rupees(r.cgstPaise), rupees(r.sgstPaise)]),
      ])
    case 'hsn':
      return toCsv([
        ['HSN', 'Description', 'UQC', 'Total Quantity', 'Total Value', 'Rate', 'Taxable Value', 'Integrated Tax Amount', 'Central Tax Amount', 'State/UT Tax Amount', 'Cess Amount'],
        ...s.hsn.map((r) => [r.hsn, r.description, uqcOf(r.unit), (r.qtyMilli / 1000).toFixed(3), rupees(r.totalValuePaise), rate(r.rateBp), rupees(r.taxablePaise), rupees(r.igstPaise), rupees(r.cgstPaise), rupees(r.sgstPaise), rupees(r.cessPaise)]),
      ])
  }
}

export function downloadCsv(name: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
