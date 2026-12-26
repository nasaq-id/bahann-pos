import { offlineStockAllowance } from '../offlineStock'

const m = (previousStock: number, newStock: number, userId: string | null = 'other', referenceType = 'sale') => ({
  previousStock,
  newStock,
  userId,
  referenceType,
})

describe('offlineStockAllowance', () => {
  it('starts from the stock when the shift opened', () => {
    expect(offlineStockAllowance({ before: m(9, 7), after: [] }, 7, 'me')).toBe(7)
  })

  it("ignores other cashiers' sales, adds what came in, takes off the cashier's own sales", () => {
    const ledger = { before: m(9, 7), after: [m(7, 2), m(2, 5, 'clerk', 'receive'), m(5, 4, 'me')] }
    expect(offlineStockAllowance(ledger, 4, 'me')).toBe(7 + 3 - 1)
  })

  it('counts a void or refund back to stock as coming in', () => {
    expect(offlineStockAllowance({ before: m(5, 3), after: [m(3, 4, 'owner', 'void')] }, 4, 'me')).toBe(4)
  })

  it('uses the first later movement, or the stock now, when nothing came before the shift', () => {
    expect(offlineStockAllowance({ before: null, after: [m(6, 5)] }, 5, 'me')).toBe(6)
    expect(offlineStockAllowance({ before: null, after: [] }, 2, 'me')).toBe(2)
  })

  it('never starts below zero', () => {
    expect(offlineStockAllowance({ before: m(0, -3), after: [] }, -3, 'me')).toBe(0)
  })
})
