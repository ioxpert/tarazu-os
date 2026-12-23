import { BillingError } from '../billing/errors'
import { mulDiv } from '../billing/money'
import { allocateNumber, documentLabel, financialYear, istDate, purchaseReturnSeries } from '../billing/numbering'
import { getJson, setJson, type StateReader } from '../billing/settings'
import { recordCashMovement } from '../billing/shift'
import type { components } from '../api/schema'
import type { Unit } from '../catalogue/types'
import { adjustStockBalance, khataEntryEffects } from '../sync/effects'
import { item, type OpLogWriter, type WriteItem } from '../sync/oplog'
import { uuidv7 } from '../sync/uuid7'

type StoredLine = components['schemas']['PurchaseLine']

export interface PurchaseBillLine {
  productId: string
  name: string
  localName: string | null
  /** The item's base unit, which quantities and costs here are in. */
  unit: Unit
  qtyMilli: number
  unitCostPaise: number
  lineTotalPaise: number
  returnedMilli: number
  leftMilli: number
}

export interface PurchaseBill {
  id: string
  label: string
  supplierId: string | null
  supplierName: string | null
  supplierRef: string | null
  receiptDate: string
  totalPaise: number
  lines: PurchaseBillLine[]
  returns: { id: string; label: string; returnDate: string; reason: string; totalPaise: number }[]
}

const linesOf = (raw: string | null): StoredLine[] => {
  try {
    return JSON.parse(raw ?? '[]') as StoredLine[]
  } catch {
    return []
  }
}

/** One item bought at one cost. What went back carries both, so it is matched to the line it came in on. */
const lineKey = (l: StoredLine) => `${l.productId}:${l.unitCostPaise}`

/** A purchase with what already went back. Lines of the same item at the same cost are shown as one. */
export async function loadPurchase(db: StateReader, receiptId: string): Promise<PurchaseBill | null> {
  const [r] = await db.getAll<{ series: string; number: number; supplier_id: string | null; supplier: string | null; supplier_ref: string | null; receipt_date: string; total_paise: number; lines: string | null }>(
    `SELECT r.series, r.number, r.supplier_id, p.name AS supplier, r.supplier_ref, r.receipt_date, r.total_paise, r.lines
     FROM purchase_receipt r LEFT JOIN party p ON p.id = r.supplier_id WHERE r.id = ?`,
    [receiptId],
  )
  if (!r) return null
  const returns = await db.getAll<{ id: string; series: string; number: number; return_date: string; reason: string; total_paise: number; lines: string | null }>(
    'SELECT id, series, number, return_date, reason, total_paise, lines FROM purchase_return WHERE receipt_id = ? ORDER BY created_at, number',
    [receiptId],
  )
  const returned = new Map<string, number>()
  for (const l of returns.flatMap((x) => linesOf(x.lines))) returned.set(lineKey(l), (returned.get(lineKey(l)) ?? 0) + Number(l.qtyMilli))
  const merged = new Map<string, StoredLine>()
  for (const l of linesOf(r.lines)) {
    const same = merged.get(lineKey(l))
    merged.set(lineKey(l), same ? { ...same, qtyMilli: same.qtyMilli + l.qtyMilli, lineTotalPaise: same.lineTotalPaise + l.lineTotalPaise } : l)
  }
  const products = await db.getAll<{ id: string; name: string; local_name: string | null; unit: string | null; uom: string | null }>(
    'SELECT id, name, local_name, unit, uom FROM product WHERE id IN (SELECT value FROM json_each(?))',
    [JSON.stringify([...merged.values()].map((l) => l.productId))],
  )
  const byId = new Map(products.map((p) => [p.id, p]))
  return {
    id: receiptId,
    label: documentLabel(r.series, Number(r.number)),
    supplierId: r.supplier_id,
    supplierName: r.supplier,
    supplierRef: r.supplier_ref,
    receiptDate: r.receipt_date,
    totalPaise: Number(r.total_paise),
    lines: [...merged].map(([key, l]) => {
      const p = byId.get(l.productId)
      const returnedMilli = returned.get(key) ?? 0
      return {
        productId: l.productId, name: p?.name ?? '', localName: p?.local_name ?? null, unit: baseUnit(p?.uom ?? null) ?? (p?.unit as Unit | null | undefined) ?? 'piece',
        qtyMilli: l.qtyMilli, unitCostPaise: l.unitCostPaise, lineTotalPaise: l.lineTotalPaise, returnedMilli, leftMilli: Math.max(0, l.qtyMilli - returnedMilli),
      }
    }),
    returns: returns.map((x) => ({ id: x.id, label: documentLabel(x.series, Number(x.number)), returnDate: x.return_date, reason: x.reason, totalPaise: Number(x.total_paise) })),
  }
}

function baseUnit(uom: string | null): Unit | null {
  try {
    return (JSON.parse(uom ?? '') as { base?: Unit }).base ?? null
  } catch {
    return null
  }
}

/** What `qtyMilli` more of a line is worth. Worked out on the running total, so returns in parts add up to the line. */
export function returnValue(l: PurchaseBillLine, qtyMilli: number): number {
  const upTo = (q: number) => (q >= l.qtyMilli ? l.lineTotalPaise : Math.min(l.lineTotalPaise, mulDiv(q, l.unitCostPaise, 1000)))
  return upTo(l.returnedMilli + qtyMilli) - upTo(l.returnedMilli)
}

export type SettleBy = 'khata' | 'cash' | 'upi'

export interface PurchaseReturnInput {
  /** Made when the screen opens; a double tap is one return. */
  requestId: string
  receiptId: string
  /** `index` into the lines of loadPurchase. */
  lines: { index: number; qtyMilli: number }[]
  /** khata = off what I owe the supplier; cash and upi = the supplier gave the money back. */
  settle: SettleBy
  approval: { approverUserId: string; reason: string }
  identity: { tenantId: string; storeId: string; deviceId: string; deviceCode?: string }
  actorUserId: string | null
  now: Date | number
}

export interface PurchaseReturnResult {
  returnId: string
  label: string
  totalPaise: number
  /** The supplier's khata afterwards: below zero = you owe them, above = they owe you. Null when nobody is named. */
  balanceAfterPaise: number | null
}

/**
 * "Send items back": in one transaction the return document (next number of this counter's R series), a stock movement
 * out per line, and what it was worth: off the supplier's khata, or money in. Works offline (ADR 0021).
 */
export async function commitPurchaseReturn(writer: OpLogWriter, input: PurchaseReturnInput): Promise<PurchaseReturnResult> {
  const reason = input.approval.reason.trim()
  if (!reason) throw new BillingError('reason_required')
  const approval = { approverUserId: input.approval.approverUserId, reason }
  const nowMs = new Date(input.now).getTime()
  const occurredAt = new Date(nowMs).toISOString()
  const returnDate = istDate(nowMs)
  const { tenantId, storeId, deviceId } = input.identity
  const { actorUserId } = input
  const key = `pret_req:${input.requestId}`
  let result: PurchaseReturnResult | null = null

  await writer.writeAllWith(async (tx) => {
    const done = await getJson<PurchaseReturnResult>(tx, key)
    if (done) {
      result = done
      return []
    }
    const bill = await loadPurchase(tx, input.receiptId)
    if (!bill) throw new BillingError('invoice_not_found')
    const asked = new Map<number, number>()
    for (const l of input.lines) {
      if (!bill.lines[l.index]) throw new BillingError('unknown_line')
      if (!Number.isSafeInteger(l.qtyMilli) || l.qtyMilli < 0) throw new BillingError('invalid_quantity')
      if (l.qtyMilli > 0) asked.set(l.index, (asked.get(l.index) ?? 0) + l.qtyMilli)
    }
    if (asked.size === 0) throw new BillingError('nothing_to_return')
    const lines: StoredLine[] = [...asked].map(([index, qtyMilli]) => {
      const l = bill.lines[index]
      if (qtyMilli > l.leftMilli) throw new BillingError('return_exceeds_received')
      return { productId: l.productId, qtyMilli, unitCostPaise: l.unitCostPaise, lineTotalPaise: returnValue(l, qtyMilli) }
    })
    const totalPaise = lines.reduce((a, l) => a + l.lineTotalPaise, 0)
    const partyId = bill.supplierId
    if (input.settle === 'khata' && partyId === null) throw new BillingError('supplier_needed')

    const series = purchaseReturnSeries(input.identity, financialYear(returnDate))
    const number = await allocateNumber(tx, series)
    const returnId = uuidv7(nowMs)
    const items: WriteItem[] = [
      item(
        {
          entityType: 'purchase_return', entityId: returnId, opType: 'create', actorUserId,
          payload: { series, number, receiptId: bill.id, supplierId: partyId, returnDate, reason, totalPaise, lines, approval },
        },
        [
          {
            sql: `INSERT OR REPLACE INTO purchase_return (id, tenant_id, store_id, device_id, series, number, receipt_id, supplier_id, return_date,
                    reason, total_paise, lines, hlc, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
            params: [returnId, tenantId, storeId, deviceId, series, number, bill.id, partyId, returnDate, reason, totalPaise, JSON.stringify(lines), occurredAt],
          },
        ],
      ),
      ...lines.map((l) =>
        item(
          {
            entityType: 'stock_movement', entityId: uuidv7(nowMs), opType: 'create', actorUserId,
            payload: { productId: l.productId, qtyMilli: -l.qtyMilli, reason: 'purchase_return', refType: 'purchase_return', refId: returnId, occurredAt },
          },
          [adjustStockBalance(tenantId, storeId, l.productId, -l.qtyMilli)],
        ),
      ),
    ]
    const onKhata = input.settle === 'khata' ? totalPaise : 0
    if (onKhata > 0 && partyId) {
      const id = uuidv7(nowMs)
      const entry = { partyId, direction: 'debit' as const, amountPaise: onKhata, refType: 'purchase_return', refId: returnId, occurredAt }
      items.push(item({ entityType: 'khata_entry', entityId: id, opType: 'create', actorUserId, payload: entry }, khataEntryEffects({ ...entry, id, tenantId, storeId, note: null })))
    } else if (totalPaise > 0 && input.settle !== 'khata') {
      const id = uuidv7(nowMs)
      items.push(
        item(
          {
            entityType: 'payment', entityId: id, opType: 'create', actorUserId,
            payload: { partyId, invoiceId: null, direction: 'in', mode: input.settle, amountPaise: totalPaise, purchaseReturnId: returnId, occurredAt },
          },
          [
            {
              sql: `INSERT OR REPLACE INTO payment (id, tenant_id, store_id, party_id, invoice_id, direction, mode, amount_paise, reference, purchase_return_id, occurred_at)
                    VALUES (?, ?, ?, ?, NULL, 'in', ?, ?, NULL, ?, ?)`,
              params: [id, tenantId, storeId, partyId, input.settle, totalPaise, returnId, occurredAt],
            },
          ],
        ),
      )
      if (input.settle === 'cash') await recordCashMovement(tx, 'in', totalPaise)
    }
    const [bal] = partyId ? await tx.getAll<{ b: number | null }>('SELECT balance_paise AS b FROM khata_balance WHERE party_id = ?', [partyId]) : []
    result = { returnId, label: documentLabel(series, number), totalPaise, balanceAfterPaise: partyId ? Number(bal?.b ?? 0) + onKhata : null }
    await setJson(tx, key, result)
    return items
  })
  if (result === null) throw new Error('commitPurchaseReturn wrote nothing')
  return result
}
