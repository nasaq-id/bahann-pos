import { priceChangeNeedsReason } from '../priceChange'

describe('priceChangeNeedsReason', () => {
  it('asks for a reason when a set selling price or cost changes', () => {
    expect(priceChangeNeedsReason({ price: 50000, cost: 40000 }, { price: 45000, cost: 40000 })).toBe(true)
    expect(priceChangeNeedsReason({ price: 50000, cost: 40000 }, { price: 50000, cost: 30000 })).toBe(true)
    expect(priceChangeNeedsReason({ price: 50000, cost: 40000 }, { price: null, cost: 40000 })).toBe(true)
  })

  it('does not ask when nothing changes, amounts compared as numbers', () => {
    expect(priceChangeNeedsReason({ price: 50000, cost: 40000 }, { price: 50000, cost: 40000 })).toBe(false)
    expect(
      priceChangeNeedsReason({ price: '50000.00' as unknown as number, cost: null }, { price: 50000 } as never),
    ).toBe(false)
  })

  it('does not ask when an amount is set for the first time', () => {
    expect(priceChangeNeedsReason({ price: null, cost: null }, { price: 35000, cost: 20000 })).toBe(false)
    expect(priceChangeNeedsReason({ price: 0, cost: 0 }, { price: 35000, cost: 20000 })).toBe(false)
  })

  it('leaves the cost alone when it is not sent', () => {
    expect(priceChangeNeedsReason({ price: 50000, cost: 40000 }, { price: 50000, cost: undefined })).toBe(false)
  })
})
