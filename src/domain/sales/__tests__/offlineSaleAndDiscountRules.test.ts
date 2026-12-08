import { checkOfflineSaleTime, offlinePlanCeiling } from '@/domain/sales/offlineSale'
import { requiredDiscountPermission } from '@/domain/sales/manualDiscount'

describe('checkOfflineSaleTime', () => {
  const now = new Date('2026-11-30T12:00:00Z')
  const at = (iso: string) => new Date(iso)

  it('accepts a recent sale inside its shift', () => {
    expect(() =>
      checkOfflineSaleTime(at('2026-11-30T10:00:00Z'), now, { openedAt: at('2026-11-30T08:00:00Z'), closedAt: null }),
    ).not.toThrow()
  })

  it('allows a few minutes of clock difference', () => {
    expect(() => checkOfflineSaleTime(at('2026-11-30T12:05:00Z'), now)).not.toThrow()
    expect(() =>
      checkOfflineSaleTime(at('2026-11-30T07:55:00Z'), now, { openedAt: at('2026-11-30T08:00:00Z'), closedAt: null }),
    ).not.toThrow()
  })

  it('refuses a future, too old, or out-of-shift time', () => {
    expect(() => checkOfflineSaleTime(at('2026-11-30T13:00:00Z'), now)).toThrow(
      expect.objectContaining({ code: 'OFFLINE_SALE_TIME_INVALID' }),
    )
    expect(() => checkOfflineSaleTime(at('2026-11-20T12:00:00Z'), now)).toThrow(
      expect.objectContaining({ code: 'OFFLINE_SALE_TIME_INVALID' }),
    )
    expect(() =>
      checkOfflineSaleTime(at('2026-11-30T06:00:00Z'), now, { openedAt: at('2026-11-30T08:00:00Z'), closedAt: null }),
    ).toThrow(expect.objectContaining({ code: 'OFFLINE_SALE_TIME_INVALID' }))
    expect(() =>
      checkOfflineSaleTime(at('2026-11-30T11:00:00Z'), now, {
        openedAt: at('2026-11-30T08:00:00Z'),
        closedAt: at('2026-11-30T10:00:00Z'),
      }),
    ).toThrow(expect.objectContaining({ code: 'OFFLINE_SALE_TIME_INVALID' }))
    expect(() => checkOfflineSaleTime(new Date('not a date'), now)).toThrow(
      expect.objectContaining({ code: 'OFFLINE_SALE_TIME_INVALID' }),
    )
  })
})

describe('offlinePlanCeiling', () => {
  it('gives 20% headroom past the limit, at least 10 sales', () => {
    expect(offlinePlanCeiling(100)).toBe(120)
    expect(offlinePlanCeiling(20)).toBe(30)
  })
})

describe('requiredDiscountPermission', () => {
  it('asks nothing without a cashier discount', () => {
    expect(requiredDiscountPermission(10000, 0)).toBeNull()
  })

  it('needs the small permission up to 10% and the large one above', () => {
    expect(requiredDiscountPermission(10000, 1000)).toBe('pos.discount.apply_small')
    expect(requiredDiscountPermission(10000, 1001)).toBe('pos.discount.apply_large')
    expect(requiredDiscountPermission(0, 1)).toBe('pos.discount.apply_large')
  })
})
