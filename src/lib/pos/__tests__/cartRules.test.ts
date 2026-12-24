import { quantityAllowed } from '../cartRules'

describe('quantityAllowed', () => {
  it('refuses more than the stock of a tracked item', () => {
    expect(quantityAllowed(1, 2, 1, true)).toBe(false)
    expect(quantityAllowed(4, 5, 4, true)).toBe(false)
    expect(quantityAllowed(0, 1, 0, true)).toBe(false)
  })

  it('allows up to the stock', () => {
    expect(quantityAllowed(1, 2, 2, true)).toBe(true)
  })

  it('always allows fewer, even above the stock', () => {
    expect(quantityAllowed(5, 4, 1, true)).toBe(true)
    expect(quantityAllowed(2, 1, 0, true)).toBe(true)
  })

  it('leaves untracked items and unknown stock free', () => {
    expect(quantityAllowed(1, 10, 0, false)).toBe(true)
    expect(quantityAllowed(1, 10, undefined, true)).toBe(true)
  })
})
