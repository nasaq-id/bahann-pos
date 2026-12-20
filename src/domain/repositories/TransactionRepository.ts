import type { Transaction, TransactionItem } from '../entities/Transaction'

export interface TransactionFilters {
  outletId?: string
  status?: string
  dateFrom?: string
  dateTo?: string
  /** Part of the sale number (also the number an offline sale was given on the device), letters, digits and '-'. */
  search?: string
  limit?: number
  offset?: number
}

export interface TransactionWithRelations extends Transaction {
  items: TransactionItem[]
  outlet?: { id: string; name: string; address?: string }
  cashier?: { id: string; name: string; email?: string }
}

export interface TransactionSummary {
  totalTransactions: number
  completedTransactions: number
  voidedTransactions: number
  refundedTransactions: number
  totalRevenue: number
  totalDiscounts: number
  cashSales: number
  cardSales: number
  transferSales: number
  ewalletSales: number
}

/** The stamp-card result of a paid sale, as loyalty_award_stamps returns it. */
export interface LoyaltyOutcome {
  awarded: boolean
  balance?: number
  required?: number
  vouchers?: string[]
}

export interface CheckoutWrite {
  transaction: Omit<Transaction, 'id' | 'createdAt'> & {
    createdAt?: Date
    customerId?: string | null
    vehicleId?: string | null
    serviceOrderId?: string | null
    voucherId?: string | null
    voucherDiscount?: number
  }
  items: Omit<TransactionItem, 'id' | 'transactionId' | 'tenantId'>[]
  payment: {
    /** Cash and card: paid now. QRIS and transfers wait for confirmation. */
    instant: boolean
    methodCode: string
    paymentMethodId: string | null
    qrisContent?: string | null
    expiresAt?: Date | null
    customerName?: string | null
    customerPhone?: string | null
    notes?: string | null
  }
  /** Paying a service note; the voucher is claimed inside the checkout. */
  note?: { serviceOrderId: string; customerId: string | null; voucher: { id: string; code: string } | null } | null
  promotion?: { promotionId: string; discount: number; enforceLimit: boolean } | null
  allowShortStock: boolean
  actorId: string
}

export interface CheckoutWriteResult {
  id: string
  replayed: boolean
  shortages: StockShortage[]
  paymentId: string | null
  paymentStatus: string | null
  amount: number
  loyalty: LoyaltyOutcome | null
}

/** One entry of a sale's append-only history. */
export interface TransactionEvent {
  seq: number
  type:
    | 'SALE_CREATED'
    | 'SALE_COMPLETED'
    | 'SALE_VOIDED'
    | 'STOCK_SHORTAGE'
    | 'LEGACY_SNAPSHOT'
    | 'PAYMENT_RECORDED'
    | 'PAYMENT_CONFIRMED'
    | 'LOYALTY_PENDING'
    | 'PROMO_APPLIED'
    | 'APPROVAL_REQUESTED'
    | 'APPROVAL_REJECTED'
    | 'REFUND_ISSUED'
    | 'EXCHANGE_ISSUED'
  actorId: string | null
  actorName: string | null
  occurredAt: Date
  recordedAt: Date
  reason: string | null
  changes: Record<string, unknown> | null
  snapshot: Record<string, unknown>
}

/** A line of an already paid sale that was short: stock went down to 0 instead. */
export interface StockShortage {
  productId: string
  productName: string
  available: number
  sold: number
}

export interface TransactionRepository {
  /**
   * One checkout in one database transaction (pos_checkout): the sale and its items, its note, voucher and promo,
   * its payment, and for an instant payment also completion, stock, daily sales, the note closed and the stamp.
   * A transactionId the tenant already used returns that sale and its payment as replayed and writes nothing.
   * Throws InsufficientStockError for a short tracked line unless allowShortStock.
   */
  checkout(input: CheckoutWrite): Promise<CheckoutWriteResult>
  /** What a retried checkout gets: the sale and its first payment, nothing written. */
  replayCheckout(id: string): Promise<CheckoutWriteResult>
  /**
   * A pending payment confirmed, with the sale's completion, in one database transaction (pos_confirm_payment). With
   * a reference (a QRIS payment, migration 074) the reference is required and may pay one sale only (pos_confirm_qris).
   */
  confirmPayment(
    tenantId: string,
    paymentId: string,
    actorId: string,
    proofUrl: string | null,
    notes: string | null,
    reference?: string | null,
  ): Promise<{
    alreadyPaid: boolean
    transactionId: string
    shortages: StockShortage[]
    loyalty: LoyaltyOutcome | null
  }>
  /** Cancels a note's unpaid checkouts (all, or the one of onlyPaymentId), returning their vouchers. */
  cancelNoteCheckouts(
    tenantId: string,
    serviceOrderId: string,
    onlyPaymentId: string | null,
    actorId: string,
  ): Promise<number>
  /**
   * Voids a sale in one database transaction; a completed one gives back its stock and daily sales. Returns its
   * previous status. operationId (the approval) keeps a retried void from recording its event twice.
   */
  voidSale(tenantId: string, id: string, reason: string, voidedBy: string, operationId?: string): Promise<string>
  /** The sale's append-only history (transaction_events), oldest first. */
  findEvents(tenantId: string, id: string): Promise<TransactionEvent[]>
  findById(id: string): Promise<TransactionWithRelations | null>
  /** A sale of the tenant by its number; sale numbers are unique per tenant only. */
  findByTransactionId(tenantId: string, transactionId: string): Promise<TransactionWithRelations | null>
  findByOutletIds(
    outletIds: string[],
    filters: TransactionFilters,
  ): Promise<{ transactions: TransactionWithRelations[]; total: number }>
  /** Refunds made in the period at the outlets (by the day they were made), with the sale's payment method. */
  findRefundsForSummary(
    outletIds: string[],
    outletId: string | undefined,
    dateFrom: string,
    dateTo: string,
  ): Promise<{ amount: number; paymentMethod: string }[]>
  findByOutletIdsForSummary(
    outletIds: string[],
    outletId: string | undefined,
    dateFrom: string,
    dateTo: string,
  ): Promise<Transaction[]>
  countByOutletSince(outletId: string, since: string): Promise<number>
}
