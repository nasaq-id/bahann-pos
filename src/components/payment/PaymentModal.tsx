/**
 * Payment Modal
 *
 * Main payment flow component that handles:
 * - Payment method selection
 * - QRIS display
 * - Bank transfer display
 * - Payment confirmation
 */

'use client'

import { useState } from 'react'
import { Check } from 'lucide-react'
import { TRPCClientError } from '@trpc/client'
import { Modal } from '@/components/ui/Modal'
import { Banner } from '@/components/ui/Banner'
import { Button } from '@/components/ui/Button'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { PaymentMethodSelector, type PaymentMethod } from './PaymentMethodSelector'
import { QRISDisplay } from './QRISDisplay'
import { BankTransferDisplay } from './BankTransferDisplay'
import { CashPaymentDisplay } from './CashPaymentDisplay'
import { EWalletDisplay } from './EWalletDisplay'
import { CardPaymentDisplay } from './CardPaymentDisplay'
import { trpc } from '@/lib/trpc/client'
import type { DiscountReason, ManualDiscount } from '@/domain/sales/manualDiscount'
import { friendlyError } from '@/lib/errors/friendlyError'
import type { AttemptEvent } from '@/lib/pos/saleAttempt'
import { formatCurrency } from '@/lib/utils'

type CheckoutItem = {
  productId: string
  productName?: string
  productSku?: string
  quantity: number
  unitPrice?: number
  priceOverride?: { unitPrice: number; reason: DiscountReason; note?: string | null }
}

type PaymentResult = {
  paymentId: string
  status: string | null
  method: PaymentMethod
  amount: number
  transactionId: string
  transactionNumber: string
  /** When the server recorded the sale. */
  createdAt?: string | Date
  qrisImage?: string
  qrisString?: string
  qrisAmount?: number
  uniqueCode?: number
  bankAccountId?: string
  displayDetails?: Record<string, unknown> | null
  expiresAt?: Date
  loyalty?: LoyaltyOutcome | null
}

/** Stamp-card result of a workshop sale (see src/server/lib/workshopSale.ts). */
export type LoyaltyOutcome = { awarded: boolean; balance?: number; required?: number; vouchers?: string[] }

/** What the receipt needs about a finished payment. */
export interface PaidTransaction {
  id: string
  number: string
  /** Cash handed over (the total for non-cash methods). */
  amountPaid: number
  change: number
  /** When the server recorded the sale: the receipt prints it, as a reprint does. */
  createdAt?: string | Date
}

/** A checkout left waiting (QRIS/transfer/e-wallet), handed to onAbandonPending. */
export interface AbandonedCheckout {
  method: PaymentMethod
  transactionId: string
  transactionNumber: string
  amount: number
  /** The server holds another sale under this number (see `carriedOver`): not this cart's checkout. */
  otherSale?: boolean
}

interface PaymentModalProps {
  transactionId: string
  outletId: string
  shiftId: string
  deviceId?: string | null
  amount: number
  items: CheckoutItem[]
  discountAmount?: number
  /** The promotion's code: the server prices its discount (discountAmount is only shown). */
  promotionCode?: string
  /** The cashier's amount off the whole sale, with its reason (not for service notes). */
  manualDiscount?: ManualDiscount | null
  notes?: string
  customerName?: string
  customerPhone?: string
  /** Paying a workshop service note: the server takes items, prices and discount from the note. */
  serviceOrderId?: string
  voucherCode?: string
  /** A member chosen at the quick cashier. */
  customerId?: string
  /**
   * Called when the cashier leaves without paying a checkout that was already started. The modal waits for a
   * returned promise (the cancellation) before it lets the cashier pick a method again.
   */
  onAbandonPending?: (paymentId: string, checkout: AbandonedCheckout) => void | Promise<void>
  /** What happens to the transaction number (sent, refused, waiting, used up): see src/lib/pos/saleAttempt.ts. */
  onAttemptChange?: (event: AttemptEvent) => void
  /**
   * The number was kept from a cart that has changed since (its checkout got no answer). A server answer with
   * another total means that earlier sale got through: the number is retired and the cashier confirms again.
   */
  carriedOver?: boolean
  /** Offered while a payment waits for the connection: record it as an offline cash sale instead (same number). */
  onSwitchOffline?: () => void
  isOpen: boolean
  onClose: () => void
  onSuccess: (
    paymentId: string,
    paymentMethod: PaymentMethod,
    transaction?: PaidTransaction,
    loyalty?: LoyaltyOutcome | null,
  ) => void
  onError?: (error: string) => void
}

type PaymentStep = 'method' | 'processing' | 'cash' | 'card' | 'qris' | 'bank_transfer' | 'ewallet' | 'completed'

function getErrorMessage(error: unknown, fallback: string) {
  const message = (error as { message?: string } | null)?.message ?? ''
  if (message === 'QRIS_REFERENCE_REQUIRED')
    return 'Isi kode referensi dari notifikasi pembayaran (minimal 4 karakter).'
  const used = /^QRIS_REFERENCE_USED:(.+)$/.exec(message)
  if (used) return `Kode referensi ini sudah dipakai untuk nota ${used[1]}. Cek lagi notifikasi pembayarannya.`
  return friendlyError(error, fallback)
}

export function PaymentModal({
  transactionId,
  outletId,
  shiftId,
  deviceId,
  amount,
  items,
  discountAmount = 0,
  promotionCode,
  manualDiscount,
  notes,
  customerName,
  customerPhone,
  serviceOrderId,
  voucherCode,
  customerId,
  onAbandonPending,
  onAttemptChange,
  carriedOver,
  onSwitchOffline,
  isOpen,
  onClose,
  onSuccess,
  onError,
}: PaymentModalProps) {
  const { t } = useLanguage()
  const [step, setStep] = useState<PaymentStep>('method')
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>('cash')
  const [paymentResult, setPaymentResult] = useState<PaymentResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>('')
  const startCheckout = trpc.payments.startCheckout.useMutation()
  const confirmCheckout = trpc.payments.confirmCheckout.useMutation()

  // Opened again: start from the methods, unless a payment is still on its way (it keeps its screen and outcome).
  const [wasOpen, setWasOpen] = useState(isOpen)
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen && !loading) {
      setStep('method')
      setSelectedMethod('cash')
      setPaymentResult(null)
      setError('')
    }
  }

  if (!isOpen) return null

  // A request waits for the connection (React Query pauses mutations while offline and sends them when it is back).
  const waitingForNetwork = startCheckout.isPaused || confirmCheckout.isPaused

  const startPayment = async (method: PaymentMethod, amountPaid?: number, extraNote?: string) => {
    if (!outletId || !shiftId) {
      throw new Error('Shift kasir belum aktif. Buka shift sebelum checkout online.')
    }

    const number = transactionId
    onAttemptChange?.({ type: 'sent', number, method })
    try {
      return await sendCheckout(method, amountPaid, extraNote)
    } catch (err) {
      // The server answered and refused: nothing is recorded under this number. No answer: it may be.
      if (answered(err)) onAttemptChange?.({ type: 'refused', number })
      throw err
    }
  }

  const sendCheckout = (method: PaymentMethod, amountPaid?: number, extraNote?: string) =>
    startCheckout.mutateAsync({
      transactionId,
      outletId,
      shiftId,
      deviceId: deviceId ?? undefined,
      method,
      amountPaid,
      items,
      discountAmount,
      promotionCode,
      manualDiscount: manualDiscount ?? undefined,
      notes: [notes, extraNote].filter(Boolean).join(' | ') || undefined,
      customerName,
      customerPhone,
      serviceOrderId,
      voucherCode,
      customerId,
    })

  /**
   * Checks the server's answer belongs to this cart. Returns false (and says why) when the number holds something
   * else: a sale of another total recorded by an earlier, unanswered attempt, or a waiting checkout of another
   * method that a cash or card payment cannot complete.
   */
  const acceptResult = async (result: PaymentResult, method: PaymentMethod): Promise<boolean> => {
    const number = transactionId
    const checkout: AbandonedCheckout = {
      method,
      transactionId: result.transactionId,
      transactionNumber: result.transactionNumber,
      amount: Number(result.amount),
    }
    if (carriedOver && Math.abs(Number(result.amount) - amount) >= 1) {
      if (result.status === 'pending') await onAbandonPending?.(result.paymentId, { ...checkout, otherSale: true })
      onAttemptChange?.({ type: 'retired', number })
      setError(
        t('payment.attempt.otherSale')
          .replace('{number}', result.transactionNumber || number)
          .replace('{amount}', formatCurrency(Number(result.amount))),
      )
      return false
    }
    const instant = method === 'cash' || method === 'debit' || method === 'credit'
    if (instant && result.status !== 'paid') {
      // This number already holds a QRIS/transfer checkout: it is cancelled (or turns out paid), then the cart
      // gets a new number.
      if (result.status === 'pending') await onAbandonPending?.(result.paymentId, checkout)
      onAttemptChange?.({ type: 'retired', number })
      setError(t('payment.attempt.replacedPending'))
      return false
    }
    if (!instant && result.status === 'pending') {
      onAttemptChange?.({ type: 'pending', number, method, paymentId: result.paymentId })
    }
    return true
  }

  const handleMethodSelect = async (method: PaymentMethod) => {
    setSelectedMethod(method)

    // Cash — show change calculator first
    if (method === 'cash') {
      setStep('cash')
      return
    }

    // Debit/credit: the amount to key into the EDC, then the cashier confirms the card was approved. Nothing is
    // recorded on the tile itself (a mis-tap next to Tunai, or a declined card, must not book a paid sale).
    if (method === 'debit' || method === 'credit') {
      setStep('card')
    }
  }

  const processInstantPayment = async (method: PaymentMethod, cashGiven?: number, extraNote?: string) => {
    if (loading) return
    setLoading(true)
    setError('')

    try {
      const amountPaid = cashGiven ?? amount
      // Only cash says how much was handed over; any other method is charged the total by the server.
      const result = await startPayment(method, cashGiven, extraNote)
      if (!(await acceptResult(result, method))) return

      setPaymentResult(result)
      setStep('completed')

      // Auto-close and trigger success after 1 second
      setTimeout(() => {
        onSuccess(
          result.paymentId,
          method,
          {
            id: result.transactionId,
            number: result.transactionNumber,
            amountPaid,
            change: Math.max(0, amountPaid - amount),
            createdAt: result.createdAt,
          },
          result.loyalty,
        )
        resetState()
        onClose()
      }, 1000)
    } catch (err: unknown) {
      const errorMsg = answered(err)
        ? getErrorMessage(err, 'Gagal memproses pembayaran')
        : t('payment.attempt.unknown').replace('{number}', transactionId)
      setError(errorMsg)
      onError?.(errorMsg)
    } finally {
      setLoading(false)
    }
  }

  const processQRISPayment = async () => {
    setLoading(true)
    setError('')

    try {
      const result = await startPayment('qris')
      if (!(await acceptResult(result, 'qris'))) return

      setPaymentResult(result)
      setStep('qris')
    } catch (err: unknown) {
      const errorMsg = getErrorMessage(err, 'Gagal generate QRIS')
      setError(errorMsg)
      onError?.(errorMsg)
    } finally {
      setLoading(false)
    }
  }

  const processBankTransfer = async () => {
    setLoading(true)
    setError('')

    try {
      const result = await startPayment('bank_transfer')
      if (!(await acceptResult(result, 'bank_transfer'))) return

      setPaymentResult(result)
      setStep('bank_transfer')
    } catch (err: unknown) {
      const errorMsg = getErrorMessage(err, 'Gagal memproses transfer bank')
      setError(errorMsg)
      onError?.(errorMsg)
    } finally {
      setLoading(false)
    }
  }

  const processEWalletPayment = async () => {
    setLoading(true)
    setError('')

    try {
      const result = await startPayment('ewallet')
      if (!(await acceptResult(result, 'ewallet'))) return

      setPaymentResult(result)
      setStep('ewallet')
    } catch (err: unknown) {
      const errorMsg = getErrorMessage(err, 'Gagal memproses pembayaran e-wallet')
      setError(errorMsg)
      onError?.(errorMsg)
    } finally {
      setLoading(false)
    }
  }

  const handleConfirmPayment = async (reference?: string) => {
    if (!paymentResult) return

    setLoading(true)
    setError('')

    try {
      const confirmed = await confirmCheckout.mutateAsync({
        paymentId: paymentResult.paymentId,
        ...(reference ? { reference } : {}),
      })

      setStep('completed')

      setTimeout(() => {
        onSuccess(
          paymentResult.paymentId,
          selectedMethod,
          {
            id: paymentResult.transactionId,
            number: paymentResult.transactionNumber,
            amountPaid: amount,
            change: 0,
            createdAt: paymentResult.createdAt,
          },
          confirmed.loyalty,
        )
        resetState()
        onClose()
      }, 1500)
    } catch (err: unknown) {
      const errorMsg = getErrorMessage(err, 'Gagal konfirmasi pembayaran')
      setError(errorMsg)
      onError?.(errorMsg)
    } finally {
      setLoading(false)
    }
  }

  // Back to the first step with nothing kept. The modal stays mounted between sales (it only renders null while
  // closed), so a finished payment must not be left in state: the next sale's Bayar would open on the old
  // "Pembayaran berhasil" screen.
  const resetState = () => {
    setStep('method')
    setSelectedMethod('cash')
    setPaymentResult(null)
    setError('')
  }

  const handleCancel = async () => {
    const waiting = paymentResult && paymentResult.status !== 'paid' && step !== 'completed' ? paymentResult : null
    resetState()
    if (!waiting) return
    setLoading(true)
    try {
      await onAbandonPending?.(waiting.paymentId, {
        method: waiting.method,
        transactionId: waiting.transactionId,
        transactionNumber: waiting.transactionNumber,
        amount: Number(waiting.amount),
      })
    } catch (err: unknown) {
      setError(getErrorMessage(err, t('payment.attempt.cancelFailed')))
    } finally {
      setLoading(false)
    }
  }

  const handleClose = () => {
    void handleCancel()
    onClose()
  }

  const titles: Record<typeof step, string> = {
    method: t('payment.title.method'),
    processing: t('payment.title.method'),
    qris: t('payment.title.qris'),
    cash: t('payment.title.cash'),
    card: t(selectedMethod === 'credit' ? 'payment.title.credit' : 'payment.title.debit'),
    bank_transfer: t('payment.title.transfer'),
    ewallet: t('payment.title.ewallet'),
    completed: t('payment.title.done'),
  }
  const next = {
    qris: { run: processQRISPayment, label: t('payment.next.qris') },
    bank_transfer: { run: processBankTransfer, label: t('payment.next.transfer') },
    ewallet: { run: processEWalletPayment, label: t('payment.next.ewallet') },
  } as const
  const nextStep = selectedMethod && selectedMethod in next ? next[selectedMethod as keyof typeof next] : null

  return (
    <Modal isOpen onClose={handleClose} title={titles[step]} size="xl">
      {waitingForNetwork && (
        <Banner
          tone="warning"
          className="relative z-20 mb-4"
          action={
            onSwitchOffline && startCheckout.isPaused && selectedMethod === 'cash' ? (
              <Button variant="outline" size="sm" onClick={onSwitchOffline}>
                {t('payment.attempt.recordOffline')}
              </Button>
            ) : undefined
          }
        >
          {t('payment.attempt.waitingNetwork').replace('{number}', transactionId)}
        </Banner>
      )}
      {error && (
        <Banner tone="danger" className="mb-4">
          {error}
        </Banner>
      )}

      {/* Step: Method Selection */}
      {step === 'method' && (
        <div className="space-y-4 md:space-y-6">
          <PaymentMethodSelector
            value={selectedMethod}
            onChange={handleMethodSelect}
            amount={amount}
            disabled={loading}
          />
          {nextStep && (
            <Button size="xl" fullWidth onClick={nextStep.run} loading={loading}>
              {nextStep.label}
            </Button>
          )}
        </div>
      )}

      {/* Step: QRIS Display */}
      {step === 'qris' && paymentResult && (
        <QRISDisplay
          qrisImage={paymentResult.qrisImage!}
          qrisString={paymentResult.qrisString}
          amount={paymentResult.qrisAmount ?? amount}
          uniqueCode={paymentResult.uniqueCode ?? 0}
          transactionId={paymentResult.transactionNumber || transactionId}
          loading={loading}
          onCancel={handleCancel}
          onConfirm={(reference) => handleConfirmPayment(reference)}
        />
      )}

      {/* Step: Cash */}
      {step === 'cash' && (
        <CashPaymentDisplay
          amount={amount}
          loading={loading}
          onCancel={handleCancel}
          onConfirm={(cashGiven) => processInstantPayment('cash', cashGiven)}
        />
      )}

      {/* Step: Card on the EDC */}
      {step === 'card' && (selectedMethod === 'debit' || selectedMethod === 'credit') && (
        <CardPaymentDisplay
          method={selectedMethod}
          amount={amount}
          loading={loading}
          onCancel={handleCancel}
          onConfirm={(code) =>
            processInstantPayment(
              selectedMethod,
              undefined,
              code ? t('payment.card.noteLine').replace('{code}', code) : undefined,
            )
          }
        />
      )}

      {/* Step: E-Wallet Display */}
      {step === 'ewallet' && paymentResult && (
        <EWalletDisplay
          phone={typeof paymentResult.displayDetails?.phone === 'string' ? paymentResult.displayDetails.phone : null}
          amount={amount}
          transactionId={transactionId}
          expiresAt={paymentResult.expiresAt}
          onCancel={handleCancel}
          onConfirm={() => handleConfirmPayment()}
        />
      )}

      {/* Step: Bank Transfer Display */}
      {step === 'bank_transfer' && paymentResult && (
        <BankTransferDisplay
          bankAccount={paymentResult.displayDetails}
          amount={amount}
          transactionId={transactionId}
          expiresAt={paymentResult.expiresAt}
          onCancel={handleCancel}
          onConfirm={() => handleConfirmPayment()}
        />
      )}

      {/* Step: Completed (the title already says it) */}
      {step === 'completed' && (
        <div className="py-6 text-center md:py-8">
          <Check className="mx-auto mb-3 h-12 w-12 text-success" aria-hidden />
          <p className="text-muted">{t('payment.confirmed')}</p>
        </div>
      )}

      {/* Loading Overlay */}
      {loading && step !== 'method' && (
        <div className="absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-white/80">
          <div className="text-center">
            <div className="mx-auto mb-4 h-14 w-14 animate-spin rounded-full border-4 border-primary border-t-transparent" />
            <p className="font-medium text-muted">
              {waitingForNetwork ? t('payment.attempt.waitingShort') : t('payment.processing')}
            </p>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** Whether the server answered (with an HTTP status): no answer means the request may or may not have been recorded. */
function answered(err: unknown): boolean {
  if (err instanceof TRPCClientError) return !!(err.data as { httpStatus?: number } | undefined)?.httpStatus
  return !(err instanceof TypeError)
}
