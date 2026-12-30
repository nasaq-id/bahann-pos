import { applyCatalogFilter, catalogStats, type CatalogItem } from '../catalogStats'

const items: CatalogItem[] = [
  { id: 'empty', price: 10000, barcode: '111', item_type: 'PRODUCT', stock_behavior: 'TRACKED', cost_price: 8000 },
  { id: 'neverCounted', price: 0, barcode: '', item_type: 'PRODUCT', stock_behavior: 'TRACKED', cost_price: null },
  { id: 'low', price: 5000, barcode: null, item_type: 'PRODUCT', stock_behavior: 'TRACKED', cost_price: 0 },
  { id: 'plenty', price: 7000, barcode: '222', item_type: 'PRODUCT', stock_behavior: 'TRACKED', cost_price: 5000 },
  { id: 'negative', price: 7000, barcode: '333', item_type: 'PRODUCT', stock_behavior: 'TRACKED', cost_price: 5000 },
  { id: 'service', price: 0, barcode: null, item_type: 'SERVICE', stock_behavior: 'UNTRACKED', cost_price: null },
]
const stock = new Map([
  ['empty', 0],
  ['low', 3],
  ['plenty', 40],
  ['negative', -2],
])

describe('catalogStats', () => {
  it('counts goods and services and what each still needs', () => {
    expect(catalogStats(items, stock)).toEqual({
      total: 6,
      services: 1,
      goods: 5,
      noStock: 3, // empty, never counted, below zero; a service has no stock
      lowStock: 1,
      noPrice: 2, // a service without a price counts: it cannot be sold
      noCost: 2, // services have no cost
      noBarcode: 2, // services are not scanned
    })
  })

  it('leaves the stock cards at zero while the stock is unknown', () => {
    const s = catalogStats(items, undefined)
    expect(s.noStock).toBe(0)
    expect(s.lowStock).toBe(0)
  })

  it('does not count a missing cost when the row has no cost (people who may not see costs)', () => {
    const rows = items.map((p) => {
      const row: CatalogItem = { ...p }
      delete row.cost_price
      return row
    })
    expect(catalogStats(rows, stock).noCost).toBe(0)
  })
})

describe('applyCatalogFilter', () => {
  it('lists the emptiest first on a stock card', () => {
    expect(applyCatalogFilter(items, 'noStock', stock).map((p) => p.id)).toEqual(['negative', 'empty', 'neverCounted'])
  })

  it('returns every row without a filter', () => {
    expect(applyCatalogFilter(items, null, stock)).toHaveLength(items.length)
  })
})
