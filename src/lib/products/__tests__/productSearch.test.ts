import { matchesSearch, searchWords } from '../productSearch'

const kampas = { name: 'KAMPAS REM BLK BEAT/VARIO KZL AHM', sku: 'REM-00012', barcode: '8991234567890' }

describe('product search', () => {
  it('splits a query into lower-case words', () => {
    expect(searchWords('  Kampas   BEAT ')).toEqual(['kampas', 'beat'])
    expect(searchWords('   ')).toEqual([])
  })

  it('matches when every word appears, in any order and case', () => {
    expect(matchesSearch(kampas, searchWords('kampas beat'))).toBe(true)
    expect(matchesSearch(kampas, searchWords('beat KAMPAS'))).toBe(true)
    expect(matchesSearch(kampas, searchWords('vario ahm rem'))).toBe(true)
  })

  it('does not match when one word is missing', () => {
    expect(matchesSearch(kampas, searchWords('kampas mio'))).toBe(false)
  })

  it('looks in the SKU and barcode too, and across them', () => {
    expect(matchesSearch(kampas, searchWords('rem-00012'))).toBe(true)
    expect(matchesSearch(kampas, searchWords('899123'))).toBe(true)
    expect(matchesSearch(kampas, searchWords('kampas 00012'))).toBe(true)
  })

  it('matches everything for an empty query and copes with a missing barcode', () => {
    expect(matchesSearch(kampas, [])).toBe(true)
    expect(matchesSearch({ name: 'OLI MPX', sku: 'OLI-1', barcode: null }, searchWords('mpx'))).toBe(true)
  })
})
