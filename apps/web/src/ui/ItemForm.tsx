import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { priceAboveMrp } from '../billing/mrp'
import { resolveTaxRule } from '../billing/tax'
import { lookupBarcode, type ItemPrefill } from '../catalogue/master'
import { createItem, setPrice, updateItem, type DraftIssue, type ItemPatch } from '../catalogue/repo'
import { CATEGORY_TILES } from '../catalogue/starterPack/categories'
import type { DuplicateResult } from '../catalogue/duplicates'
import type { Unit, UomSpec } from '../catalogue/types'
import { buildChain, hasUnit, looseSpec, simpleSpec, UNITS } from '../catalogue/uom'
import { parseRupeesToPaise } from '../lib/numfmt'
import { useApp } from './app'
import { Banner, Button, Header, Screen } from './components'
import { AboveMrp, Modal, todayIst, useWedgeScanner } from './common'
import { navigate, redirect, useRoute } from './router'
import { CameraScanModal } from './scan'
import { Icon } from './icons'

const PACK_UNITS: Unit[] = ['packet', 'strip', 'bottle', 'dozen', 'bag', 'box', 'case', 'carton', 'bundle', 'quintal']

const rupees = (paise: number | null) => (paise === null ? '' : String(paise / 100))
/** undefined = typed something that is not a price; null = left empty. */
const paiseOf = (text: string) => (text.trim() === '' ? null : (parseRupeesToPaise(text) ?? undefined))

/**
 * Add an item, or with `editId` correct one. The only required field is the name, so a new item takes seconds: name, price, Save.
 * An unknown barcode (typed, wedge-scanned or camera) is looked up locally, then in the platform master, and the
 * form is pre-filled from it. Every pre-filled field stays editable.
 */
export default function ItemFormScreen({ editId }: { editId?: string } = {}) {
  const { t, i18n } = useTranslation()
  const app = useApp()
  const route = useRoute()
  // as the item was when the form opened: what is saved is the difference from this
  const [current] = useState(() => (editId ? app.index.get(editId) : undefined))
  const [name, setName] = useState(current?.name ?? '')
  const [localName, setLocalName] = useState(current?.localName ?? '')
  const [brand, setBrand] = useState(current?.brand ?? '')
  const [category, setCategory] = useState<string | null>(current?.category ?? null)
  const [barcode, setBarcode] = useState(current ? (current.barcode ?? '') : (route.query.get('barcode') ?? ''))
  const [hsn, setHsn] = useState(current?.hsn ?? '')
  const [unit, setUnit] = useState<Unit>(current?.unit ?? 'piece')
  const [loose, setLoose] = useState(false)
  const [mrp, setMrp] = useState(rupees(current?.mrpPaise ?? null))
  const [price, setRetail] = useState(rupees(current?.retailPaise ?? null))
  const [opening, setOpening] = useState('')
  const [taxRate, setTaxRate] = useState(current?.taxRateBp == null ? '' : String(current.taxRateBp / 100))
  const [more, setMore] = useState(Boolean(editId))
  const [sold, setSold] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [packUnit, setPackUnit] = useState<Unit | ''>('')
  const [packCount, setPackCount] = useState('')
  const [issues, setIssues] = useState<DraftIssue[]>([])
  const [dup, setDup] = useState<DuplicateResult | null>(null)
  const [lookup, setLookup] = useState<'idle' | 'busy' | 'master' | 'none' | 'offline' | 'local'>('idle')
  const [scanning, setScanning] = useState(false)
  const [saving, setSaving] = useState(false)

  const fill = (p: ItemPrefill) => {
    setName(p.name)
    setLocalName(p.localName ?? '')
    setBrand(p.brand ?? '')
    setCategory(p.category)
    setHsn(p.hsn ?? '')
    if (p.mrpPaise) setMrp(String(p.mrpPaise / 100))
    setUnit(p.unit)
    setMore(true)
  }

  // where an added item takes you: back to the bill or purchase it was added from, else to stock
  const back = editId ? null : route.query.get('back')
  const resume = back === 'bill' ? '/bill' : back === 'purchase' ? '/stock/in' : null

  /** The item turned out to exist already: carry it back, or show it. */
  const existing = (id: string) => (resume ? redirect(`${resume}?add=${id}`) : navigate(`/stock/item/${id}`))

  const runLookup = async (code: string) => {
    if (!app.db || !app.rt || !code) return
    setLookup('busy')
    const res = await lookupBarcode(app.db, code, fetch, { storeId: app.rt.config.storeId, timeoutMs: 1500 })
    if (res.source === 'local') {
      setLookup('local')
      existing(res.item.id)
    } else if (res.source === 'master') {
      fill(res.draft)
      setLookup('master')
    } else setLookup(res.source === 'offline' ? 'offline' : 'none')
  }

  useEffect(() => {
    const code = route.query.get('barcode')
    if (code && !editId) void runLookup(code)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const scanned = (code: string) => {
    setBarcode(code)
    if (!editId) void runLookup(code)
  }
  useWedgeScanner(scanned)

  // stock is counted in the base unit, so the unit is fixed once anything was counted or sold in it
  useEffect(() => {
    if (!editId || !app.db) return
    let live = true
    void app.db.getAll('SELECT id FROM invoice_line WHERE product_id = ? LIMIT 1', [editId]).then((rows) => live && setSold(rows.length > 0))
    return () => {
      live = false
    }
  }, [editId, app.db])
  const unitLocked = current !== undefined && (current.stockMilli !== null || sold)

  const buildUom = (): UomSpec => {
    const count = Number(packCount)
    if (packUnit && count >= 1 && Number.isInteger(count)) return buildChain([{ unit: packUnit, per: count }, { unit }])
    if (loose && (unit === 'kg' || unit === 'litre')) return looseSpec(unit)
    return simpleSpec(unit)
  }

  const context = () => ({ tenantId: app.rt!.config.tenantId, storeId: app.rt!.config.storeId, deviceId: app.rt!.config.deviceId, actorUserId: app.rt!.config.actorUserId })

  const done = async (id: string) => {
    await app.reloadItems([id])
    void app.rt?.refresh()
    if (resume) redirect(`${resume}?add=${id}`)
    else navigate('/stock')
  }

  const saveEdit = async (mrpPaise: number | null, retail: number | null) => {
    if (!app.rt || !app.db || !current) return
    const patch: ItemPatch = {
      name,
      localName: localName || null,
      brand: brand || null,
      category,
      barcode: barcode || null,
      hsn: hsn || null,
      taxRateBp: taxRate ? Math.round(Number(taxRate) * 100) : null,
    }
    if (unit !== current.unit && !unitLocked) {
      patch.unit = unit
      if (!hasUnit(current.uom, unit)) {
        const byWeight = current.loose && (unit === 'kg' || unit === 'litre')
        patch.uom = byWeight ? looseSpec(unit) : simpleSpec(unit)
        if (current.loose && !byWeight) patch.loose = false
      }
    }
    const res = await updateItem(app.rt.writer, app.db, context(), current, patch, { index: app.index })
    if (res.status === 'invalid') return setIssues(res.issues)
    if (res.status === 'duplicate') return setDup(res.duplicate)
    // prices are history: a change is a new price from now, and only when the figure really changed
    for (const [type, paise, before] of [['mrp', mrpPaise, current.mrpPaise], ['retail', retail, current.retailPaise]] as const) {
      if (paise !== null && paise !== before) await setPrice(app.rt.writer, context(), current.id, type, paise)
    }
    await done(current.id)
  }

  const deactivate = async () => {
    if (!app.rt || !app.db || !current) return
    setConfirming(false)
    setSaving(true)
    try {
      await updateItem(app.rt.writer, app.db, context(), current, { active: false }, { index: app.index })
      await done(current.id)
    } catch {
      setIssues(['bad_uom'])
    } finally {
      setSaving(false)
    }
  }

  const save = async (allowDuplicate = false) => {
    if (!app.rt || !app.db) return
    setSaving(true)
    setIssues([])
    try {
      const mrpPaise = paiseOf(mrp)
      const retail = paiseOf(price)
      // a price that cannot be read, or one that was there and is now blank, is said out loud rather than dropped
      const badMrp = mrpPaise === undefined || (mrpPaise === null && current?.mrpPaise != null)
      const badRetail = retail === undefined || (retail === null && current?.retailPaise != null)
      if (badMrp || badRetail) {
        if (badMrp) setMore(true)
        setIssues(['bad_price'])
        return
      }
      if (editId) return await saveEdit(mrpPaise ?? null, retail ?? null)
      const rate = taxRate ? Math.round(Number(taxRate) * 100) : null
      const res = await createItem(
        app.rt.writer,
        app.db,
        context(),
        {
          name,
          localName: localName || null,
          brand: brand || null,
          category,
          barcode: barcode || null,
          hsn: hsn || null,
          unit,
          uom: buildUom(),
          loose,
          mrpPaise: mrpPaise ?? null,
          retailPaise: retail ?? mrpPaise ?? null,
          taxRateBp: rate,
          openingStock: opening ? { qty: opening, unit } : null,
          allowDuplicate,
        },
        { index: app.index },
      )
      if (res.status === 'created') await done(res.item.id)
      else if (res.status === 'duplicate') setDup(res.duplicate)
      else setIssues(res.issues)
    } catch {
      setIssues(['bad_uom'])
    } finally {
      setSaving(false)
    }
  }

  const typedMrp = paiseOf(mrp)
  const overMrp = priceAboveMrp(
    { loose: current?.loose ?? loose, mrpPaise: typedMrp ?? null, taxInclusive: current?.taxInclusive ?? true, taxRateBp: Math.round(Number(taxRate) * 100) || null, hsn: hsn || null },
    paiseOf(price),
    { rules: app.rules, gstMode: app.profile.gstMode, onDate: todayIst() },
  )
  const rule = resolveTaxRule(app.rules, hsn, todayIst())
  const issue = (i: DraftIssue) => issues.includes(i)

  if (editId && !current) {
    return (
      <Screen>
        <Header title={t('itemForm.editTitle')} />
        <div className="screen-body"><p className="muted">{t('stock.notFound')}</p></div>
      </Screen>
    )
  }

  return (
    <Screen testId="item-form">
      <Header title={editId ? t('itemForm.editTitle') : t('itemForm.title')} />
      <div className="screen-body">
        {lookup === 'busy' && <Banner kind="info">{t('itemForm.lookingUp')}</Banner>}
        {lookup === 'master' && <Banner kind="ok">{t('itemForm.foundInMaster')}</Banner>}
        {lookup === 'none' && <Banner kind="info">{t('itemForm.notInMaster')}</Banner>}
        {lookup === 'offline' && <Banner kind="info">{t('itemForm.lookupOffline')}</Banner>}

        <div className="field">
          <label htmlFor="if-name">{t('itemForm.name')}</label>
          <input id="if-name" className="input" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={issue('name_required')} autoFocus data-testid="if-name" />
          {issue('name_required') && <span className="error-text"><Icon name="warning" size={16} />{t('itemForm.nameRequired')}</span>}
        </div>
        <div className="field">
          <label htmlFor="if-price">{t('itemForm.price', { unit })}</label>
          <input id="if-price" className="input num" inputMode="decimal" value={price} onChange={(e) => setRetail(e.target.value)} aria-invalid={issue('bad_price')} data-testid="if-price" />
          {overMrp && <AboveMrp mrpPaise={typedMrp!} />}
          {issue('bad_price') && <span className="error-text" data-testid="price-error"><Icon name="warning" size={16} />{t('itemForm.badPrice')}</span>}
        </div>
        <div className="field">
          <span className="label">{t('itemForm.category')}</span>
          <div className="chips" role="group">
            {CATEGORY_TILES.map((c) => (
              <button type="button" key={c.id} className="chip" aria-pressed={category === c.id} onClick={() => setCategory(category === c.id ? null : c.id)}>
                {i18n.language === 'hi' ? c.hi : c.en}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label htmlFor="if-barcode">{t('itemForm.barcode')}</label>
          <div className="row" style={{ padding: 4 }}>
            <input id="if-barcode" className="input" style={{ border: 'none' }} inputMode="numeric" value={barcode} onChange={(e) => setBarcode(e.target.value)} onBlur={() => !editId && barcode && lookup === 'idle' && void runLookup(barcode)} aria-invalid={issue('bad_barcode')} data-testid="if-barcode" />
            <Button variant="ghost" icon="scan" onClick={() => setScanning(true)} aria-label={t('bill.scan')} />
          </div>
        </div>

        <button type="button" className="chip" aria-expanded={more} onClick={() => setMore(!more)}>{more ? t('itemForm.fewer') : t('itemForm.more')}</button>
        {more && (
          <>
            <div className="field"><label htmlFor="if-local">{t('itemForm.localName')}</label><input id="if-local" className="input" value={localName} onChange={(e) => setLocalName(e.target.value)} data-testid="if-local" /></div>
            <div className="field"><label htmlFor="if-brand">{t('itemForm.brand')}</label><input id="if-brand" className="input" value={brand} onChange={(e) => setBrand(e.target.value)} /></div>
            <div className="field"><label htmlFor="if-mrp">{t('itemForm.mrp')}</label><input id="if-mrp" className="input num" inputMode="decimal" value={mrp} onChange={(e) => setMrp(e.target.value)} aria-invalid={issue('bad_price')} data-testid="if-mrp" /></div>
            <div className="field"><label htmlFor="if-hsn">{t('itemForm.hsn')}</label><input id="if-hsn" className="input" inputMode="numeric" value={hsn} onChange={(e) => setHsn(e.target.value)} aria-invalid={issue('bad_hsn')} data-testid="if-hsn" /></div>
            <div className="field"><label htmlFor="if-tax">{t('itemForm.taxRate')}</label><input id="if-tax" className="input num" inputMode="decimal" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} aria-invalid={issue('bad_tax_rate')} /><span className="hint" data-testid="tax-hint">{rule ? t('itemForm.taxFromHsn', { rate: rule.rateBp / 100 }) : t('itemForm.taxRateHint')}</span></div>
            <div className="field">
              <label htmlFor="if-unit">{t('itemForm.unit')}</label>
              <select id="if-unit" className="input" value={unit} onChange={(e) => setUnit(e.target.value as Unit)} disabled={unitLocked} data-testid="if-unit">
                {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
              {unitLocked && <span className="hint" data-testid="unit-locked">{t('itemForm.unitLocked')}</span>}
            </div>
            {!editId && (
              <>
                <label className="row"><input type="checkbox" checked={loose} onChange={(e) => { setLoose(e.target.checked); if (e.target.checked && unit !== 'kg' && unit !== 'litre') setUnit('kg') }} style={{ width: 24, height: 24 }} />{t('itemForm.loose')}</label>
                <div className="field">
                  <span className="label">{t('itemForm.packChain')}</span>
                  <div className="row">
                    <span>1</span>
                    <select className="input" aria-label={t('itemForm.bigUnit')} value={packUnit} onChange={(e) => setPackUnit(e.target.value as Unit | '')}>
                      <option value="">–</option>
                      {PACK_UNITS.filter((u) => u !== unit).map((u) => <option key={u} value={u}>{u}</option>)}
                    </select>
                    <span>=</span>
                    <input className="input num" style={{ maxWidth: 90 }} inputMode="numeric" aria-label={t('itemForm.howMany')} value={packCount} onChange={(e) => setPackCount(e.target.value)} />
                    <span>{unit}</span>
                  </div>
                  <span className="hint">{t('itemForm.packChainHint')}</span>
                </div>
                <div className="field"><label htmlFor="if-open">{t('itemForm.opening', { unit })}</label><input id="if-open" className="input num" inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} /></div>
              </>
            )}
            {editId && <Button className="btn-danger" onClick={() => setConfirming(true)} data-testid="item-deactivate">{t('itemForm.deactivate')}</Button>}
          </>
        )}
        {issues.length > 0 && !issue('name_required') && !issue('bad_price') && <Banner kind="error">{t('itemForm.checkFields')}</Banner>}
      </div>
      <footer className="screen-footer">
        <Button variant="primary" className="btn-block" disabled={saving} onClick={() => void save()} data-testid="if-save">{t('common.save')}</Button>
      </footer>
      {scanning && <CameraScanModal onClose={() => setScanning(false)} onCode={(c) => { setScanning(false); scanned(c) }} />}
      {confirming && (
        <Modal title={t('itemForm.deactivate')} onClose={() => setConfirming(false)} testId="deactivate-modal">
          <p>{t('itemForm.deactivateExplain', { name: current?.name })}</p>
          <Button variant="primary" onClick={() => void deactivate()} data-testid="confirm-deactivate">{t('itemForm.deactivate')}</Button>
        </Modal>
      )}
      {dup && (
        <Modal title={dup.code === 'barcode_exists' ? t('itemForm.barcodeExists') : t('itemForm.maybeSame')} onClose={() => setDup(null)} testId="dup-modal">
          <ul className="list">
            {(dup.exactBarcode ? [dup.exactBarcode] : dup.similar.map((s) => s.item)).map((it) => (
              <li key={it.id} className="row">
                <span className="row-main">{it.name}{it.brand ? ` · ${it.brand}` : ''}</span>
                <Button onClick={() => existing(it.id)}>{t('itemForm.useThis')}</Button>
              </li>
            ))}
          </ul>
          {dup.code !== 'barcode_exists' && (
            <Button variant="primary" onClick={() => { setDup(null); void save(true) }} data-testid="create-anyway">{t('itemForm.createAnyway')}</Button>
          )}
        </Modal>
      )}
    </Screen>
  )
}
