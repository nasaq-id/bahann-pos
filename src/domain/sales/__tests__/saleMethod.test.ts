import { REFINABLE_KINDS, saleMethod } from '../saleMethod'

describe('saleMethod', () => {
  it('names a QRIS sale stored as ewallet', () => {
    expect(saleMethod('ewallet', [{ code: 'qris_static', status: 'paid' }])).toBe('qris')
  })

  it('keeps an e-wallet sale as ewallet', () => {
    expect(saleMethod('ewallet', [{ code: 'ewallet_manual', status: 'paid' }])).toBe('ewallet')
  })

  it('names the card of a card sale', () => {
    expect(saleMethod('card', [{ code: 'debit_card', status: 'paid' }])).toBe('debit')
    expect(saleMethod('card', [{ code: 'credit_card', status: 'paid' }])).toBe('credit')
  })

  it('prefers the paid payment over a cancelled one', () => {
    expect(
      saleMethod('ewallet', [
        { code: 'ewallet_manual', status: 'cancelled' },
        { code: 'qris_static', status: 'paid' },
      ]),
    ).toBe('qris')
    expect(
      saleMethod('card', [
        { code: 'credit_card', status: 'cancelled' },
        { code: 'debit_card', status: 'paid' },
      ]),
    ).toBe('debit')
  })

  it('uses an unpaid payment when none is paid (a cancelled QRIS checkout)', () => {
    expect(saleMethod('ewallet', [{ code: 'qris_static', status: 'cancelled' }])).toBe('qris')
  })

  it('falls back to the stored kind without a payment row or code', () => {
    expect(saleMethod('cash')).toBe('cash')
    expect(saleMethod('transfer', [{ code: 'bank_transfer', status: 'paid' }])).toBe('transfer')
    expect(saleMethod('ewallet', [{ code: null }])).toBe('ewallet')
    expect(saleMethod(null)).toBeNull()
  })

  it('refines only the kinds that hide a method', () => {
    expect([...REFINABLE_KINDS].sort()).toEqual(['card', 'ewallet'])
  })
})
