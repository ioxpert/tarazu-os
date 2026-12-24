import { describe, expect, it } from 'vitest'
import { CatalogueIndex } from './search'
import { loadStarterPack } from './starterPack'
import { mkItem } from './testkit'

describe('what Enter adds in a new grocery shop', async () => {
  const pack = await loadStarterPack('grocery')
  const items = pack.items.map((i) => mkItem({ id: i.packSku, name: i.name, localName: i.localName, brand: i.brand, category: i.category }))
  const idx = new CatalogueIndex(items)
  const names = (q: string, n = 5) => idx.search(q, { limit: n }).map((i) => i.name)

  it.each([['atta', /atta/i], ['dal', /\bdal\b/i], ['rice', /rice/i], ['tea', /tea/i], ['bread', /bread/i], ['salt', /salt/i], ['sugar', /sugar/i]])('%s: the first five say it in their name', (q, re) => {
    const got = names(q)
    console.log(q, got)
    // as many as the shop has, before anything that only shares the category
    const have = Math.min(5, items.filter((i) => re.test(i.name)).length)
    expect(got.slice(0, have).filter((n) => !re.test(n))).toEqual([])
  })

  it('a category word still finds the rest of the category, last', () => {
    const all = idx.search('atta', { limit: 200 }).map((i) => i.name)
    const besan = all.findIndex((n) => /besan/i.test(n))
    expect(besan).toBeGreaterThan(all.findLastIndex((n) => /\batta\b/i.test(n)))
  })

  it('selling a lot of besan does not make it atta', () => {
    const besan = items.find((i) => /besan/i.test(i.name) && i.category === items.find((x) => /whole wheat atta/i.test(x.name))!.category)!
    const pinned = new CatalogueIndex(items.map((i) => (i.id === besan.id ? { ...i, pinned: true } : i)))
    expect(pinned.search('atta', { popularity: { [besan.id]: 10_000 } })[0].name).toMatch(/atta/i)
  })
})
