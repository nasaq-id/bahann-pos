/**
 * One sale attempt = one transaction number.
 *
 * The server records a checkout once per transaction number (`pos_checkout` returns the stored sale for a repeated
 * number, and the offline sync sends the sale's own number too). So the quick cashier keeps the number of the cart
 * it is paying from the first Bayar until the sale is confirmed: every retry, the offline fallback and the offline
 * queue use it, and whatever path reaches the server, there is one sale.
 *
 * - `fresh`: the number has not been sent yet; changing the cart gives a new one.
 * - `sent`: a checkout with this number went out and its outcome is unknown (no answer). The server may have
 *   recorded it, so the number is kept even when the cart changes; a new number could record the sale twice. If
 *   the server then answers with a sale of another total, that sale got through: the number is retired and the
 *   changed cart gets a new one (see PaymentModal's `carriedOver`).
 * - `pending`: the server answered with a QRIS/transfer/e-wallet checkout waiting to be paid (paymentId known).
 *   It must be cancelled (payments.cancelCheckout) before this cart gets another number.
 *
 * Pure functions plus a small localStorage adapter, so a reload keeps the attempt.
 */

export type AttemptStatus = 'fresh' | 'sent' | 'pending'

export interface SaleAttempt {
  number: string
  /** What the cart looked like when the number was given (see cartFingerprint). */
  fingerprint: string
  status: AttemptStatus
  /** The method of the last checkout sent with this number. */
  method?: string
  /** The waiting checkout's payment, when status is 'pending'. */
  paymentId?: string
  createdAt: number
}

export type AttemptEvent =
  /** A checkout request with this number left the device. */
  | { type: 'sent'; number: string; method: string }
  /** The server answered and refused it: nothing was recorded under this number. */
  | { type: 'refused'; number: string }
  /** The server answered with a checkout waiting to be paid. */
  | { type: 'pending'; number: string; method: string; paymentId: string }
  /**
   * The number is used up: its waiting checkout was cancelled, or the server holds another sale under it (a cart
   * changed after an unanswered checkout that did get through). The cart gets a new number.
   */
  | { type: 'retired'; number: string }

export interface CartShape {
  outletId: string
  items: Array<{ productId: string; quantity: number; unitPrice: number }>
  discount: number
  promoCode?: string | null
  customerId?: string | null
  total: number
}

/** A stable text for the cart's content: the same cart gives the same text whatever the order of its lines. */
export function cartFingerprint(cart: CartShape): string {
  const items = [...cart.items]
    .map((i) => `${i.productId}:${i.quantity}:${i.unitPrice}`)
    .sort()
    .join(',')
  return [cart.outletId, items, cart.discount, cart.promoCode ?? '', cart.customerId ?? '', cart.total].join('|')
}

function freshAttempt(fingerprint: string, makeNumber: () => string, now: number): SaleAttempt {
  return { number: makeNumber(), fingerprint, status: 'fresh', createdAt: now }
}

/**
 * The attempt to pay this cart with. The same cart keeps its number; a changed cart gets a new number only when the
 * old one never reached the server (fresh). A sent or pending attempt keeps its number: the caller resolves a
 * pending one (cancelCheckout) and then calls `afterEvent(.., retired)`.
 */
export function attemptForCheckout(
  prev: SaleAttempt | null,
  fingerprint: string,
  makeNumber: () => string,
  now: number = Date.now(),
): SaleAttempt {
  if (!prev) return freshAttempt(fingerprint, makeNumber, now)
  if (prev.fingerprint === fingerprint || prev.status !== 'fresh') return prev
  return freshAttempt(fingerprint, makeNumber, now)
}

/**
 * The attempt an offline cash payment is queued under.
 * - Nothing sent, or a cash checkout whose answer was lost: the same number (the server returns the stored sale if
 *   the online one got through).
 * - A QRIS/transfer/e-wallet checkout was started with this number: the customer now pays cash, so the cash sale
 *   takes a new number and the old checkout is cancelled once online (`cancelPaymentId`, when it is known).
 *   Queuing cash under the number of a waiting QRIS would only bring back the unpaid QRIS sale.
 */
export function attemptForOfflineCash(
  prev: SaleAttempt | null,
  fingerprint: string,
  makeNumber: () => string,
  now: number = Date.now(),
): { attempt: SaleAttempt; cancelPaymentId?: string } {
  if (prev && prev.status !== 'fresh' && prev.method && prev.method !== 'cash') {
    return { attempt: freshAttempt(fingerprint, makeNumber, now), cancelPaymentId: prev.paymentId }
  }
  return { attempt: attemptForCheckout(prev, fingerprint, makeNumber, now) }
}

/** The attempt after something happened to a checkout. Events for another number (a late answer) change nothing. */
export function afterEvent(
  prev: SaleAttempt | null,
  event: AttemptEvent,
  makeNumber: () => string,
  now: number = Date.now(),
): SaleAttempt | null {
  if (!prev || prev.number !== event.number) return prev
  switch (event.type) {
    case 'sent':
      // A pending checkout stays pending: sending it again (another method) only replays it.
      return prev.status === 'pending' ? prev : { ...prev, status: 'sent', method: event.method }
    case 'refused':
      // The server answered no: nothing is recorded under this number, unless a checkout already waits on it.
      return prev.status === 'pending' ? prev : { ...prev, status: 'fresh', method: undefined }
    case 'pending':
      return { ...prev, status: 'pending', method: event.method, paymentId: event.paymentId }
    case 'retired':
      return freshAttempt(prev.fingerprint, makeNumber, now)
  }
}

/** Whether a late answer for `number` still belongs to the sale being paid. */
export function isCurrentAttempt(attempt: SaleAttempt | null, number: string | undefined): boolean {
  return !!attempt && !!number && attempt.number === number
}

/**
 * Whether the server answered a sale with another, earlier one stored under the same number (another total, or a
 * checkout still waiting to be paid): the number was carried over from an unanswered checkout that got through.
 */
export function isOtherSale(
  result: { replayed?: boolean; transaction?: { totalAmount?: number; status?: string } | null },
  expectedTotal: number,
): boolean {
  if (!result.replayed || !result.transaction) return false
  const total = Number(result.transaction.totalAmount)
  if (Number.isFinite(total) && Math.abs(total - expectedTotal) >= 1) return true
  return result.transaction.status === 'pending'
}

// ─── Storage ────────────────────────────────────────────────────────────────

const KEY = 'lakupos-sale-attempt'

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function isAttempt(value: unknown): value is SaleAttempt {
  const v = value as SaleAttempt | null
  return (
    !!v &&
    typeof v.number === 'string' &&
    typeof v.fingerprint === 'string' &&
    (v.status === 'fresh' || v.status === 'sent' || v.status === 'pending')
  )
}

export function loadAttempt(storage: StorageLike | null = defaultStorage()): SaleAttempt | null {
  try {
    const raw = storage?.getItem(KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isAttempt(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function saveAttempt(attempt: SaleAttempt | null, storage: StorageLike | null = defaultStorage()): void {
  try {
    if (attempt) storage?.setItem(KEY, JSON.stringify(attempt))
    else storage?.removeItem(KEY)
  } catch {
    /* storage full or blocked: the attempt still lives in memory */
  }
}
