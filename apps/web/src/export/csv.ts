/** One CSV cell. A text value that starts with = + - @ is prefixed with ' so a spreadsheet never runs it as a formula. */
export function csvCell(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? '' : String(v)
  const safe = /^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export type Cell = string | number | null

/** Rows as CSV text with CRLF line ends. `bom` adds the UTF-8 byte order mark so Excel reads Hindi names correctly. */
export function toCsv(rows: readonly (readonly Cell[])[], bom = true): string {
  return (bom ? '﻿' : '') + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
