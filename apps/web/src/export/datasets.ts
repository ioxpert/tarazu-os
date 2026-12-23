import { baseUnitSql } from '../catalogue/uom'
import { documentLabel } from '../billing/numbering'
import type { LocalDb } from '../sync/schemaDb'
import type { Cell } from './csv'

/**
 * The tables an owner can take away: plain readable columns, money in rupees (2 decimals) and quantities in units,
 * so a sheet matches what the screens and receipts show. Read in chunks, yielding between them, so a big shop does
 * not freeze the UI (a worker is a later step; reading is the cheap part, the zip is built from the finished text).
 */
export interface Dataset {
  id: string
  /** Column headers, in order. */
  headers: string[]
  /** SELECT expressions (one per header), aliased c0, c1... so equal or unnamed columns never collide. */
  cols: string[]
  /** FROM ... ORDER BY ... */
  from: string
  /** Column indexes holding paise (-> rupees) and milli-units (-> units). */
  paise?: number[]
  milli?: number[]
  /** Turns (series, number) into the printed document number: index of the series column (number follows). */
  label?: number
}

const NAME = (table: string, col: string) => `COALESCE((SELECT name FROM ${table} WHERE id = ${col}), '')`

export const DATASETS: readonly Dataset[] = [
  {
    id: 'items',
    headers: ['Item', 'Local name', 'Barcode', 'SKU', 'HSN', 'Unit', 'Brand', 'Category', 'GST rate %', 'Price includes tax', 'Active', 'Stock'],
    cols: [
      `p.name`,
      `p.local_name`,
      `p.barcode`,
      `p.sku`,
      `p.hsn`,
      baseUnitSql('p'),
      `p.brand`,
      `p.category`,
      `p.tax_rate_bp / 100.0`,
      `p.tax_inclusive`,
      `p.active`,
      `COALESCE((SELECT SUM(qty_milli) FROM stock_balance WHERE product_id = p.id), 0)`,
    ],
    from: `FROM product p ORDER BY p.name, p.id`,
    milli: [11],
  },
  {
    id: 'parties',
    headers: ['Name', 'Type', 'Phone', 'GSTIN', 'Credit limit', 'Balance (khata)', 'Active'],
    cols: [
      `p.name`,
      `p.party_type`,
      `p.phone`,
      `p.gstin`,
      `p.credit_limit_paise`,
      `COALESCE(k.balance_paise, 0)`,
      `p.active`,
    ],
    from: `FROM party p LEFT JOIN khata_balance k ON k.party_id = p.id WHERE p.merged_into IS NULL ORDER BY p.name, p.id`,
    paise: [4, 5],
  },
  {
    id: 'invoices',
    headers: ['Document', 'Date', 'Type', 'Customer', 'Subtotal', 'Discount', 'Tax', 'Round-off', 'Total', 'Created at'],
    cols: [
      `i.series`,
      `i.number`,
      `i.invoice_date`,
      `i.doc_type`,
      `${NAME('party', 'i.party_id')}`,
      `i.subtotal_paise`,
      `i.discount_paise`,
      `i.tax_paise`,
      `i.round_off_paise`,
      `i.total_paise`,
      `i.created_at`,
    ],
    from: `FROM invoice i ORDER BY i.invoice_date, i.series, i.number`,
    paise: [4, 5, 6, 7, 8],
    label: 0,
  },
  {
    id: 'invoice_lines',
    headers: ['Document', 'Line', 'Item', 'HSN', 'Quantity', 'Unit price', 'Discount', 'GST rate %', 'Cess rate %', 'Tax (GST + cess)', 'Cess', 'Line total'],
    cols: [
      `i.series`,
      `i.number`,
      `l.line_no`,
      `${NAME('product', 'l.product_id')}`,
      `l.hsn`,
      `l.qty_milli`,
      `l.unit_price_paise`,
      `l.discount_paise`,
      `l.tax_rate_bp / 100.0`,
      `COALESCE(l.cess_rate_bp, 0) / 100.0`,
      `l.tax_paise`,
      `COALESCE(l.cess_paise, 0)`,
      `l.line_total_paise`,
    ],
    from: `FROM invoice_line l JOIN invoice i ON i.id = l.invoice_id ORDER BY i.invoice_date, i.series, i.number, l.line_no`,
    paise: [5, 6, 9, 10, 11],
    milli: [4],
    label: 0,
  },
  {
    id: 'credit_notes',
    headers: ['Credit note', 'Against invoice', 'Customer', 'Reason', 'Total', 'Created at'],
    cols: [
      `c.series`,
      `c.number`,
      `i.series`,
      `i.number`,
      `${NAME('party', 'i.party_id')}`,
      `c.reason`,
      `c.total_paise`,
      `c.created_at`,
    ],
    from: `FROM credit_note c JOIN invoice i ON i.id = c.invoice_id ORDER BY c.created_at, c.series, c.number`,
    paise: [4],
    label: 0,
  },
  {
    id: 'payments',
    headers: ['When', 'Direction', 'Mode', 'Customer', 'Amount', 'Reference', 'Cancels a wrong entry'],
    cols: [
      `occurred_at`,
      `direction`,
      `mode`,
      `${NAME('party', 'party_id')}`,
      `amount_paise`,
      `reference`,
      `CASE WHEN reverses_id IS NOT NULL THEN 'Yes' ELSE '' END`,
    ],
    from: `FROM payment ORDER BY occurred_at, id`,
    paise: [4],
  },
  {
    id: 'khata_entries',
    headers: ['When', 'Customer', 'Direction', 'Amount', 'Reason', 'Note'],
    cols: [
      `occurred_at`,
      `${NAME('party', 'party_id')}`,
      `direction`,
      `amount_paise`,
      `ref_type`,
      `note`,
    ],
    from: `FROM khata_entry ORDER BY occurred_at, id`,
    paise: [3],
  },
  {
    id: 'purchases',
    headers: ['Receipt', 'Date', 'Supplier', 'Supplier bill', 'Total'],
    cols: [
      `r.series`,
      `r.number`,
      `r.receipt_date`,
      `${NAME('party', 'r.supplier_id')}`,
      `r.supplier_ref`,
      `r.total_paise`,
    ],
    from: `FROM purchase_receipt r ORDER BY r.receipt_date, r.series, r.number`,
    paise: [4],
    label: 0,
  },
  {
    id: 'purchase_returns',
    headers: ['Return', 'Against receipt', 'Date', 'Supplier', 'Reason', 'Total'],
    cols: [
      `s.series`,
      `s.number`,
      `r.series`,
      `r.number`,
      `s.return_date`,
      `${NAME('party', 's.supplier_id')}`,
      `s.reason`,
      `s.total_paise`,
    ],
    from: `FROM purchase_return s JOIN purchase_receipt r ON r.id = s.receipt_id ORDER BY s.return_date, s.series, s.number`,
    paise: [5],
    label: 0,
  },
]

const CHUNK = 2000
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const rupees = (p: unknown) => (Number(p) / 100).toFixed(2)
const units = (m: unknown) => (Number(m) / 1000).toString()

/** Rows of one dataset (header first), formatted for people. */
export async function readDataset(db: LocalDb, ds: Dataset): Promise<{ rows: Cell[][]; count: number }> {
  const rows: Cell[][] = [ds.headers]
  for (let offset = 0; ; offset += CHUNK) {
    const select = ds.cols.map((c, i) => `${c} AS c${i}`).join(', ')
    const raw = await db.getAll<Record<string, unknown>>(`SELECT ${select} ${ds.from} LIMIT ${CHUNK} OFFSET ${offset}`)
    for (const rec of raw) {
      let vals = ds.cols.map((_, i) => rec[`c${i}`])
      if (ds.label !== undefined) {
        // series + number become one printed document number; a second series/number pair (credit note -> invoice) is joined too
        const out: unknown[] = []
        for (let i = 0; i < vals.length; i++) {
          if (i === ds.label || (['credit_notes', 'purchase_returns'].includes(ds.id) && i === 2)) {
            out.push(documentLabel(String(vals[i]), Number(vals[i + 1])))
            i++
          } else out.push(vals[i])
        }
        vals = out
      }
      rows.push(
        vals.map((v, i) => {
          if (v === null || v === undefined) return ''
          if (ds.paise?.includes(i)) return rupees(v)
          if (ds.milli?.includes(i)) return units(v)
          return typeof v === 'bigint' ? Number(v) : (v as Cell)
        }),
      )
    }
    if (raw.length < CHUNK) break
    await tick()
  }
  return { rows, count: rows.length - 1 }
}
