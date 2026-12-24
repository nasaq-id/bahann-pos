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
