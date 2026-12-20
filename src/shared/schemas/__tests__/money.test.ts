import { MONEY_MAX, rupiahAmount } from '../money'
import { manualDiscountInput, priceOverrideInput } from '../manualDiscount'

describe('rupiahAmount', () => {
  const amount = rupiahAmount()

  it('accepts whole rupiah from 0 to the bound', () => {
    expect(amount.safeParse(0).success).toBe(true)
    expect(amount.safeParse(25000).success).toBe(true)
    expect(amount.safeParse(MONEY_MAX).success).toBe(true)
  })

  it('refuses fractions, negatives and amounts past the bound', () => {
    expect(amount.safeParse(25000.75).success).toBe(false)
    expect(amount.safeParse(0.5).success).toBe(false)
    expect(amount.safeParse(-1).success).toBe(false)
    expect(amount.safeParse(1e13).success).toBe(false)
    expect(amount.safeParse(1e300).success).toBe(false)
    expect(amount.safeParse(Number.POSITIVE_INFINITY).success).toBe(false)
    expect(amount.safeParse(Number.NaN).success).toBe(false)
  })

  it('takes a lower bound when given one', () => {
    expect(rupiahAmount(1000).safeParse(1000).success).toBe(true)
    expect(rupiahAmount(1000).safeParse(1001).success).toBe(false)
  })
})

describe('manual discount inputs', () => {
  it('refuse a fractional amount off the sale or line price', () => {
    expect(manualDiscountInput.safeParse({ amount: 1000.5, reason: 'ROUNDING' }).success).toBe(false)
    expect(priceOverrideInput.safeParse({ unitPrice: 24999.5, reason: 'ROUNDING' }).success).toBe(false)
    expect(manualDiscountInput.safeParse({ amount: 1000, reason: 'ROUNDING' }).success).toBe(true)
    expect(priceOverrideInput.safeParse({ unitPrice: 24999, reason: 'ROUNDING' }).success).toBe(true)
  })
})
