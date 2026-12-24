/**
 * Product search as a cashier types it: every word must appear somewhere in the product's name, SKU or barcode, in
 * any order and ignoring case, so "kampas beat" finds "KAMPAS REM BLK BEAT/VARIO KZL AHM". An empty query matches
 * everything. Exact scanner lookups (a whole barcode or SKU) do not go through here.
 */

/** The words of a query, lower case; none for a blank query. */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}

interface Searchable {
  name: string
  sku?: string | null
  barcode?: string | null
}

export function matchesSearch(product: Searchable, words: string[]): boolean {
  if (words.length === 0) return true
  const haystack = [product.name, product.sku ?? '', product.barcode ?? ''].join(' ').toLowerCase()
  return words.every((word) => haystack.includes(word))
}
