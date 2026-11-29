import type { Transaction, TransactionItem } from '../entities/Transaction'

export interface TransactionFilters {
  outletId?: string
  status?: string
  dateFrom?: string
  dateTo?: string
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

/** One entry of a sale's append-only history. */
export interface TransactionEvent {
  seq: number
  type: 'SALE_CREATED' | 'SALE_COMPLETED' | 'SALE_VOIDED' | 'STOCK_SHORTAGE' | 'LEGACY_SNAPSHOT'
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
   * Writes a sale and its items in one database transaction; a completed sale also moves stock and daily sales
   * there. A transactionId the tenant already used returns that sale as replayed and writes nothing.
   * Throws InsufficientStockError for a short tracked line unless allowShortStock.
   * createdAt is set only for a sale made offline and recorded later.
   */
  createSale(
    transaction: Omit<Transaction, 'id' | 'createdAt'> & { createdAt?: Date },
    items: Omit<TransactionItem, 'id' | 'transactionId' | 'tenantId'>[],
    allowShortStock: boolean,
  ): Promise<{ id: string; replayed: boolean; shortages: StockShortage[] }>
  /** A pending sale becomes completed, with its stock and daily sales, in one database transaction. */
  finalizeSale(tenantId: string, id: string, amountPaid: number | undefined, actorId: string): Promise<{ alreadyCompleted: boolean; shortages: StockShortage[] }>
  /**
   * Voids a sale in one database transaction; a completed one gives back its stock and daily sales. Returns its
   * previous status. operationId (the approval) keeps a retried void from recording its event twice.
   */
  voidSale(tenantId: string, id: string, reason: string, voidedBy: string, operationId?: string): Promise<string>
  /** The sale's append-only history (transaction_events), oldest first. */
  findEvents(tenantId: string, id: string): Promise<TransactionEvent[]>
  findById(id: string): Promise<TransactionWithRelations | null>
  findByTransactionId(transactionId: string): Promise<TransactionWithRelations | null>
  findByOutletIds(outletIds: string[], filters: TransactionFilters): Promise<{ transactions: TransactionWithRelations[]; total: number }>
  findByOutletIdsForSummary(outletIds: string[], outletId: string | undefined, dateFrom: string, dateTo: string): Promise<Transaction[]>
  updateToRefunded(id: string, reason: string, refundedBy: string, refundAmount: number): Promise<void>
  countByOutletSince(outletId: string, since: string): Promise<number>
}
