import { CLEAR_UNDO_MS, canUndoClear, quantityAllowed } from '../cartRules'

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

describe('canUndoClear', () => {
  const cleared = { clearedAt: 1_000 }

  it('offers the undo on an empty counter within the time', () => {
    expect(canUndoClear(cleared, 0, 1_000 + CLEAR_UNDO_MS - 1)).toBe(true)
  })

  it('stops offering it once time runs out', () => {
    expect(canUndoClear(cleared, 0, 1_000 + CLEAR_UNDO_MS)).toBe(false)
  })

  it('stops offering it once the next cart has started', () => {
    expect(canUndoClear(cleared, 1, 1_500)).toBe(false)
  })

  it('offers nothing when nothing was cleared', () => {
    expect(canUndoClear(null, 0, 0)).toBe(false)
  })
})
