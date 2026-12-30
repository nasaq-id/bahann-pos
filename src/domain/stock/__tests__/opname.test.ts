import { OPNAME_MAX_COUNT, opnameDifference, parseCount } from '../opname'

describe('opnameDifference', () => {
  it('is what was counted less what the app showed', () => {
    expect(opnameDifference(8, 10)).toBe(-2)
    expect(opnameDifference(12, 10)).toBe(2)
    expect(opnameDifference(5, 5)).toBe(0)
  })

  it('starts from zero for a product never counted at the outlet', () => {
    expect(opnameDifference(4, null)).toBe(4)
    expect(opnameDifference(0, null)).toBe(0)
  })

  it('brings a level below zero back to what is on the shelf', () => {
    expect(opnameDifference(0, -3)).toBe(3)
  })

  it('counts the parts on open service notes as still owned', () => {
    // 10 on the books, 1 on a motor's open note, 9 on the shelf: nothing is missing.
    expect(opnameDifference(9, 10, 1)).toBe(0)
    expect(opnameDifference(8, 10, 1)).toBe(-1)
  })
})

describe('parseCount', () => {
  it('reads whole numbers', () => {
    expect(parseCount('0')).toBe(0)
    expect(parseCount(' 42 ')).toBe(42)
    expect(parseCount(String(OPNAME_MAX_COUNT))).toBe(OPNAME_MAX_COUNT)
  })

  it('takes an empty field as no count', () => {
    expect(parseCount('')).toBeNull()
    expect(parseCount('   ')).toBeNull()
  })

  it('refuses anything else', () => {
    expect(parseCount('-1')).toBeUndefined()
    expect(parseCount('1.5')).toBeUndefined()
    expect(parseCount('abc')).toBeUndefined()
    expect(parseCount(String(OPNAME_MAX_COUNT + 1))).toBeUndefined()
  })
})
