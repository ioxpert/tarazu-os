import { adjustKhataBalance, adjustStockBalance } from './effects'
import type { SyncTx } from './oplog'

/**
 * Corrections to what THIS phone shows, after the server settled a refused entry. Nothing else would correct it: the
 * phone's own rows are written optimistically at the counter. The books on the server are never touched from here.
 */

const run = async (tx: SyncTx, e: { sql: string; params?: unknown[] }) => tx.execute(e.sql, e.params)

async function removeKhata(tx: SyncTx, where: string, params: unknown[]): Promise<void> {
  const rows = await tx.getAll<{ id: string; tenant_id: string; party_id: string; direction: string; amount_paise: number }>(
    `SELECT id, tenant_id, party_id, direction, amount_paise FROM khata_entry WHERE ${where}`,
    params,
  )
  for (const k of rows) {
    await removeKhata(tx, 'reverses_id = ?', [k.id]) // nothing left to cancel
    await run(tx, adjustKhataBalance(k.tenant_id, k.party_id, k.direction === 'debit' ? -Number(k.amount_paise) : Number(k.amount_paise)))
    await tx.execute('DELETE FROM khata_entry WHERE id = ?', [k.id])
  }
}

async function removeLines(tx: SyncTx, table: string, id: string, sign: 1 | -1): Promise<void> {
  const [doc] = await tx.getAll<{ tenant_id: string; store_id: string; lines: string | null }>(`SELECT tenant_id, store_id, lines FROM ${table} WHERE id = ?`, [id])
  if (!doc) return
  let lines: { productId: string; qtyMilli: number }[] = []
  try {
    lines = JSON.parse(doc.lines ?? '[]') as typeof lines
  } catch {
    // unreadable lines: the document still goes, its stock cannot be worked out
  }
  for (const l of lines) await run(tx, adjustStockBalance(doc.tenant_id, doc.store_id, l.productId, sign * Number(l.qtyMilli)))
  await removeKhata(tx, 'ref_type = ? AND ref_id = ?', [table, id])
  await tx.execute(`DELETE FROM ${table} WHERE id = ?`, [id])
}

/**
 * Takes a document that was left out of the books, and what belongs to it, out of this phone's totals. The till's cash
 * count stays: the money did change hands. Does nothing when the document is not (or no longer) here.
 */
export async function removeLocalDocument(tx: SyncTx, entityType: string, entityId: string): Promise<void> {
  switch (entityType) {
    case 'invoice': {
      const [inv] = await tx.getAll<{ tenant_id: string; store_id: string }>('SELECT tenant_id, store_id FROM invoice WHERE id = ?', [entityId])
      if (!inv) return
      for (const n of await tx.getAll<{ id: string }>('SELECT id FROM credit_note WHERE invoice_id = ?', [entityId])) await removeLocalDocument(tx, 'credit_note', n.id)
      for (const l of await tx.getAll<{ product_id: string; qty_milli: number }>('SELECT product_id, qty_milli FROM invoice_line WHERE invoice_id = ?', [entityId])) {
        await run(tx, adjustStockBalance(inv.tenant_id, inv.store_id, l.product_id, Number(l.qty_milli)))
      }
      await removeKhata(tx, "ref_type = 'invoice' AND ref_id = ?", [entityId])
      await tx.execute('DELETE FROM payment WHERE invoice_id = ?', [entityId])
      await tx.execute('DELETE FROM invoice_line WHERE invoice_id = ?', [entityId])
      await tx.execute('DELETE FROM invoice WHERE id = ?', [entityId])
      return
    }
    case 'credit_note':
      return removeLines(tx, 'credit_note', entityId, -1)
    case 'purchase_receipt':
      for (const r of await tx.getAll<{ id: string }>('SELECT id FROM purchase_return WHERE receipt_id = ?', [entityId])) await removeLocalDocument(tx, 'purchase_return', r.id)
      return removeLines(tx, 'purchase_receipt', entityId, -1)
    case 'purchase_return':
      await tx.execute('DELETE FROM payment WHERE purchase_return_id = ?', [entityId])
      return removeLines(tx, 'purchase_return', entityId, 1)
    case 'payment':
      await removeKhata(tx, "ref_type = 'payment' AND ref_id = ?", [entityId])
      await tx.execute('DELETE FROM payment WHERE id = ? OR reverses_id = ?', [entityId, entityId])
      return
    case 'khata_entry':
      return removeKhata(tx, 'id = ?', [entityId])
  }
}

/** A new number sent for a refused document, kept until the server is known to have taken or refused it. */
export interface PendingNumber {
  entityType: 'invoice' | 'credit_note' | 'purchase_receipt' | 'purchase_return'
  entityId: string
  series: string
  number: number
}

export const renumberKey = (operationId: string): string => `renumber:${operationId}`

/** The number a document has in the books: show it here. */
export async function showNumber(tx: SyncTx, d: { entityType: string; entityId: string; series: string; number: number }): Promise<void> {
  if (!['invoice', 'credit_note', 'purchase_receipt', 'purchase_return'].includes(d.entityType)) return
  await tx.execute(`UPDATE ${d.entityType} SET series = ?, number = ? WHERE id = ?`, [d.series, d.number, d.entityId])
}
