import { priceCart } from '../billing/calc'
import { commitSale } from '../billing/commit'
import { istDate } from '../billing/numbering'
import { cartLineFromItem } from '../billing/pricing'
import { getState, loadProfile, setState } from '../billing/settings'
import { openShift } from '../billing/shift'
import { loadTaxRules } from '../billing/tax'
import type { TenderMode } from '../billing/types'
import { loadCatalogue } from '../catalogue/repo'
import type { CatalogueItem } from '../catalogue/types'
import { collectPayment, recordPreviousBalance } from '../khata/collect'
import { commitPurchase } from '../purchase/commit'
import { createSupplier } from '../purchase/supplier'
import type { OpLogWriter } from '../sync/oplog'
import type { LocalDb } from '../sync/schemaDb'
import { createParty } from '../ui/parties'

/** DEV ONLY: fills this device with a fortnight of made-up trade through the same write paths the screens use. */
export const KEY_DEMO = 'demo_data'
const DAYS = 14
const DAY_MS = 86_400_000

/** All names and numbers are invented. */
const CUSTOMERS = ['Ramesh Kumar', 'Sunita Sharma', 'Harpreet Singh', 'Mohammed Irfan', 'Lakshmi Iyer', 'Vikram Patel', 'Geeta Devi', 'Anil Gupta']
const SUPPLIERS = ['Agarwal Traders (demo)', 'City Wholesale (demo)']

export interface DemoScope {
  tenantId: string
  storeId: string
  deviceId: string
  actorUserId: string | null
}

export interface DemoSummary {
  items: number
  customers: number
  bills: number
}

/** Small seeded generator (mulberry32), so every demo machine shows the same shop. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Returns null when this device already has demo data. Needs a catalogue (starter pack or own items). */
export async function seedDemoData(
  writer: OpLogWriter,
  db: LocalDb,
  scope: DemoScope,
  opts: { now?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<DemoSummary | null> {
  if ((await getState(db, KEY_DEMO)) !== null) return null
  const now = opts.now ?? Date.now()
  const identity = { tenantId: scope.tenantId, storeId: scope.storeId, deviceId: scope.deviceId }
  const { actorUserId } = scope
  const rnd = random(42)
  const int = (min: number, max: number) => min + Math.floor(rnd() * (max - min + 1))
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]

  const priced = (await loadCatalogue(db, { storeId: scope.storeId })).filter((i) => {
    const p = i.retailPaise ?? i.mrpPaise
    return p !== null && p > 0 && p <= 60_000
  })
  if (priced.length === 0) throw new Error('No items to sell: pick a starter pack first')
  // a counter sells a few dozen items again and again, spread over the whole shelf
  const step = Math.max(1, Math.floor(priced.length / 40))
  const shelf = priced.filter((_, i) => i % step === 0).slice(0, 40)

  // past bills need an owner's approval, or the server flags every one for review
  const [owner] = await db.getAll<{ id: string }>('SELECT id FROM approver LIMIT 1')
  if (!owner) throw new Error('No owner PIN on this device. Start with ./scripts/demo.sh, reload this page and try again.')

  const profile = await loadProfile(db)
  const rules = await loadTaxRules(db)

  // phones differ per device: a second demo device on the same shop must not look like duplicate customers
  const block = String(parseInt(scope.deviceId.slice(0, 6), 16) % 100_000).padStart(5, '0')
  const customers = []
  for (const [i, name] of CUSTOMERS.entries()) {
    customers.push(await createParty(writer, { tenantId: scope.tenantId, actorUserId }, name, `900${block}${String(i).padStart(2, '0')}`))
  }
  const suppliers = []
  for (const name of SUPPLIERS) suppliers.push(await createSupplier(writer, { tenantId: scope.tenantId, actorUserId }, name, null))

  // one customer brings an old balance over from the paper khata
  await recordPreviousBalance(writer, { requestId: 'demo-opening', partyId: customers[0].id, amountPaise: 150_000, identity, actorUserId, now: now - DAYS * DAY_MS })

  // enough stock came in before the first sale that nothing goes below zero
  const cost = (i: CatalogueItem) => Math.round((i.retailPaise ?? i.mrpPaise!) * 0.85)
  for (const [s, supplier] of suppliers.entries()) {
    const lines = shelf.flatMap((item, i) => (i % suppliers.length === s ? [{ productId: item.id, qtyMilli: int(100, 160) * 1000, unitCostPaise: cost(item) }] : []))
    if (lines.length === 0) continue
    const total = lines.reduce((a, l) => a + Math.round((l.qtyMilli * l.unitCostPaise) / 1000), 0)
    await commitPurchase(writer, db, {
      requestId: `demo-purchase-${s}`,
      supplier,
      supplierRef: `DEMO-${101 + s}`,
      lines,
      // the first supplier is part paid, so there is a payable to show
      payments: [{ mode: 'bank_transfer', amountPaise: s === 0 ? Math.floor(total / 200) * 100 : total }],
      identity,
      actorUserId,
      now: now - DAYS * DAY_MS,
    })
  }

  let bills = 0
  for (let daysAgo = DAYS - 1; daysAgo >= 0; daysAgo--) {
    // today's cash goes into an open shift
    if (daysAgo === 0) await openShift(writer, { openingCashPaise: 100_000, identity, actorUserId, now: now - 60_000 })
    const count = int(5, 11)
    for (let n = 0; n < count; n++) {
      // 10:00-20:00 IST on past days; today's bills sit in the last few minutes so none is in the future
      const at = daysAgo === 0 ? now - (count - n) * 4000 : Date.parse(`${istDate(now - daysAgo * DAY_MS)}T10:00:00+05:30`) + Math.floor(((n + rnd()) / count) * 10 * 3600_000)
      const onDate = istDate(at)
      const chosen = new Set<CatalogueItem>()
      for (let k = int(1, 4); k > 0; k--) chosen.add(pick(shelf))
      const lines = [...chosen].map((item) =>
        cartLineFromItem(item, { qtyMilli: item.loose ? int(1, 4) * 500 : int(1, 3) * 1000, rules, gstMode: profile.gstMode, onDate })!,
      )
      const bill = priceCart({ lines, billDiscount: null }, { gstMode: profile.gstMode, rounding: profile.rounding, rules, onDate })

      const roll = rnd()
      const mode: TenderMode = roll < 0.55 ? 'cash' : roll < 0.85 ? 'upi' : 'credit'
      const party = mode === 'credit' || rnd() < 0.2 ? pick(customers) : null
      await commitSale(writer, db, {
        requestId: `demo-sale-${daysAgo}-${n}`,
        bill,
        lines,
        party,
        tenders: [{ mode, amountPaise: bill.totalPaise }],
        profile,
        identity,
        actorUserId,
        now: at,
        approval: onDate < istDate(now) ? { approverUserId: owner.id, reason: 'Demo history' } : null,
      })
      bills++
    }
    // some customers come back to clear part of what they owe
    if (daysAgo % 4 === 1) {
      await collectPayment(writer, { requestId: `demo-collect-${daysAgo}`, partyId: customers[0].id, amountPaise: 30_000, mode: 'cash', identity, actorUserId, now: now - daysAgo * DAY_MS })
    }
    opts.onProgress?.(DAYS - daysAgo, DAYS)
  }

  await setState(db, KEY_DEMO, new Date(now).toISOString())
  return { items: shelf.length, customers: customers.length, bills }
}
