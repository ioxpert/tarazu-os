import type { SyncTx } from '../sync/oplog'
import { getState, setState } from './settings'

const IST_OFFSET_MS = 5.5 * 3600 * 1000

/** Calendar date in India (IST, no DST) as 'YYYY-MM-DD'. The JVM and server run in UTC; invoices are dated in IST. */
export function istDate(now: Date | number): string {
  const ms = typeof now === 'number' ? now : now.getTime()
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10)
}

/** Indian financial year of a 'YYYY-MM-DD' date: April..March, '2026-10-17' -> '2026-27', '2027-03-31' -> '2026-27'. */
export function financialYear(date: string): string {
  const y = Number(date.slice(0, 4))
  const m = Number(date.slice(5, 7))
  const start = m >= 4 ? y : y - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

/** First 8 hex chars of the device id, upper case: the device part of a series on a counter with no code. */
export function seriesPrefix(deviceId: string): string {
  return deviceId.replace(/-/g, '').slice(0, 8).toUpperCase()
}

/** What a series is built from: the counter code, or the device id on a counter set up before codes. */
export interface SeriesOwner {
  deviceId: string
  deviceCode?: string | null
}

/**
 * Stored series. With a code: 'A1-26-27', 'A1C-26-27' (credit note), 'A1P-26-27' (purchase), 'A1R-26-27' (return to the supplier), which keeps every document
 * number within the 16 characters GST allows (ADR 0020). Without one, the older 'A1B2C3D4-2026-27' form, so billing
 * never stops.
 */
function seriesFor(owner: SeriesOwner, fy: string, short: '' | 'C' | 'P' | 'R', long: '' | 'CN-' | 'PR-' | 'RT-'): string {
  return owner.deviceCode ? `${owner.deviceCode}${short}-${fy.slice(2)}` : `${seriesPrefix(owner.deviceId)}-${long}${fy}`
}

export const invoiceSeries = (owner: SeriesOwner, fy: string): string => seriesFor(owner, fy, '', '')
export const creditNoteSeries = (owner: SeriesOwner, fy: string): string => seriesFor(owner, fy, 'C', 'CN-')
export const purchaseSeries = (owner: SeriesOwner, fy: string): string => seriesFor(owner, fy, 'P', 'PR-')
export const purchaseReturnSeries = (owner: SeriesOwner, fy: string): string => seriesFor(owner, fy, 'R', 'RT-')

/**
 * Display label: 'A1-26-27' + 17 -> 'A1/26-27/17'. Older series keep the label they were issued with:
 * 'A1B2C3D4-CN-2026-27' -> 'A1B2C3D4/CN/2026-27/17'.
 */
export function documentLabel(series: string, number: number): string {
  const short = /^([A-Z]\d{1,2}[CPR]?)-(\d{2}-\d{2})$/.exec(series)
  if (short) return `${short[1]}/${short[2]}/${number}`
  const m = /^([0-9A-Z]{8})-(CN-|PR-|RT-)?(\d{4}-\d{2})$/.exec(series)
  if (!m) return `${series}/${number}`
  return `${m[1]}/${m[2] ? m[2].replace('-', '/') : ''}${m[3]}/${number}`
}

const seqKey = (series: string) => `seq:${series}`

/**
 * Hand out the next number of a series. MUST run inside the writing transaction (OpLogWriter.writeAllWith's `tx`):
 * the counter is read and incremented there, so a rolled-back write consumes nothing and numbers stay gapless.
 * device_state `seq:<series>` holds the NEXT number to hand out (absent = 1).
 */
export async function allocateNumber(tx: Pick<SyncTx, 'getAll' | 'execute'>, series: string): Promise<number> {
  const current = await getState(tx, seqKey(series))
  const next = current === null ? 1 : Number(current)
  if (!Number.isSafeInteger(next) || next < 1) throw new Error(`corrupt counter for ${series}`)
  await setState(tx, seqKey(series), String(next + 1))
  return next
}

/** The number the next allocate would return (display only, e.g. "Bill no. 18"). */
export async function peekNextNumber(db: Pick<SyncTx, 'getAll'>, series: string): Promise<number> {
  const current = await getState(db, seqKey(series))
  return current === null ? 1 : Number(current)
}
