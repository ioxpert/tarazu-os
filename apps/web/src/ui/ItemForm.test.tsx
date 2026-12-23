import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createItem, loadCatalogue, type ItemDraft } from '../catalogue/repo'
import { CatalogueIndex } from '../catalogue/search'
import { initI18n } from '../i18n'
import { OpLogWriter } from '../sync/oplog'
import { makeSchemaDb } from '../sync/schemaDb'
import { billStore } from './billStore'
import ItemFormScreen from './ItemForm'

const app = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('./app', () => ({ useApp: () => app.current }))

const CONFIG = { tenantId: '00000000-0000-4000-8000-000000000001', storeId: '00000000-0000-4000-8000-000000000002', deviceId: '00000000-0000-4000-8000-000000000003', actorUserId: null }

beforeAll(async () => {
  await initI18n()
})
beforeEach(() => billStore.clear())

async function shop(draft: Partial<ItemDraft> = {}) {
  const { db } = await makeSchemaDb()
  const writer = new OpLogWriter(db, CONFIG)
  const made = await createItem(writer, db, CONFIG, { name: 'Parle-G', unit: 'piece', retailPaise: 500, mrpPaise: 600, ...draft })
  if (made.status !== 'created') throw new Error(made.status)
  const id = made.item.id
  const index = new CatalogueIndex(await loadCatalogue(db, { storeId: CONFIG.storeId }))
  const reloadItems = vi.fn(async (ids: string[]) => {
    for (const item of await loadCatalogue(db, { storeId: CONFIG.storeId, ids })) index.upsert(item)
  })
  app.current = { rules: [], profile: { gstMode: 'non_gst' }, db, rt: { writer, config: CONFIG, refresh: vi.fn() }, index, reloadItems }
  const count = async () => (await db.getAll('SELECT * FROM op_log')).length
  const before = await count()
  const written = async () =>
    (await db.getAll<{ entity_type: string; op_type: string; payload: string }>('SELECT entity_type, op_type, payload FROM op_log ORDER BY local_seq')).slice(before).map((o) => ({ ...o, payload: JSON.parse(o.payload) as Record<string, unknown> }))
  return { db, id, index, written }
}

const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } })
const save = () => fireEvent.click(screen.getByTestId('if-save'))

describe('editing an item', () => {
  it('starts from what the item has', async () => {
    const s = await shop({ localName: 'पारले-जी', hsn: '1905' })
    render(<ItemFormScreen editId={s.id} />)
    expect(screen.getByTestId('if-name')).toHaveValue('Parle-G')
    expect(screen.getByTestId('if-price')).toHaveValue('5')
    expect(screen.getByTestId('if-mrp')).toHaveValue('6')
    expect(screen.getByTestId('if-local')).toHaveValue('पारले-जी')
    expect(screen.getByTestId('if-hsn')).toHaveValue('1905')
  })

  it('writes only the name when only the name changed', async () => {
    const s = await shop()
    render(<ItemFormScreen editId={s.id} />)
    type('if-name', 'Parle-G Gold')
    save()
    await waitFor(async () => expect(await s.written()).toEqual([{ entity_type: 'product', op_type: 'update', payload: { name: 'Parle-G Gold' } }]))
  })

  it('writes a new price and leaves the product alone', async () => {
    const s = await shop()
    render(<ItemFormScreen editId={s.id} />)
    type('if-price', '7.50')
    save()
    await waitFor(async () => expect(await s.written()).toHaveLength(1))
    expect((await s.written())[0]).toMatchObject({ entity_type: 'price_version', payload: { priceType: 'retail', amountPaise: 750 } })
  })

  it('says when the selling price is above the MRP, and still saves it', async () => {
    const s = await shop()
    render(<ItemFormScreen editId={s.id} />)
    expect(screen.queryByTestId('above-mrp')).toBeNull()
    type('if-price', '7')
    expect(screen.getByTestId('above-mrp')).toHaveTextContent('Above MRP ₹6. Packed goods cannot be sold above MRP.')
    save()
    await waitFor(async () => expect(await s.written()).toHaveLength(1))
  })

  it('asks for the GST % unless the HSN code has one rate', async () => {
    const s = await shop({ hsn: '1905' })
    app.current = { ...(app.current as object), rules: [{ hsnPrefix: '1507', rateBp: 500, cessBp: 0, effectiveFrom: '2025-09-22' }] }
    render(<ItemFormScreen editId={s.id} />)
    expect(screen.getByTestId('tax-hint')).toHaveTextContent('Type the GST % for this item. If it is empty, no GST is added.')
    type('if-hsn', '1507')
    expect(screen.getByTestId('tax-hint')).toHaveTextContent('This HSN code has one rate: 5%.')
  })

  it('says nothing about MRP for a loose item', async () => {
    const s = await shop({ name: 'Sugar', unit: 'kg', loose: true })
    render(<ItemFormScreen editId={s.id} />)
    type('if-price', '7')
    expect(screen.queryByTestId('above-mrp')).toBeNull()
  })

  it.each(['12..5', 'abc', ''])('refuses the price "%s" and writes nothing', async (price) => {
    const s = await shop()
    render(<ItemFormScreen editId={s.id} />)
    type('if-name', 'Changed')
    type('if-price', price)
    save()
    expect(await screen.findByTestId('price-error')).toBeInTheDocument()
    expect(await s.written()).toEqual([])
  })

  it('refuses a price that is not a number on a new item too', async () => {
    const s = await shop()
    render(<ItemFormScreen />)
    type('if-name', 'Rusk')
    type('if-price', 'abc')
    save()
    expect(await screen.findByTestId('price-error')).toBeInTheDocument()
    expect(await s.written()).toEqual([])
  })

  it('lets the unit change while nothing was counted or sold', async () => {
    const s = await shop()
    render(<ItemFormScreen editId={s.id} />)
    expect(screen.getByTestId('if-unit')).toBeEnabled()
    type('if-unit', 'packet')
    save()
    await waitFor(async () => expect((await s.written())[0]?.payload).toMatchObject({ unit: 'packet', uom: { base: 'packet' } }))
  })

  it('locks the unit once the item has a stock entry', async () => {
    const s = await shop({ openingStock: { qty: '10', unit: 'piece' } })
    render(<ItemFormScreen editId={s.id} />)
    expect(screen.getByTestId('if-unit')).toBeDisabled()
    expect(screen.getByTestId('unit-locked')).toBeInTheDocument()
  })

  it('locks the unit once the item has been sold', async () => {
    const s = await shop()
    await s.db.execute('INSERT INTO invoice_line (id, product_id) VALUES (?, ?)', ['inv:1', s.id])
    render(<ItemFormScreen editId={s.id} />)
    await waitFor(() => expect(screen.getByTestId('if-unit')).toBeDisabled())
  })

  it('deactivates after a confirmation: gone from search and scan, but not from the bill in progress', async () => {
    const s = await shop({ barcode: '8901719101236' })
    billStore.addLine({ lineId: 'l1', productId: s.id, name: 'Parle-G', localName: null, hsn: null, qtyMilli: 1000, unit: 'piece', unitPricePaise: 500, priceSource: 'retail', taxInclusive: true, taxRateBp: 0, taxRateSource: 'none', discount: null })
    const before = billStore.get().lines
    render(<ItemFormScreen editId={s.id} />)
    fireEvent.click(screen.getByTestId('item-deactivate'))
    expect(await s.written()).toEqual([])
    fireEvent.click(screen.getByTestId('confirm-deactivate'))
    await waitFor(async () => expect(await s.written()).toEqual([{ entity_type: 'product', op_type: 'update', payload: { active: false } }]))
    await waitFor(() => expect(s.index.search('parle', { limit: 5 })).toEqual([]))
    expect(s.index.byBarcode('8901719101236')).toEqual([])
    expect(billStore.get().lines).toEqual(before)
  })
})
