// How far a sale made offline may take stock below what the outlet has now.
//
// The client says a sale was made offline and already paid; the server cannot prove it. So the stock check is not
// simply skipped on its word. A device offline sells from what it last saw: at best the stock when its cashier's
// shift opened, plus goods that came in since, less what this cashier has sold since. A shortfall inside that is a
// race with other cashiers or the warehouse while the device was offline, and is accepted (and logged). A sale
// past it could not have been made from any stock the device saw, so it is refused like an online one and stays on
// the device for the owner to look at.

/** One row of the stock history (stock_movements) of a product at an outlet. */
export interface LedgerMovement {
  previousStock: number
  newStock: number
  userId: string | null
  /** sale, void, refund, receive, adjustment; null on older rows. */
  referenceType: string | null
}

export interface LedgerSince {
  /** The last movement at or before the shift opened, if any. */
  before: LedgerMovement | null
  /** Every movement after it, oldest first. */
  after: LedgerMovement[]
}

/** Units this cashier could have sold offline since the shift opened. */
export function offlineStockAllowance(ledger: LedgerSince, currentStock: number, cashierId: string): number {
  const atOpen = ledger.before
    ? ledger.before.newStock
    : ledger.after.length > 0
      ? ledger.after[0].previousStock
      : currentStock
  let cameIn = 0
  let soldByCashier = 0
  for (const m of ledger.after) {
    const change = m.newStock - m.previousStock
    if (change > 0) cameIn += change
    else if (m.referenceType === 'sale' && m.userId === cashierId) soldByCashier -= change
  }
  return Math.max(0, atOpen) + cameIn - soldByCashier
}
