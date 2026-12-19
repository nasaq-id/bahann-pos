import type {
  TransactionRepository,
  TransactionFilters,
  TransactionWithRelations,
  TransactionSummary,
  TransactionEvent,
} from '@/domain/repositories/TransactionRepository'
import { AppError } from '@/shared/exceptions/AppError'

export interface PlanUsage {
  plan: string
  limit: number | null
  count: number
  remaining: number | null
  isAtLimit: boolean
}

export class ListTransactionsUseCase {
  constructor(private readonly transactionRepo: TransactionRepository) {}

  async getPlanUsage(outletId: string, plan: string, planLimits: Record<string, number>): Promise<PlanUsage> {
    const limit = planLimits[plan] ?? 100
    const now = new Date()
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
    const count = await this.transactionRepo.countByOutletSince(outletId, startOfMonth)

    return {
      plan,
      limit: limit === Infinity ? null : limit,
      count,
      remaining: limit === Infinity ? null : Math.max(0, limit - count),
      isAtLimit: limit !== Infinity && count >= limit,
    }
  }

  async getById(id: string, tenantOutletIds: string[]): Promise<TransactionWithRelations> {
    const transaction = await this.transactionRepo.findById(id)

    if (!transaction || !tenantOutletIds.includes(transaction.outletId)) {
      throw new AppError('Transaction not found', 404)
    }

    return transaction
  }

  /** A sale's append-only history, for a sale at one of the user's outlets. */
  async getHistory(id: string, tenantId: string, tenantOutletIds: string[]): Promise<TransactionEvent[]> {
    const transaction = await this.getById(id, tenantOutletIds)
    return this.transactionRepo.findEvents(tenantId, transaction.id)
  }

  async list(
    tenantOutletIds: string[],
    filters: TransactionFilters,
  ): Promise<{ transactions: TransactionWithRelations[]; total: number }> {
    if (tenantOutletIds.length === 0) return { transactions: [], total: 0 }
    return this.transactionRepo.findByOutletIds(tenantOutletIds, filters)
  }

  async getSummary(
    tenantOutletIds: string[],
    outletId: string | undefined,
    dateFrom: string,
    dateTo: string,
  ): Promise<TransactionSummary> {
    if (tenantOutletIds.length === 0) {
      return {
        totalTransactions: 0,
        completedTransactions: 0,
        voidedTransactions: 0,
        refundedTransactions: 0,
        totalRevenue: 0,
        totalDiscounts: 0,
        cashSales: 0,
        cardSales: 0,
        transferSales: 0,
        ewalletSales: 0,
      }
    }

    const [transactions, refunds] = await Promise.all([
      this.transactionRepo.findByOutletIdsForSummary(tenantOutletIds, outletId, dateFrom, dateTo),
      this.transactionRepo.findRefundsForSummary(tenantOutletIds, outletId, dateFrom, dateTo),
    ])
    // A sale counts on its day; a refund on the day it was made (it may refund a sale from another period).
    const sold = transactions.filter((t) => t.status === 'completed' || t.status === 'refunded')
    const net = (method?: string) =>
      sold.filter((t) => !method || t.paymentMethod === method).reduce((sum, t) => sum + t.totalAmount, 0) -
      refunds.filter((r) => !method || r.paymentMethod === method).reduce((sum, r) => sum + r.amount, 0)

    return {
      totalTransactions: transactions.length,
      completedTransactions: transactions.filter((t) => t.status === 'completed').length,
      voidedTransactions: transactions.filter((t) => t.status === 'voided').length,
      refundedTransactions: transactions.filter((t) => t.status === 'refunded').length,
      totalRevenue: net(),
      totalDiscounts: sold.reduce((sum, t) => sum + t.discountAmount, 0),
      cashSales: net('cash'),
      cardSales: net('card'),
      transferSales: net('transfer'),
      ewalletSales: net('ewallet'),
    }
  }
}
