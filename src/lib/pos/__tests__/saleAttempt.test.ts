import {
  afterEvent,
  attemptForCheckout,
  attemptForOfflineCash,
  cartFingerprint,
  isCurrentAttempt,
  isOtherSale,
  loadAttempt,
  saveAttempt,
  type SaleAttempt,
} from '../saleAttempt'

const cart = (quantity = 1, total = 10_000) =>
  cartFingerprint({
    outletId: 'outlet-1',
    items: [{ productId: 'p1', quantity, unitPrice: total / quantity }],
    discount: 0,
    total,
  })

function numbers() {
  let n = 0
  return () => `TRX-${++n}`
}

describe('cartFingerprint', () => {
  it('is the same for the same cart in another line order and differs when a line changes', () => {
    const a = cartFingerprint({
      outletId: 'o',
      items: [
        { productId: 'a', quantity: 1, unitPrice: 5 },
        { productId: 'b', quantity: 2, unitPrice: 3 },
      ],
      discount: 0,
      total: 11,
    })
    const b = cartFingerprint({
      outletId: 'o',
      items: [
        { productId: 'b', quantity: 2, unitPrice: 3 },
        { productId: 'a', quantity: 1, unitPrice: 5 },
      ],
      discount: 0,
      total: 11,
    })
    expect(a).toBe(b)
    expect(cart(1)).not.toBe(cart(2, 20_000))
  })
})

describe('one sale attempt = one number', () => {
  it('keeps the number for every retry of the same cart', () => {
    const next = numbers()
    const first = attemptForCheckout(null, cart(), next)
    const sent = afterEvent(first, { type: 'sent', number: first.number, method: 'cash' }, next)!
    // The answer was lost; the cashier presses Bayar again.
    const again = attemptForCheckout(sent, cart(), next)
    expect(again.number).toBe(first.number)
    expect(again.status).toBe('sent')
  })

  it('gives a new number when the cart changes before anything was sent', () => {
    const next = numbers()
    const first = attemptForCheckout(null, cart(1), next)
    const changed = attemptForCheckout(first, cart(2, 20_000), next)
    expect(changed.number).not.toBe(first.number)
    expect(changed.status).toBe('fresh')
  })

  it('keeps the number of an unanswered checkout even when the cart changes', () => {
    const next = numbers()
    const first = attemptForCheckout(null, cart(1), next)
    const sent = afterEvent(first, { type: 'sent', number: first.number, method: 'cash' }, next)!
    const changed = attemptForCheckout(sent, cart(2, 20_000), next)
    expect(changed.number).toBe(first.number)
    // The fingerprint stays the one sent, so the page knows the number was carried over.
    expect(changed.fingerprint).toBe(cart(1))
  })

  it('frees the number again after the server refused the checkout', () => {
    const next = numbers()
    const first = attemptForCheckout(null, cart(1), next)
    const sent = afterEvent(first, { type: 'sent', number: first.number, method: 'cash' }, next)!
    const refused = afterEvent(sent, { type: 'refused', number: first.number }, next)!
    expect(refused.status).toBe('fresh')
    expect(attemptForCheckout(refused, cart(2, 20_000), next).number).not.toBe(first.number)
  })

  it('keeps a waiting QRIS on its number until it is retired, then gives a new one', () => {
    const next = numbers()
    const first = attemptForCheckout(null, cart(), next)
    const pending = afterEvent(
      first,
      { type: 'pending', number: first.number, method: 'qris', paymentId: 'pay-1' },
      next,
    )!
    expect(pending).toMatchObject({ status: 'pending', paymentId: 'pay-1', method: 'qris' })
    // A refusal of a later attempt on the same number does not forget the waiting checkout.
    expect(afterEvent(pending, { type: 'refused', number: first.number }, next)!.status).toBe('pending')
    const retired = afterEvent(pending, { type: 'retired', number: first.number }, next)!
    expect(retired.number).not.toBe(first.number)
    expect(retired.status).toBe('fresh')
  })

  it('ignores events for another number (a late answer)', () => {
    const next = numbers()
    const current = attemptForCheckout(null, cart(), next)
    expect(afterEvent(current, { type: 'retired', number: 'TRX-OLD' }, next)).toBe(current)
    expect(afterEvent(null, { type: 'sent', number: 'TRX-OLD', method: 'cash' }, next)).toBeNull()
    expect(isCurrentAttempt(current, current.number)).toBe(true)
    expect(isCurrentAttempt(current, 'TRX-OLD')).toBe(false)
    expect(isCurrentAttempt(null, current.number)).toBe(false)
  })
})

describe('the offline fallback', () => {
  it('queues an unanswered online cash checkout under the same number (the reported double sale)', () => {
    const next = numbers()
    const first = attemptForCheckout(null, cart(), next)
    const sent = afterEvent(first, { type: 'sent', number: first.number, method: 'cash' }, next)!
    const { attempt, cancelPaymentId } = attemptForOfflineCash(sent, cart(), next)
    expect(attempt.number).toBe(first.number)
    expect(cancelPaymentId).toBeUndefined()
  })

  it('keeps the number when nothing was sent yet, and makes one when there is no attempt', () => {
    const next = numbers()
    const fresh = attemptForCheckout(null, cart(), next)
    expect(attemptForOfflineCash(fresh, cart(), next).attempt.number).toBe(fresh.number)
    expect(attemptForOfflineCash(null, cart(), next).attempt.number).toMatch(/^TRX-/)
  })

  it('takes a new number for cash after a QRIS was started, and cancels that QRIS', () => {
    const next = numbers()
    const first = attemptForCheckout(null, cart(), next)
    const pending = afterEvent(
      first,
      { type: 'pending', number: first.number, method: 'qris', paymentId: 'pay-9' },
      next,
    )!
    const { attempt, cancelPaymentId } = attemptForOfflineCash(pending, cart(), next)
    expect(attempt.number).not.toBe(first.number)
    expect(cancelPaymentId).toBe('pay-9')
  })
})

describe('isOtherSale (offline sync of a carried-over number)', () => {
  it('accepts the same sale returned again and a sale recorded the first time', () => {
    expect(isOtherSale({ replayed: true, transaction: { totalAmount: 10_000, status: 'completed' } }, 10_000)).toBe(
      false,
    )
    expect(isOtherSale({ replayed: false, transaction: { totalAmount: 5_000, status: 'completed' } }, 10_000)).toBe(
      false,
    )
  })

  it('spots an earlier sale of another total or a QRIS still waiting under the number', () => {
    expect(isOtherSale({ replayed: true, transaction: { totalAmount: 7_000, status: 'completed' } }, 10_000)).toBe(true)
    expect(isOtherSale({ replayed: true, transaction: { totalAmount: 10_000, status: 'pending' } }, 10_000)).toBe(true)
  })
})

describe('storage', () => {
  function memoryStorage() {
    const data = new Map<string, string>()
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    }
  }

  it('keeps the attempt across a reload and forgets it once the sale is done', () => {
    const storage = memoryStorage()
    const attempt: SaleAttempt = { number: 'TRX-1', fingerprint: 'f', status: 'sent', method: 'cash', createdAt: 1 }
    saveAttempt(attempt, storage)
    expect(loadAttempt(storage)).toEqual(attempt)
    saveAttempt(null, storage)
    expect(loadAttempt(storage)).toBeNull()
  })

  it('ignores a damaged entry', () => {
    const storage = memoryStorage()
    storage.setItem('lakupos-sale-attempt', '{not json')
    expect(loadAttempt(storage)).toBeNull()
    storage.setItem('lakupos-sale-attempt', JSON.stringify({ number: 1 }))
    expect(loadAttempt(storage)).toBeNull()
  })
})
