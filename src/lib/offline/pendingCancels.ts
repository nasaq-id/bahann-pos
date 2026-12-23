/**
 * Waiting QRIS/transfer/e-wallet checkouts of the quick cashier that the cashier left without payment.
 *
 * payments.cancelCheckout returns the checkout's reserved stock. Offline, the cancellation is kept here and sent
 * when the connection is back (SyncManager runs flushPendingCancels). If the customer had paid meanwhile the server
 * answers `alreadyPaid` and cancels nothing; the page is told through the `checkout-paid-after-cancel` event, so
 * the cashier sees that sale as paid.
 */
import { TRPCClientError } from '@trpc/client'
import { vanillaTrpc } from '@/lib/trpc/client'
import { logger } from '@/lib/logger'

const KEY = 'lakupos-pending-cancels'

export interface PendingCancel {
  paymentId: string
  /** The sale's number, to tell the cashier which one was paid. */
  number?: string
  reason?: string
  at: number
}

export interface CancelOutcome {
  cancelled: boolean
  alreadyPaid: boolean
  transactionId: string
}

/** No answer, or a server fault: worth sending again later. A 4xx (not found, not pending) is final. */
function worthRetrying(err: unknown): boolean {
  if (err instanceof TRPCClientError) {
    const status = (err.data as { httpStatus?: number } | undefined)?.httpStatus
    return !status || status >= 500 || status === 401 || status === 408 || status === 412 || status === 429
  }
  return true
}

function read(): PendingCancel[] {
  try {
    const raw = localStorage.getItem(KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(list) ? (list as PendingCancel[]).filter((c) => typeof c?.paymentId === 'string') : []
  } catch {
    return []
  }
}

function write(list: PendingCancel[]) {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list))
    else localStorage.removeItem(KEY)
  } catch {
    /* blocked storage: nothing more to do */
  }
}

function remember(cancel: PendingCancel) {
  const list = read().filter((c) => c.paymentId !== cancel.paymentId)
  write([...list, cancel])
}

function forget(paymentId: string) {
  write(read().filter((c) => c.paymentId !== paymentId))
}

export function pendingCancelCount(): number {
  return typeof localStorage === 'undefined' ? 0 : read().length
}

function announcePaid(cancel: PendingCancel, outcome: CancelOutcome) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent('checkout-paid-after-cancel', {
      detail: { paymentId: cancel.paymentId, number: cancel.number, transactionId: outcome.transactionId },
    }),
  )
}

/**
 * Cancels a waiting checkout now, or keeps it to cancel once online. Resolves with the server's answer, or null
 * when it could not be reached or failed (kept for later). A refusal (the checkout is gone) is dropped and thrown.
 */
export async function cancelPendingCheckout(cancel: Omit<PendingCancel, 'at'>): Promise<CancelOutcome | null> {
  const entry: PendingCancel = { ...cancel, at: Date.now() }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    remember(entry)
    return null
  }
  try {
    const outcome = await vanillaTrpc.payments.cancelCheckout.mutate({
      paymentId: cancel.paymentId,
      ...(cancel.reason ? { reason: cancel.reason } : {}),
    })
    forget(cancel.paymentId)
    return outcome
  } catch (err) {
    if (worthRetrying(err)) {
      remember(entry)
      return null
    }
    forget(cancel.paymentId)
    throw err
  }
}

/** Sends the cancellations kept offline. Each answered one leaves the list; a paid one is announced. */
export async function flushPendingCancels(): Promise<number> {
  if (typeof localStorage === 'undefined') return 0
  let sent = 0
  for (const cancel of read()) {
    try {
      const outcome = await vanillaTrpc.payments.cancelCheckout.mutate({
        paymentId: cancel.paymentId,
        ...(cancel.reason ? { reason: cancel.reason } : {}),
      })
      forget(cancel.paymentId)
      sent++
      if (outcome.alreadyPaid) announcePaid(cancel, outcome)
    } catch (err) {
      if (worthRetrying(err)) continue
      // Refused (not found, not pending): nothing left to cancel.
      forget(cancel.paymentId)
      logger.warn('A kept checkout cancellation was refused', {
        paymentId: cancel.paymentId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return sent
}
