import { cashLabel, cashSuggestions } from '../cashSuggestions'

describe('cashSuggestions', () => {
  it('offers round amounts above a workshop-sized bill (the buttons used to stop at 200rb)', () => {
    expect(cashSuggestions(325_000)).toEqual([330_000, 340_000, 350_000, 400_000])
    expect(cashSuggestions(620_000)).toEqual([650_000, 700_000, 1_000_000])
    expect(cashSuggestions(1_250_000)).toEqual([1_260_000, 1_300_000, 1_500_000, 2_000_000])
  })

  it('offers the next notes for a small bill, never the exact amount nor a note far too big', () => {
    expect(cashSuggestions(37_500)).toEqual([40_000, 50_000, 100_000])
    expect(cashSuggestions(20_000)).toEqual([50_000, 100_000])
    expect(cashSuggestions(25_000)).toEqual([30_000, 40_000, 50_000, 100_000])
    expect(cashSuggestions(100_000)).not.toContain(100_000)
  })

  it('rounds a fraction of a rupiah up first, and shows the usual notes before there is a total', () => {
    expect(cashSuggestions(19_999.5)).toEqual([50_000, 100_000])
    expect(cashSuggestions(0)).toEqual([20_000, 50_000, 100_000, 200_000])
  })
})

describe('cashLabel', () => {
  it('writes the amount as the cashier says it', () => {
    expect(cashLabel(20_000)).toBe('20rb')
    expect(cashLabel(1_000_000)).toBe('1jt')
    expect(cashLabel(1_500_000)).toBe('1,5jt')
    expect(cashLabel(500)).toBe('500')
  })
})
