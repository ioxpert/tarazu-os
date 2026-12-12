import type { LocalDb } from '../sync/schemaDb'
import { toCsv } from './csv'
import { DATASETS, readDataset } from './datasets'
import { makeXlsx } from './xlsx'
import { makeZip } from './zip'

const utf8 = new TextEncoder()
export interface Bundle {
  bytes: Uint8Array
  /** Data rows over all sheets (headers not counted). */
  rowCount: number
  counts: Record<string, number>
}

async function readAll(db: LocalDb, only?: readonly string[]) {
  const sets = DATASETS.filter((d) => !only || only.includes(d.id))
  const out: { id: string; rows: Awaited<ReturnType<typeof readDataset>>['rows']; count: number }[] = []
  for (const ds of sets) out.push({ id: ds.id, ...(await readDataset(db, ds)) })
  return out
}

/** One CSV per dataset in a zip. */
export async function csvBundle(db: LocalDb, only?: readonly string[]): Promise<Bundle> {
  const all = await readAll(db, only)
  return {
    bytes: makeZip(all.map((d) => ({ name: `${d.id}.csv`, data: utf8.encode(toCsv(d.rows)) }))),
    rowCount: all.reduce((a, d) => a + d.count, 0),
    counts: Object.fromEntries(all.map((d) => [d.id, d.count])),
  }
}

/** One workbook, one sheet per dataset. */
export async function excelBundle(db: LocalDb, only?: readonly string[]): Promise<Bundle> {
  const all = await readAll(db, only)
  return {
    bytes: makeXlsx(all.map((d) => ({ name: d.id.replace(/_/g, ' '), rows: d.rows }))),
    rowCount: all.reduce((a, d) => a + d.count, 0),
    counts: Object.fromEntries(all.map((d) => [d.id, d.count])),
  }
}
