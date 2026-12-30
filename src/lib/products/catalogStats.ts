/**
 * The stat cards on the products page: how many items the store has and which ones still need something (stock,
 * a price, a cost, a barcode). Each card is also a filter of the list.
 */

/** Below this many units a tracked item counts as running low (the stock page's default threshold). */
export const LOW_STOCK_BELOW = 10

export type CatalogFilter = 'noStock' | 'lowStock' | 'noPrice' | 'noCost' | 'noBarcode'

export interface CatalogItem {
  id: string
  price: number | null
  barcode?: string | null
  item_type?: string
  stock_behavior?: string
  /** Left out of the row for people who may not see costs. */
  cost_price?: number | null
}

/** Current stock per product id (tracked items only); undefined while it is loading or not readable. */
export type StockLevels = Map<string, number> | undefined

const isService = (p: CatalogItem) => p.item_type === 'SERVICE'
// Rows from before the modular catalogue carry no stock behaviour: they were all counted.
const isTracked = (p: CatalogItem) => (p.stock_behavior ?? 'TRACKED') === 'TRACKED'

export function matchesCatalogFilter(p: CatalogItem, filter: CatalogFilter, stock: StockLevels): boolean {
  switch (filter) {
    case 'noStock':
      return !!stock && isTracked(p) && (stock.get(p.id) ?? 0) <= 0
    case 'lowStock': {
      const level = stock?.get(p.id) ?? 0
      return !!stock && isTracked(p) && level > 0 && level < LOW_STOCK_BELOW
    }
    case 'noPrice':
      return !p.price
    case 'noCost':
      return 'cost_price' in p && !isService(p) && !p.cost_price
    case 'noBarcode':
      return !isService(p) && !p.barcode?.trim()
  }
}

export interface CatalogStats {
  total: number
  services: number
  goods: number
  noStock: number
  lowStock: number
  noPrice: number
  noCost: number
  noBarcode: number
}

export function catalogStats(items: CatalogItem[], stock: StockLevels): CatalogStats {
  const stats: CatalogStats = {
    total: items.length,
    services: 0,
    goods: 0,
    noStock: 0,
    lowStock: 0,
    noPrice: 0,
    noCost: 0,
    noBarcode: 0,
  }
  const filters: CatalogFilter[] = ['noStock', 'lowStock', 'noPrice', 'noCost', 'noBarcode']
  for (const p of items) {
    if (isService(p)) stats.services++
    else stats.goods++
    for (const f of filters) if (matchesCatalogFilter(p, f, stock)) stats[f]++
  }
  return stats
}

/** The rows a card shows; the stock cards put the emptiest first. */
export function applyCatalogFilter<T extends CatalogItem>(
  items: T[],
  filter: CatalogFilter | null,
  stock: StockLevels,
): T[] {
  if (!filter) return items
  const rows = items.filter((p) => matchesCatalogFilter(p, filter, stock))
  if (filter === 'noStock' || filter === 'lowStock') {
    rows.sort((a, b) => (stock?.get(a.id) ?? 0) - (stock?.get(b.id) ?? 0))
  }
  return rows
}
