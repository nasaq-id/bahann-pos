/** Longest reason kept for a price change (product_price_history.reason). */
export const PRICE_REASON_MAX = 200

export interface PriceSnapshot {
  price: number | null | undefined
  cost: number | null | undefined
}

const amount = (v: number | null | undefined) => (v === null || v === undefined ? null : Number(v))
const set = (v: number | null) => v !== null && v > 0

/**
 * Whether a change of a product's selling price or cost needs a reason: changing an amount that was already set
 * does. Setting one for the first time (a service waiting for its price, a cost filled in later) does not; it is
 * still kept in the price history. `next.cost` undefined means the cost is not being changed.
 */
export function priceChangeNeedsReason(before: PriceSnapshot, next: PriceSnapshot): boolean {
  const oldPrice = amount(before.price)
  const newPrice = amount(next.price)
  const priceChanged = set(oldPrice) && newPrice !== oldPrice
  const oldCost = amount(before.cost)
  const costChanged = next.cost !== undefined && set(oldCost) && amount(next.cost) !== oldCost
  return priceChanged || costChanged
}
