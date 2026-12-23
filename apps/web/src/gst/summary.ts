import { baseUnitSql } from '../catalogue/uom'
import { documentLabel } from '../billing/numbering'
import type { StateReader } from '../billing/settings'
import type { DocType, GstMode } from '../billing/types'
import { stateOfGstin } from './states'

/**
 * GST summary computed on the device from the synced read model, for the accountant: B2C by rate, B2B invoice rows,
 * credit notes, HSN summary and the non-taxable supplies, with totals that reconcile to the bills.
 *
 * Period: tax invoices by invoice_date (the date printed on the bill), credit notes by the day they were made.
 * Amounts are paise. `taxPaise` on a line is GST + cess (ADR 0016), so GST = tax - cess, and the GST of a line goes to
 * CGST + SGST within the state and to IGST when the customer's GSTIN is from another state.
 * Place of supply is the customer's GSTIN state for B2B; a B2C bill (no GSTIN) is treated as within the state of the
 * business, because the customer's state is not recorded: that count is returned as `assumedIntraState`.
 */
export interface GstPeriod {
  fromDate: string
  toDate: string
}

export interface RateRow {
  rateBp: number
  cessRateBp: number
  taxablePaise: number
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  cessPaise: number
}

export interface B2bRow extends RateRow {
  invoiceId: string
  label: string
  date: string
  gstin: string
  partyName: string
  placeOfSupply: string
  /** Value of the whole invoice (all rates), repeated on each of its rate rows like the return form does. */
  invoiceValuePaise: number
}

export interface NoteRow extends RateRow {
  noteId: string
  label: string
  date: string
  againstLabel: string
  gstin: string | null
  partyName: string | null
  placeOfSupply: string
  noteValuePaise: number
}

export interface HsnRow {
  hsn: string
  description: string
  unit: string
  rateBp: number
  cessRateBp: number
  /** Net of returns, in milli-units of the base unit. */
  qtyMilli: number
  totalValuePaise: number
  taxablePaise: number
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
  cessPaise: number
}

export interface NonTaxableRow {
  docType: Exclude<DocType, 'tax_invoice'>
  bills: number
  totalPaise: number
  returnsPaise: number
  netPaise: number
}

export interface GstSummary {
  period: GstPeriod
  mode: GstMode
  businessState: string | null
  b2c: RateRow[]
  b2b: B2bRow[]
  creditNotes: NoteRow[]
  hsn: HsnRow[]
  hsnMissing: { lines: number; taxablePaise: number }
  nonTaxable: NonTaxableRow[]
  totals: {
    /** Sum of the printed totals of every bill and credit note in the period, in paise. */
    invoicesPaise: number
    creditNotesPaise: number
    netPaise: number
    /** Tax invoices only, net of credit notes against them. */
    taxablePaise: number
    gstPaise: number
    cessPaise: number
    /** Cash rounding on the bills (its own line, never folded into tax). */
    roundOffPaise: number
    nonTaxablePaise: number
  }
  /** Tax-invoice bills with no customer GSTIN whose place of supply is assumed to be the business state. */
  assumedIntraState: number
  /** True when the business state is not set, so inter-state B2B bills cannot be told apart and are all treated as intra-state. */
  businessStateMissing: boolean
}

const day = (col: string) => `date(${col}, '+330 minutes')`
const B2B = `(pa.gstin IS NOT NULL AND pa.gstin <> '')`
/** 1 when the customer's GSTIN is from another state than the business. ?1 = business state ('' when unknown). */
const INTER = `(${B2B} AND ?1 <> '' AND substr(pa.gstin, 1, 2) <> ?1)`

const zero = (rateBp: number, cessRateBp: number): RateRow => ({ rateBp, cessRateBp, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, cessPaise: 0 })

/** Splits the GST (tax - cess) of a line group: CGST/SGST halves within the state, all IGST across states. */
function split(row: RateRow, taxablePaise: number, gstPaise: number, cessPaise: number, inter: boolean, sign = 1): void {
  row.taxablePaise += sign * taxablePaise
  row.cessPaise += sign * cessPaise
  if (inter) row.igstPaise += sign * gstPaise
  else {
    const cgst = Math.floor(gstPaise / 2)
    row.cgstPaise += sign * cgst
    row.sgstPaise += sign * (gstPaise - cgst)
  }
}

interface LineAgg {
  rate: number
  cess_rate: number
  inter: number
  taxable: number
  gst: number
  cess: number
}

export async function gstSummary(db: StateReader, period: GstPeriod, ctx: { mode: GstMode; stateCode: string | null }): Promise<GstSummary> {
  const state = ctx.stateCode && /^\d{2}$/.test(ctx.stateCode) ? ctx.stateCode : ''
  const p = [state, period.fromDate, period.toDate] // ?1 state, ?2 from, ?3 to
  const sales = `invoice i JOIN invoice_line l ON l.invoice_id = i.id LEFT JOIN party pa ON pa.id = i.party_id
                 LEFT JOIN product pr ON pr.id = l.product_id
                 WHERE i.doc_type = 'tax_invoice' AND i.invoice_date BETWEEN ?2 AND ?3`
  // credit-note lines, each joined to the invoice line it reverses (for HSN and unit) and the invoice's customer
  const notes = `credit_note c JOIN invoice i ON i.id = c.invoice_id, json_each(c.lines) j
                 LEFT JOIN invoice_line il ON il.invoice_id = c.invoice_id AND il.line_no = json_extract(j.value, '$.invoiceLineNo')
                 LEFT JOIN party pa ON pa.id = i.party_id LEFT JOIN product pr ON pr.id = json_extract(j.value, '$.productId')
                 WHERE c.lines IS NOT NULL AND i.doc_type = 'tax_invoice' AND ${day('c.created_at')} BETWEEN ?2 AND ?3`
  const N = {
    rate: `COALESCE(json_extract(j.value, '$.taxRateBp'), il.tax_rate_bp, 0)`,
    cessRate: `COALESCE(json_extract(j.value, '$.cessRateBp'), il.cess_rate_bp, 0)`,
    tax: `COALESCE(json_extract(j.value, '$.taxPaise'), 0)`,
    cess: `COALESCE(json_extract(j.value, '$.cessPaise'), 0)`,
    total: `COALESCE(json_extract(j.value, '$.lineTotalPaise'), 0)`,
  }

  // ---- B2C: tax invoices with no customer GSTIN, by GST rate and cess rate (gross; their credit notes are listed apart)
  const b2cAgg = await db.getAll<LineAgg>(
    `SELECT l.tax_rate_bp AS rate, COALESCE(l.cess_rate_bp, 0) AS cess_rate, 0 AS inter,
            SUM(l.line_total_paise - l.tax_paise) AS taxable, SUM(l.tax_paise - COALESCE(l.cess_paise, 0)) AS gst, SUM(COALESCE(l.cess_paise, 0)) AS cess
     FROM ${sales} AND NOT ${B2B} GROUP BY 1, 2`,
    p,
  )
  const b2cMap = new Map<string, RateRow>()
  for (const a of b2cAgg) {
    const k = `${a.rate}/${a.cess_rate}`
    const row = b2cMap.get(k) ?? zero(Number(a.rate), Number(a.cess_rate))
    split(row, Number(a.taxable), Number(a.gst), Number(a.cess), false)
    b2cMap.set(k, row)
  }
  const [b2cCount] = await db.getAll<{ n: number }>(`SELECT COUNT(*) AS n FROM invoice i LEFT JOIN party pa ON pa.id = i.party_id WHERE i.doc_type = 'tax_invoice' AND i.invoice_date BETWEEN ?2 AND ?3 AND NOT ${B2B}`, p)

  // ---- B2B: one row per invoice and rate
  const b2bRaw = await db.getAll<LineAgg & { id: string; series: string; number: number; date: string; gstin: string; name: string | null; total: number }>(
    `SELECT i.id AS id, i.series AS series, i.number AS number, i.invoice_date AS date, pa.gstin AS gstin, pa.name AS name, i.total_paise AS total,
            l.tax_rate_bp AS rate, COALESCE(l.cess_rate_bp, 0) AS cess_rate, ${INTER} AS inter,
            SUM(l.line_total_paise - l.tax_paise) AS taxable, SUM(l.tax_paise - COALESCE(l.cess_paise, 0)) AS gst, SUM(COALESCE(l.cess_paise, 0)) AS cess
     FROM ${sales} AND ${B2B} GROUP BY i.id, l.tax_rate_bp, COALESCE(l.cess_rate_bp, 0) ORDER BY i.invoice_date, i.series, i.number, l.tax_rate_bp`,
    p,
  )
  const b2b: B2bRow[] = b2bRaw.map((r) => {
    const row: B2bRow = {
      ...zero(Number(r.rate), Number(r.cess_rate)),
      invoiceId: r.id,
      label: documentLabel(r.series, Number(r.number)),
      date: r.date,
      gstin: r.gstin,
      partyName: r.name ?? '',
      placeOfSupply: stateOfGstin(r.gstin) ?? state,
      invoiceValuePaise: Number(r.total),
    }
    split(row, Number(r.taxable), Number(r.gst), Number(r.cess), Number(r.inter) === 1)
    return row
  })

  // ---- credit notes against tax invoices: one row per note and rate
  const noteRaw = await db.getAll<LineAgg & { id: string; series: string; number: number; date: string; against_series: string; against_number: number; gstin: string | null; name: string | null; total: number }>(
    `SELECT c.id AS id, c.series AS series, c.number AS number, ${day('c.created_at')} AS date, i.series AS against_series, i.number AS against_number,
            pa.gstin AS gstin, pa.name AS name, c.total_paise AS total, ${N.rate} AS rate, ${N.cessRate} AS cess_rate, ${INTER} AS inter,
            SUM(${N.total} - ${N.tax}) AS taxable, SUM(${N.tax} - ${N.cess}) AS gst, SUM(${N.cess}) AS cess
     FROM ${notes} GROUP BY c.id, ${N.rate}, ${N.cessRate} ORDER BY date, c.series, c.number`,
    p,
  )
  const creditNotes: NoteRow[] = noteRaw.map((r) => {
    const row: NoteRow = {
      ...zero(Number(r.rate), Number(r.cess_rate)),
      noteId: r.id,
      label: documentLabel(r.series, Number(r.number)),
      date: r.date,
      againstLabel: documentLabel(r.against_series, Number(r.against_number)),
      gstin: r.gstin && r.gstin !== '' ? r.gstin : null,
      partyName: r.name,
      placeOfSupply: stateOfGstin(r.gstin) ?? state,
      noteValuePaise: Number(r.total),
    }
    split(row, Number(r.taxable), Number(r.gst), Number(r.cess), Number(r.inter) === 1)
    return row
  })

  // ---- HSN summary, net of returns
  const hsnSales = await db.getAll<LineAgg & { hsn: string | null; unit: string | null; qty: number; value: number; desc: string | null }>(
    `SELECT COALESCE(NULLIF(l.hsn, ''), '') AS hsn, ${baseUnitSql('pr')} AS unit, l.tax_rate_bp AS rate, COALESCE(l.cess_rate_bp, 0) AS cess_rate, ${INTER} AS inter,
            SUM(l.qty_milli) AS qty, SUM(l.line_total_paise) AS value,
            SUM(l.line_total_paise - l.tax_paise) AS taxable, SUM(l.tax_paise - COALESCE(l.cess_paise, 0)) AS gst, SUM(COALESCE(l.cess_paise, 0)) AS cess,
            NULL AS desc
     FROM ${sales} GROUP BY 1, 2, 3, 4, 5`,
    p,
  )
  const hsnBack = await db.getAll<LineAgg & { hsn: string | null; unit: string | null; qty: number; value: number }>(
    `SELECT COALESCE(NULLIF(il.hsn, ''), '') AS hsn, ${baseUnitSql('pr')} AS unit, ${N.rate} AS rate, ${N.cessRate} AS cess_rate, ${INTER} AS inter,
            SUM(json_extract(j.value, '$.qtyMilli')) AS qty, SUM(${N.total}) AS value,
            SUM(${N.total} - ${N.tax}) AS taxable, SUM(${N.tax} - ${N.cess}) AS gst, SUM(${N.cess}) AS cess
     FROM ${notes} GROUP BY 1, 2, 3, 4, 5`,
    p,
  )
  const hsnMap = new Map<string, HsnRow>()
  const hsnRow = (hsn: string, unit: string | null, rate: number, cessRate: number): HsnRow => {
    const key = `${hsn}|${unit ?? ''}|${rate}|${cessRate}`
    let r = hsnMap.get(key)
    if (!r) hsnMap.set(key, (r = { hsn, description: '', unit: unit ?? '', rateBp: rate, cessRateBp: cessRate, qtyMilli: 0, totalValuePaise: 0, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, cessPaise: 0 }))
    return r
  }
  for (const [rows, sign] of [[hsnSales, 1], [hsnBack, -1]] as const) {
    for (const a of rows) {
      const r = hsnRow(a.hsn ?? '', a.unit, Number(a.rate), Number(a.cess_rate))
      r.qtyMilli += sign * Number(a.qty)
      r.totalValuePaise += sign * Number(a.value)
      const t = zero(0, 0)
      split(t, Number(a.taxable), Number(a.gst), Number(a.cess), Number(a.inter) === 1, sign)
      r.taxablePaise += t.taxablePaise
      r.cgstPaise += t.cgstPaise
      r.sgstPaise += t.sgstPaise
      r.igstPaise += t.igstPaise
      r.cessPaise += t.cessPaise
    }
  }
  const allHsn = [...hsnMap.values()]
  const hsnCodes = [...new Set(allHsn.map((r) => r.hsn).filter(Boolean))]
  if (hsnCodes.length > 0) {
    // description: the tax rule that governs the code (longest prefix); empty when the device has no rule for it
    const rules = await db.getAll<{ hsn_prefix: string; description: string | null }>('SELECT hsn_prefix, description FROM tax_rule ORDER BY length(hsn_prefix) DESC, effective_from DESC')
    for (const row of allHsn) {
      const rule = rules.find((x) => row.hsn.startsWith(x.hsn_prefix))
      if (rule?.description) row.description = rule.description
    }
  }
  const hsnMissingRows = allHsn.filter((r) => r.hsn === '')
  const hsn = allHsn.filter((r) => r.hsn !== '').sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rateBp - b.rateBp || a.unit.localeCompare(b.unit))
  const [missingLines] = await db.getAll<{ n: number }>(`SELECT COUNT(*) AS n FROM ${sales} AND (l.hsn IS NULL OR l.hsn = '')`, p)

  // ---- not taxable: bills of supply (composition) and retail invoices (not GST registered), less their returns
  const nt = await db.getAll<{ t: DocType; bills: number; total: number }>(
    `SELECT i.doc_type AS t, COUNT(*) AS bills, SUM(i.total_paise) AS total FROM invoice i
     WHERE i.doc_type <> 'tax_invoice' AND i.invoice_date BETWEEN ?2 AND ?3 GROUP BY i.doc_type`,
    p,
  )
  const ntBack = await db.getAll<{ t: DocType; total: number }>(
    `SELECT i.doc_type AS t, SUM(c.total_paise) AS total FROM credit_note c JOIN invoice i ON i.id = c.invoice_id
     WHERE i.doc_type <> 'tax_invoice' AND ${day('c.created_at')} BETWEEN ?2 AND ?3 GROUP BY i.doc_type`,
    p,
  )
  const nonTaxable: NonTaxableRow[] = (['bill_of_supply', 'retail_invoice'] as const)
    .map((t) => {
      const sold = nt.find((x) => x.t === t)
      const back = ntBack.find((x) => x.t === t)
      const totalPaise = Number(sold?.total ?? 0)
      const returnsPaise = Number(back?.total ?? 0)
      return { docType: t, bills: Number(sold?.bills ?? 0), totalPaise, returnsPaise, netPaise: totalPaise - returnsPaise }
    })
    .filter((r) => r.bills > 0 || r.returnsPaise > 0)

  // ---- totals that reconcile to the bills
  const [taxInv] = await db.getAll<{ total: number | null; round: number | null }>(
    `SELECT SUM(i.total_paise) AS total, SUM(i.round_off_paise) AS round FROM invoice i WHERE i.doc_type = 'tax_invoice' AND i.invoice_date BETWEEN ?2 AND ?3`,
    p,
  )
  const [taxNotes] = await db.getAll<{ total: number | null }>(
    `SELECT SUM(c.total_paise) AS total FROM credit_note c JOIN invoice i ON i.id = c.invoice_id WHERE i.doc_type = 'tax_invoice' AND ${day('c.created_at')} BETWEEN ?2 AND ?3`,
    p,
  )
  const sum = (rows: RateRow[], f: (r: RateRow) => number) => rows.reduce((a, r) => a + f(r), 0)
  const b2cRows = [...b2cMap.values()].sort((a, b) => a.rateBp - b.rateBp || a.cessRateBp - b.cessRateBp)
  const gstOf = (r: RateRow) => r.cgstPaise + r.sgstPaise + r.igstPaise
  const taxableNet = sum(b2cRows, (r) => r.taxablePaise) + sum(b2b, (r) => r.taxablePaise) - sum(creditNotes, (r) => r.taxablePaise)
  const gstNet = sum(b2cRows, gstOf) + sum(b2b, gstOf) - sum(creditNotes, gstOf)
  const cessNet = sum(b2cRows, (r) => r.cessPaise) + sum(b2b, (r) => r.cessPaise) - sum(creditNotes, (r) => r.cessPaise)
  const nonTaxablePaise = nonTaxable.reduce((a, r) => a + r.netPaise, 0)
  const invoicesPaise = Number(taxInv?.total ?? 0) + nonTaxable.reduce((a, r) => a + r.totalPaise, 0)
  const creditNotesPaise = Number(taxNotes?.total ?? 0) + nonTaxable.reduce((a, r) => a + r.returnsPaise, 0)

  void hsnMissingRows
  return {
    period,
    mode: ctx.mode,
    businessState: state || null,
    b2c: b2cRows,
    b2b,
    creditNotes,
    hsn,
    hsnMissing: {
      lines: Number(missingLines?.n ?? 0),
      taxablePaise: hsnMissingRows.reduce((a, r) => a + r.taxablePaise, 0),
    },
    nonTaxable,
    totals: {
      invoicesPaise,
      creditNotesPaise,
      netPaise: invoicesPaise - creditNotesPaise,
      taxablePaise: taxableNet,
      gstPaise: gstNet,
      cessPaise: cessNet,
      roundOffPaise: Number(taxInv?.round ?? 0),
      nonTaxablePaise,
    },
    assumedIntraState: Number(b2cCount?.n ?? 0),
    businessStateMissing: state === '',
  }
}

/** First and last day (inclusive) of 'YYYY-MM'. */
export function monthPeriod(ym: string): GstPeriod {
  const [y, m] = ym.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return { fromDate: `${ym}-01`, toDate: `${ym}-${String(last).padStart(2, '0')}` }
}

/** Quarter 1..4 of an Indian financial year starting in April of `fyStartYear` (Q1 = Apr-Jun, Q4 = Jan-Mar). */
export function quarterPeriod(fyStartYear: number, quarter: 1 | 2 | 3 | 4): GstPeriod {
  const startMonth = [4, 7, 10, 1][quarter - 1]
  const y = quarter === 4 ? fyStartYear + 1 : fyStartYear
  const from = monthPeriod(`${y}-${String(startMonth).padStart(2, '0')}`)
  const to = monthPeriod(`${y}-${String(startMonth + 2).padStart(2, '0')}`)
  return { fromDate: from.fromDate, toDate: to.toDate }
}
