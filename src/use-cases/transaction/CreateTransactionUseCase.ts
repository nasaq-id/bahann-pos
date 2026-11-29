import type { Transaction } from '@/domain/entities/Transaction'
import type { DailyStockRepository } from '@/domain/repositories/DailyStockRepository'
import type {
  ProductRepository,
  ProductRow,
} from '@/domain/repositories/ProductRepository'
import type { StockShortage, TransactionRepository } from '@/domain/repositories/TransactionRepository'
import { StockBehavior } from '@/domain/catalog/value-objects/stock-behavior'
import { InsufficientStockError } from '@/domain/errors/DomainException'
import { logger } from '@/lib/logger'
import {
  checkManualDiscount,
  justifyDiscount,
  type DiscountJustification,
} from '@/domain/sales/manualDiscount'

export interface CreateTransactionInput {
  tenantId: string
  transactionId?: string
  outletId: string
  cashierId: string
  deviceId?: string
  shiftId?: string
  status?: 'pending' | 'completed'
  items: {
    productId: string
    productName?: string
    productSku?: string
    quantity: number
    unitPrice?: number
    /**
     * A price agreed for this job on a workshop service note, which wins over the
     * product's list price. Only server code that read it from the note may set it;
     * checkout input schemas must never accept it from the client.
     */
    agreedUnitPrice?: number
    /** Server-set with agreedUnitPrice: why the note charged it below the list price. */
    agreedReason?: DiscountJustification | null
    /**
     * A line the cashier sold below its catalogue price, with the reason. Used only
     * when it is lower than the catalogue price; the reason is checked here.
     */
    priceOverride?: { unitPrice: number; reason?: string | null; note?: string | null }
  }[]
  paymentMethod: 'cash' | 'card' | 'transfer' | 'ewallet'
  amountPaid?: number
  /** Promo or voucher discount. */
  discountAmount: number
  /** An amount the cashier takes off the whole sale, with a reason; added to discountAmount. */
  manualDiscount?: { amount: number; reason?: string | null; note?: string | null } | null
  notes?: string
  planLimit: number | null
  currentMonthCount: number
  /** A sale made offline: when it happened. */
  occurredAt?: Date
  /**
   * A sale made offline was already paid, so a stock shortfall cannot refuse it:
   * the line takes what is left (down to 0) and the shortfall is logged.
   */
  allowShortStock?: boolean
}

export interface CreateTransactionResult {
  success: boolean
  transaction: Transaction
  transactionId: string
  replayed: boolean
}

type ResolvedTransactionItem = {
  productId: string
  productName: string
  productSku: string
  quantity: number
  unitPrice: number
  unitCost: number | null
  listPrice: number
  justification: DiscountJustification | null
}

/**
 * Records POS sales. The writes themselves happen in database functions (061_atomic_sales.sql), each in one
 * database transaction: a sale, its items, its stock and its daily sales are all written or none are, and
 * stock changes are applied under a per product lock so two sales cannot overwrite each other.
 */
export class CreateTransactionUseCase {
  constructor(
    private readonly transactionRepo: TransactionRepository,
    private readonly dailyStockRepo: DailyStockRepository,
    private readonly productRepo: ProductRepository,
  ) {}

  async execute(input: CreateTransactionInput): Promise<CreateTransactionResult> {
    if (input.transactionId) {
      const existingTransaction = await this.transactionRepo.findByTransactionId(input.transactionId)

      if (existingTransaction) {
        if (existingTransaction.outletId !== input.outletId) {
          throw new Error('Transaction ID conflict')
        }

        return {
          success: true,
          transaction: existingTransaction,
          transactionId: existingTransaction.transactionId,
          replayed: true,
        }
      }
    }

    if (input.planLimit !== null && input.currentMonthCount >= input.planLimit) {
      throw new Error(`PLAN_LIMIT_REACHED:${input.currentMonthCount}:${input.planLimit}`)
    }

    const resolvedItems = await this.resolveItems(input.items, input.tenantId)
    const subtotal = resolvedItems.reduce(
      (sum, item) => sum + item.quantity * item.unitPrice,
      0,
    )
    const taxAmount = 0
    const manual = checkManualDiscount(input.manualDiscount, subtotal - input.discountAmount)
    const discountAmount = input.discountAmount + (manual?.amount ?? 0)
    const totalAmount = subtotal - discountAmount + taxAmount
    const status = input.status ?? 'completed'
    const amountPaid = status === 'pending' ? 0 : input.amountPaid ?? totalAmount
    const changeAmount = status === 'pending' ? 0 : amountPaid - totalAmount

    if (status === 'completed' && changeAmount < 0) {
      throw new Error('Insufficient payment amount')
    }

    // POS checkouts are created pending and completed once the payment is recorded, when a shortfall can only
    // be logged. Refuse a short line here, before the payment step. A completed sale is checked again under
    // the stock lock as it moves stock.
    if (!input.allowShortStock) await this.checkStock(resolvedItems, input.outletId, input.tenantId)

    const transactionId = input.transactionId
      ?? `TRX-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`

    let sale: Awaited<ReturnType<TransactionRepository['createSale']>>
    try {
      sale = await this.transactionRepo.createSale(
        {
          transactionId,
          tenantId: input.tenantId,
          outletId: input.outletId,
          cashierId: input.cashierId,
          deviceId: input.deviceId ?? null,
          shiftId: input.shiftId ?? null,
          status,
          subtotal,
          discountAmount,
          manualDiscount: manual?.amount ?? 0,
          discountReason: manual?.reason ?? null,
          discountNote: manual?.note ?? null,
          taxAmount,
          totalAmount,
          paymentMethod: input.paymentMethod,
          amountPaid,
          changeAmount,
          notes: input.notes ?? null,
          voidReason: null,
          voidedBy: null,
          voidedAt: null,
          refundReason: null,
          refundedBy: null,
          refundedAt: null,
          refundAmount: null,
          createdAt: input.occurredAt,
        },
        resolvedItems.map((item) => ({
          productId: item.productId,
          productName: item.productName,
          productSku: item.productSku,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          lineTotal: item.quantity * item.unitPrice,
          unitCost: item.unitCost,
          listPrice: item.listPrice,
          discountReason: item.justification?.reason ?? null,
          discountNote: item.justification?.note ?? null,
        })),
        !!input.allowShortStock,
      )
    } catch (error) {
      throw withProductName(error, resolvedItems)
    }
    logShortages(sale.shortages, transactionId)

    const transaction = await this.transactionRepo.findById(sale.id)
    if (!transaction) {
      throw new Error('Failed to reload transaction')
    }
    if (sale.replayed && transaction.outletId !== input.outletId) {
      throw new Error('Transaction ID conflict')
    }

    return {
      success: true,
      transaction,
      transactionId: transaction.transactionId,
      replayed: sale.replayed,
    }
  }

  /**
   * A pending sale becomes completed: payment amounts, stock and daily sales in one database transaction.
   * The payment was already taken, so a short line takes stock down to 0 and is logged instead of refused.
   */
  async finalizePendingTransaction(input: {
    tenantId: string
    transactionId: string
    amountPaid?: number
    /** Who took the payment, for the sale's history. */
    actorId: string
  }): Promise<Transaction> {
    const result = await this.transactionRepo.finalizeSale(input.tenantId, input.transactionId, input.amountPaid, input.actorId)
    logShortages(result.shortages, input.transactionId)

    const finalizedTransaction = await this.transactionRepo.findById(input.transactionId)
    if (!finalizedTransaction) {
      throw new Error('Failed to reload finalized transaction')
    }

    return finalizedTransaction
  }

  /**
   * Voids a sale in one database transaction. A completed sale gives its tracked items back to today's stock
   * and leaves the daily sales of the day it was made. Returns the status the sale had before.
   */
  async voidSale(input: { tenantId: string; transactionId: string; reason: string; voidedBy: string; approvalId?: string }): Promise<string> {
    return this.transactionRepo.voidSale(input.tenantId, input.transactionId, input.reason, input.voidedBy, input.approvalId)
  }

  private async resolveItems(
    items: CreateTransactionInput['items'],
    tenantId: string,
  ): Promise<ResolvedTransactionItem[]> {
    const products = await this.productRepo.getByIds(
      items.map((item) => item.productId),
      tenantId,
    )
    const productMap = new Map(products.map((product) => [product.id, product]))

    return items.map((item) => {
      const product = productMap.get(item.productId)
      if (!product) {
        throw new Error(`Product not found: ${item.productId}`)
      }

      const listPrice = this.resolveUnitPrice(product, item.unitPrice)
      let unitPrice = listPrice
      let justification: DiscountJustification | null = null
      if (item.agreedUnitPrice !== undefined) {
        unitPrice = item.agreedUnitPrice
        if (unitPrice < listPrice) justification = item.agreedReason ?? null
      } else if (item.priceOverride && item.priceOverride.unitPrice < listPrice) {
        justification = justifyDiscount(item.priceOverride)
        unitPrice = Math.max(0, item.priceOverride.unitPrice)
      }

      return {
        productId: product.id,
        productName: product.name,
        productSku: product.sku,
        quantity: item.quantity,
        unitPrice,
        // Snapshot the cost so later cost changes do not rewrite past profit.
        unitCost: product.cost_price != null ? Number(product.cost_price) : null,
        listPrice,
        justification,
      }
    })
  }

  private resolveUnitPrice(product: ProductRow, fallback?: number): number {
    if (product.price !== null && product.price !== undefined) {
      return product.price
    }

    return fallback ?? 0
  }

  /** Refuses a tracked line that asks for more than the outlet's current stock. */
  private async checkStock(items: ResolvedTransactionItem[], outletId: string, tenantId: string): Promise<void> {
    const products = await this.productRepo.getByIds(items.map((item) => item.productId), tenantId)
    const tracked = new Set(
      products
        .filter((product) => ((product.stock_behavior ?? StockBehavior.TRACKED) as StockBehavior) === StockBehavior.TRACKED)
        .map((product) => product.id),
    )

    const wanted = new Map<string, { name: string; quantity: number }>()
    for (const item of items) {
      if (!tracked.has(item.productId)) continue
      const line = wanted.get(item.productId) ?? { name: item.productName, quantity: 0 }
      line.quantity += item.quantity
      wanted.set(item.productId, line)
    }

    for (const [productId, line] of wanted) {
      // No stock record at all: the product is not counted at this outlet.
      const latest = await this.dailyStockRepo.getLatestByProduct(outletId, productId)
      if (latest && latest.stockAkhir < line.quantity) {
        throw new InsufficientStockError(productId, latest.stockAkhir, line.quantity, line.name)
      }
    }
  }
}

/** The database knows the product id of a short line; the message shown to people names the product. */
function withProductName(error: unknown, items: ResolvedTransactionItem[]): unknown {
  if (!(error instanceof InsufficientStockError)) return error
  const name = items.find((item) => item.productId === error.productId)?.productName
  return new InsufficientStockError(error.productId, error.available, error.requested, name)
}

function logShortages(shortages: StockShortage[], transactionId: string): void {
  for (const short of shortages) {
    logger.warn(
      `Paid sale ${transactionId} oversold "${short.productName}": ${short.available} in stock, ${short.sold} sold`,
    )
  }
}
