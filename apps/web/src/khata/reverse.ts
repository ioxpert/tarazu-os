import { BillingError } from '../billing/errors'
import { getJson, setJson } from '../billing/settings'
import { currentShift, recordCashMovement } from '../billing/shift'
import { khataEntryEffects } from '../sync/effects'
import { item, type OpLogWriter, type SyncTx, type WriteItem } from '../sync/oplog'
import { uuidv7 } from '../sync/uuid7'
import type { KhataScope } from './collect'
import { REVERSIBLE } from './ledger'

export interface ReverseInput {
  /** Made when the dialog opens; a double tap cancels once. */
  requestId: string
  entryId: string
  approval: { approverUserId: string; reason: string }
  identity: KhataScope
  actorUserId: string | null
  now: Date | number
}

interface EntryRow {
  party_id: string
  direction: 'debit' | 'credit'
  amount_paise: number
  ref_type: string | null
  ref_id: string | null
  taken: number
}
interface PaymentRow {
  party_id: string | null
  direction: 'in' | 'out'
  mode: 'cash' | 'upi' | 'card' | 'bank_transfer' | 'cheque' | 'other'
  amount_paise: number
  occurred_at: string
}

/** Was this payment's cash counted in the shift open here now? Only then does cancelling it change the drawer. */
async function countedInOpenShift(tx: SyncTx, paymentId: string, p: PaymentRow): Promise<boolean> {
  if (p.mode !== 'cash') return false
  const shift = await currentShift(tx)
  if (!shift || p.occurred_at < shift.openedAt) return false
  // only the counter that took a payment remembers the request that made it
  const [mine] = await tx.getAll("SELECT id FROM device_state WHERE (id LIKE 'coll_req:%' OR id LIKE 'sup_req:%') AND json_extract(value, '$.paymentId') = ?", [paymentId])
  return mine !== undefined
}

/**
 * "This was a mistake": cancels a payment or an earlier balance typed in wrongly, with the exact opposite entry (and
 * opposite payment) in one transaction. Nothing is edited: both lines stay on the statement (ADR 0021).
 */
export async function reverseKhataEntry(writer: OpLogWriter, input: ReverseInput): Promise<{ balanceAfterPaise: number }> {
  const reason = input.approval.reason.trim()
  if (!reason) throw new BillingError('reason_required')
  const approval = { approverUserId: input.approval.approverUserId, reason }
  const nowMs = new Date(input.now).getTime()
  const occurredAt = new Date(nowMs).toISOString()
  const { tenantId, storeId } = input.identity
  const { actorUserId, entryId } = input
  const key = `rev_req:${input.requestId}`
  let result: { balanceAfterPaise: number } | null = null

  await writer.writeAllWith(async (tx) => {
    const done = await getJson<{ balanceAfterPaise: number }>(tx, key)
    if (done) {
      result = done
      return []
    }
    const [e] = await tx.getAll<EntryRow>(
      `SELECT party_id, direction, amount_paise, ref_type, ref_id, (SELECT count(*) FROM khata_entry r WHERE r.reverses_id = khata_entry.id) AS taken
       FROM khata_entry WHERE id = ?`,
      [entryId],
    )
    if (!e || !REVERSIBLE.includes(e.ref_type ?? '')) throw new BillingError('cannot_cancel')
    if (Number(e.taken) > 0) throw new BillingError('already_cancelled')
    const items: WriteItem[] = []
    if (e.ref_type === 'payment') {
      const [p] = await tx.getAll<PaymentRow>('SELECT party_id, direction, mode, amount_paise, occurred_at FROM payment WHERE id = ?', [e.ref_id])
      if (!p || !e.ref_id) throw new BillingError('cannot_cancel')
      const id = uuidv7(nowMs)
      const direction = p.direction === 'in' ? 'out' : 'in'
      const amountPaise = Number(p.amount_paise)
      items.push(
        item(
          {
            entityType: 'payment', entityId: id, opType: 'create', actorUserId,
            payload: { partyId: p.party_id, invoiceId: null, direction, mode: p.mode, amountPaise, reversesId: e.ref_id, approval, occurredAt },
          },
          [
            {
              sql: `INSERT OR REPLACE INTO payment (id, tenant_id, store_id, party_id, invoice_id, direction, mode, amount_paise, reference, reverses_id, occurred_at)
                    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?)`,
              params: [id, tenantId, storeId, p.party_id, direction, p.mode, amountPaise, e.ref_id, occurredAt],
            },
          ],
        ),
      )
      if (await countedInOpenShift(tx, e.ref_id, p)) await recordCashMovement(tx, direction, amountPaise)
    }
    const id = uuidv7(nowMs)
    const direction = e.direction === 'debit' ? 'credit' : 'debit'
    const amountPaise = Number(e.amount_paise)
    items.push(
      item(
        {
          entityType: 'khata_entry', entityId: id, opType: 'create', actorUserId,
          payload: { partyId: e.party_id, direction, amountPaise, refType: 'reversal', refId: entryId, note: reason, reversesId: entryId, approval, occurredAt },
        },
        khataEntryEffects({ id, tenantId, storeId, partyId: e.party_id, direction, amountPaise, refType: 'reversal', refId: entryId, note: reason, reversesId: entryId, occurredAt }),
      ),
    )
    const [bal] = await tx.getAll<{ b: number | null }>('SELECT balance_paise AS b FROM khata_balance WHERE party_id = ?', [e.party_id])
    result = { balanceAfterPaise: Number(bal?.b ?? 0) + (direction === 'debit' ? amountPaise : -amountPaise) }
    await setJson(tx, key, result)
    return items
  })
  if (result === null) throw new Error('reverseKhataEntry wrote nothing')
  return result
}
