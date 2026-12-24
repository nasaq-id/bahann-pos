/**
 * Cart rules shared by every way the cashier changes a cart, kept free of React so they can be tested.
 */

/**
 * Whether a line may go to `next` units. Fewer is always allowed (even when the cart already holds more than the
 * stock), so a cashier can always back out; more is refused past the stock the outlet has, unless the item is not
 * stock-tracked (services, untracked or consumed items) or its stock is not known yet.
 */
export function quantityAllowed(current: number, next: number, stock: number | undefined, tracked: boolean): boolean {
  if (next <= current) return true
  if (!tracked || stock === undefined) return true
  return next <= stock
}

/** What "Kosongkan" took away, kept a few seconds so it can be put back exactly. */
export interface ClearedCart<Item, Discount, Member> {
  items: Item[]
  manualDiscount: Discount | null
  member: Member | null
  clearedAt: number
}

export const CLEAR_UNDO_MS = 8000

/**
 * The undo is offered only while the counter is still empty and the time has not run out: once the cashier starts
 * the next cart, putting the old one back would overwrite it.
 */
export function canUndoClear(cleared: { clearedAt: number } | null, cartLength: number, now: number): boolean {
  return !!cleared && cartLength === 0 && now - cleared.clearedAt < CLEAR_UNDO_MS
}
