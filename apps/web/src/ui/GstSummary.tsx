import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { saveFile } from '../export/save'
import { downloadCsv, GST_CSVS, gstCsv, gstWorkbook, type GstCsv } from '../gst/export'
import { placeOfSupply } from '../gst/states'
import { gstSummary, monthPeriod, quarterPeriod, type GstPeriod, type GstSummary, type RateRow } from '../gst/summary'
import { formatQtyNumber, formatRupees } from '../lib/numfmt'
import { useApp } from './app'
import { Banner, Button, Header, Screen } from './components'

type Kind = 'month' | 'quarter'
const money = (p: number) => formatRupees(p, { paise: 'always' })
const pct = (bp: number) => `${(bp / 100).toFixed(2).replace(/\.00$/, '')}%`
const istNow = () => new Date(Date.now() + 330 * 60_000)
/** Indian financial year (starts in April) that contains the date. */
const fyOf = (d: Date) => (d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1)

function RateTable({ rows, testId }: { rows: RateRow[]; testId: string }) {
  const { t } = useTranslation()
  if (rows.length === 0) return <p className="muted">{t('gst.none')}</p>
  return (
    <ul className="list" data-testid={testId}>
      {rows.map((r, i) => (
        <li key={i} className="row" style={{ alignItems: 'flex-start' }}>
          <span className="row-main" style={{ display: 'flex', flexDirection: 'column' }}>
            <span className="row-title">{pct(r.rateBp)}{r.cessRateBp > 0 ? ` + ${pct(r.cessRateBp)} ${t('gst.cess')}` : ''}</span>
            <span className="muted">
              {r.igstPaise !== 0 ? `${t('gst.igst')} ${money(r.igstPaise)}` : `${t('gst.cgst')} ${money(r.cgstPaise)} · ${t('gst.sgst')} ${money(r.sgstPaise)}`}
              {r.cessPaise !== 0 ? ` · ${t('gst.cess')} ${money(r.cessPaise)}` : ''}
            </span>
          </span>
          <strong className="num">{money(r.taxablePaise)}</strong>
        </li>
      ))}
    </ul>
  )
}

/** GST summary for the accountant: B2C, B2B, credit notes, HSN and not-taxable sales for a month or quarter, with CSV files for the return. */
export default function GstSummaryScreen() {
  const { t } = useTranslation()
  const app = useApp()
  const now = istNow()
  const [kind, setKind] = useState<Kind>('month')
  const [month, setMonth] = useState(now.toISOString().slice(0, 7))
  const [fy, setFy] = useState(fyOf(now))
  const [quarter, setQuarter] = useState<1 | 2 | 3 | 4>(() => (([4, 1, 2, 3][Math.floor(now.getUTCMonth() / 3)]) as 1 | 2 | 3 | 4))
  const [sum, setSum] = useState<GstSummary | null>(null)

  const period = useMemo<GstPeriod | null>(() => {
    if (kind === 'quarter') return quarterPeriod(fy, quarter)
    return /^\d{4}-\d{2}$/.test(month) ? monthPeriod(month) : null
  }, [kind, month, fy, quarter])

  const { db, profile } = app
  useEffect(() => {
    if (!db || !period) return
    let live = true
    void gstSummary(db, period, { mode: profile.gstMode, stateCode: profile.stateCode }).then((s) => live && setSum(s))
    return () => {
      live = false
    }
  }, [db, period, profile.gstMode, profile.stateCode])

  const composition = profile.gstMode === 'composition'
  const tot = sum?.totals

  return (
    <Screen testId="gst-screen">
      <Header title={t('gst.title')} />
      <div className="screen-body">
        <div className="chips" role="group" aria-label={t('reports.range')}>
          {(['month', 'quarter'] as const).map((k) => (
            <button key={k} type="button" className="chip" aria-pressed={kind === k} onClick={() => setKind(k)} data-testid={`gst-kind-${k}`}>{t(`gst.kind.${k}`)}</button>
          ))}
        </div>
        {kind === 'month' ? (
          <input className="input" type="month" aria-label={t('gst.kind.month')} value={month} onChange={(e) => setMonth(e.target.value)} data-testid="gst-month" />
        ) : (
          <div className="tender-row">
            <select className="input" aria-label={t('gst.fy')} value={fy} onChange={(e) => setFy(Number(e.target.value))} data-testid="gst-fy">
              {[fyOf(now) - 2, fyOf(now) - 1, fyOf(now)].map((y) => <option key={y} value={y}>{`${y}-${String((y + 1) % 100).padStart(2, '0')}`}</option>)}
            </select>
            <select className="input" aria-label={t('gst.quarter')} value={quarter} onChange={(e) => setQuarter(Number(e.target.value) as 1 | 2 | 3 | 4)} data-testid="gst-quarter">
              {[1, 2, 3, 4].map((q) => <option key={q} value={q}>{t(`gst.q${q}`)}</option>)}
            </select>
          </div>
        )}
        {!period && <p className="muted">{t('gst.pickMonth')}</p>}
        {sum && tot && (
          <>
            {sum.businessStateMissing && !composition && <Banner kind="warning">{t('gst.stateMissing')}</Banner>}
            {sum.hsnMissing.lines > 0 && !composition && <Banner kind="warning">{t('gst.hsnMissing', { count: sum.hsnMissing.lines })}</Banner>}
            <section className="field" data-testid="gst-totals">
              <div className="row"><span className="row-main">{t('gst.net')}</span><strong className="num" data-testid="gst-net">{money(tot.netPaise)}</strong></div>
              {!composition && (
                <>
                  <div className="row"><span className="row-main muted">{t('gst.taxable')}</span><span className="num" data-testid="gst-taxable">{money(tot.taxablePaise)}</span></div>
                  <div className="row"><span className="row-main muted">{t('gst.gst')}</span><span className="num" data-testid="gst-gst">{money(tot.gstPaise)}</span></div>
                  {tot.cessPaise !== 0 && <div className="row"><span className="row-main muted">{t('gst.cess')}</span><span className="num" data-testid="gst-cess">{money(tot.cessPaise)}</span></div>}
                </>
              )}
              {tot.nonTaxablePaise !== 0 && <div className="row"><span className="row-main muted">{t('gst.nonTaxable')}</span><span className="num">{money(tot.nonTaxablePaise)}</span></div>}
              {tot.roundOffPaise !== 0 && <div className="row"><span className="row-main muted">{t('gst.roundOff')}</span><span className="num">{money(tot.roundOffPaise)}</span></div>}
              {tot.creditNotesPaise > 0 && <div className="row"><span className="row-main muted">{t('gst.returnsNetted', { amount: money(tot.creditNotesPaise) })}</span></div>}
            </section>

            {!composition && (
              <>
                <h2 className="row-title">{t('gst.b2c')}</h2>
                {sum.assumedIntraState > 0 && <p className="muted">{t('gst.assumed', { count: sum.assumedIntraState, state: placeOfSupply(sum.businessState) })}</p>}
                <RateTable rows={sum.b2c} testId="gst-b2c" />

                <h2 className="row-title">{t('gst.b2b')}</h2>
                {sum.b2b.length === 0 ? <p className="muted">{t('gst.none')}</p> : (
                  <ul className="list" data-testid="gst-b2b">
                    {sum.b2b.map((r, i) => (
                      <li key={i} className="row" style={{ alignItems: 'flex-start' }}>
                        <span className="row-main" style={{ display: 'flex', flexDirection: 'column' }}>
                          <span className="row-title">{r.label} · {r.partyName}</span>
                          <span className="muted">{r.gstin} · {placeOfSupply(r.placeOfSupply)} · {pct(r.rateBp)}</span>
                          <span className="muted">
                            {r.igstPaise !== 0 ? `${t('gst.igst')} ${money(r.igstPaise)}` : `${t('gst.cgst')} ${money(r.cgstPaise)} · ${t('gst.sgst')} ${money(r.sgstPaise)}`}
                            {r.cessPaise !== 0 ? ` · ${t('gst.cess')} ${money(r.cessPaise)}` : ''}
                          </span>
                        </span>
                        <strong className="num">{money(r.taxablePaise)}</strong>
                      </li>
                    ))}
                  </ul>
                )}

                {sum.creditNotes.length > 0 && (
                  <>
                    <h2 className="row-title">{t('gst.notes')}</h2>
                    <ul className="list" data-testid="gst-notes">
                      {sum.creditNotes.map((r, i) => (
                        <li key={i} className="row">
                          <span className="row-main" style={{ display: 'flex', flexDirection: 'column' }}>
                            <span className="row-title">{r.label} · {t('gst.against', { invoice: r.againstLabel })}</span>
                            <span className="muted">{pct(r.rateBp)}{r.gstin ? ` · ${r.gstin}` : ''}</span>
                          </span>
                          <strong className="num">−{money(r.taxablePaise)}</strong>
                        </li>
                      ))}
                    </ul>
                  </>
                )}

                <h2 className="row-title">{t('gst.hsn')}</h2>
                {sum.hsn.length === 0 ? <p className="muted">{t('gst.none')}</p> : (
                  <ul className="list" data-testid="gst-hsn">
                    {sum.hsn.map((r, i) => (
                      <li key={i} className="row">
                        <span className="row-main" style={{ display: 'flex', flexDirection: 'column' }}>
                          <span className="row-title">{r.hsn}{r.description ? ` · ${r.description}` : ''}</span>
                          <span className="muted">{formatQtyNumber(r.qtyMilli)} {r.unit} · {pct(r.rateBp)}</span>
                        </span>
                        <strong className="num">{money(r.taxablePaise)}</strong>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}

            {sum.nonTaxable.length > 0 && (
              <>
                <h2 className="row-title">{t('gst.nonTaxable')}</h2>
                <ul className="list" data-testid="gst-nontaxable">
                  {sum.nonTaxable.map((r) => (
                    <li key={r.docType} className="row">
                      <span className="row-main">{t(`gst.doc.${r.docType}`)} · {t('reports.bills', { count: r.bills })}</span>
                      <strong className="num">{money(r.netPaise)}</strong>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {!composition && (
              <div data-testid="gst-export" style={{ display: 'grid', gap: 8 }}>
                {GST_CSVS.map((k: GstCsv) => (
                  <button key={k} type="button" className="btn" onClick={() => downloadCsv(`gstr1-${k}-${period?.fromDate.slice(0, 7)}.csv`, gstCsv(k, sum))} data-testid={`gst-csv-${k}`}>{t(`gst.csv.${k}`)}</button>
                ))}
                <Button onClick={() => void saveFile(`gstr1-${period?.fromDate.slice(0, 7)}.xlsx`, new Blob([gstWorkbook(sum) as BlobPart]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx')} data-testid="gst-xlsx">{t('data.excel')}</Button>
              </div>
            )}
            <Button onClick={() => window.print()} data-testid="gst-print">{t('gst.print')}</Button>
            <p className="muted">{t('gst.note')}</p>
          </>
        )}
      </div>
    </Screen>
  )
}
