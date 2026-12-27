import type { Transaction } from '@/domain/entities/Transaction'
import type { DailyStockRepository } from '@/domain/repositories/DailyStockRepository'
import type { ProductRepository, ProductRow } from '@/domain/repositories/ProductRepository'
import type {
  CheckoutWrite,
  LoyaltyOutcome,
  StockShortage,
  TransactionRepository,
} from '@/domain/repositories/TransactionRepository'
import { StockBehavior } from '@/domain/catalog/value-objects/stock-behavior'
import { DomainErrorCode, DomainException, InsufficientStockError } from '@/domain/errors/DomainException'
import { logger } from '@/lib/logger'
import { checkOfflineSaleTime } from '@/domain/sales/offlineSale'
import { offlineStockAllowance } from '@/domain/sales/offlineStock'
import type { StockMovementRepository } from '@/domain/repositories/StockMovementRepository'
import {
  SMALL_DISCOUNT_MAX_PERCENT,
  checkManualDiscount,
  justifyDiscount,
  requiredDiscountPermission,
  type DiscountJustification,
  type DiscountPermission,
} from '@/domain/sales/manualDiscount'
import { AppError } from '@/shared/exceptions/AppError'

export interface CreateTransactionInput {
  tenantId: string
  transactionId?: string
  outletId: string
  cashierId: string
  deviceId?: string
  shiftId?: string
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
  /** How it is paid. An instant payment completes the sale now; another waits for confirmPayment. */
  payment: CheckoutWrite['payment']
  amountPaid?: number
  /**
   * A promotion. Online it is a code, priced here from the promotion itself. An offline sale (occurredAt set) sends
   * the promotion and the discount it already gave (the money was taken): that discount is checked against the
   * promotion as it stood at the time of the sale, and recorded even past the promotion's usage limit.
   */
  promotion?: { code: string } | { promotionId: string; discount: number } | null
  /** Paying a service note: read from the note on the server, with its voucher (claimed inside the checkout). */
  note?: {
    serviceOrderId: string
    customerId: string | null
    vehicleId: string
    voucher: { id: string; code: string; discount: number } | null
  } | null
  /** A member chosen at the quick cashier (already checked to be the store's); a service note brings its own. */
  customerId?: string | null
  /** An amount the cashier takes off the whole sale, with a reason; added to the other discounts. */
  manualDiscount?: { amount: number; reason?: string | null; note?: string | null } | null
  /**
   * Whether the person completing the sale holds a discount permission. Asked only when the sale carries a discount
   * given by hand (a line below its list price, including a service note's agreed price, or an amount off the sale).
   * Left out when the store does not check discounts: a store whose cashiers correct sales without a PIN
   * (tenants.corrections_need_approval = false) lets them discount too, recorded and shown to the owner.
   */
  canGiveDiscount?: (permission: DiscountPermission) => Promise<boolean>
  notes?: string
  planLimit: number | null
  currentMonthCount: number
  /** A sale made offline: when it happened. Checked against now and offlineShift (checkOfflineSaleTime). */
  occurredAt?: Date
  /** For a sale made offline: when its shift opened and closed, if it names one. */
  offlineShift?: { openedAt: Date | null; closedAt: Date | null } | null
  /**
   * A sale made offline was already paid, so a stock shortfall inside what the device could have seen does not
   * refuse it: the line takes the stock below zero and the shortfall is logged. The client's word is not enough:
   * the shortfall must fit offlineStockAllowance for the cashier's shift, or the sale is refused like an online one.
   */
  allowShortStock?: boolean
}

export interface CreateTransactionResult {
  success: boolean
  transaction: Transaction
  transactionId: string
  replayed: boolean
  payment: { id: string; status: string; amount: number } | null
  loyalty: LoyaltyOutcome | null
}

/** Prices a promotion for a cart (PromotionUseCase). */
export interface PromotionPricer {
  validate(
    input: { code: string; cartTotal: number },
    tenantId: string,
  ): Promise<{ discountAmount: number; promoId: string }>
  priceForOfflineSale(
    input: { promotionId: string; cartTotal: number; at: Date },
    tenantId: string,
  ): Promise<{ discountAmount: number; promoId: string }>
}

/** Rounding a client and the server may differ by when pricing the same percentage promotion. */
const PROMOTION_ROUNDING_TOLERANCE = 1

type ResolvedTransactionItem = {
  productId: string
  productName: string
  productSku: string
  quantity: number
  unitPrice: number
  unitCost: number | null
  listPrice: number
  justification: DiscountJustification | null
  /** Sold below list price by hand: a cashier's price override or a service note's agreed price. */
  discountedByHand: boolean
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
    private readonly promotions: PromotionPricer,
    private readonly stockLedger: Pick<StockMovementRepository, 'ledgerSince'>,
  ) {}

  /** One checkout: everything is written by pos_checkout in one database transaction. */
  async execute(input: CreateTransactionInput): Promise<CreateTransactionResult> {
    if (input.transactionId) {
      const existingTransaction = await this.transactionRepo.findByTransactionId(input.tenantId, input.transactionId)

      if (existingTransaction) {
        if (existingTransaction.outletId !== input.outletId) {
          throw new AppError('Transaction ID conflict', 409)
        }
        // Same answer as the database gives a retry: the sale and its payment, nothing written.
        return this.result(await this.transactionRepo.replayCheckout(existingTransaction.id), input.outletId)
      }
    }

    // A sale made offline says when it happened: it must be recent, not in the future, and inside its shift.
    if (input.occurredAt) checkOfflineSaleTime(input.occurredAt, new Date(), input.offlineShift)

    if (input.planLimit !== null && input.currentMonthCount >= input.planLimit) {
      throw new AppError(`PLAN_LIMIT_REACHED:${input.currentMonthCount}:${input.planLimit}`, 403)
    }

    const resolvedItems = await this.resolveItems(input.items, input.tenantId)
    const subtotal = resolvedItems.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0)
    const voucherDiscount = input.note?.voucher?.discount ?? 0
    const promotion = await this.pricePromotion(input, subtotal - voucherDiscount)
    const taxAmount = 0
    const manual = checkManualDiscount(input.manualDiscount, subtotal - voucherDiscount - (promotion?.discount ?? 0))
    await this.authorizeCashierDiscount(input, resolvedItems, manual?.amount ?? 0)
    const discountAmount = voucherDiscount + (promotion?.discount ?? 0) + (manual?.amount ?? 0)
    const totalAmount = subtotal - discountAmount + taxAmount
    const instant = input.payment.instant
    // Only cash can be given over the total; a card or any other method is charged the total exactly, so no
    // change is recorded whatever the client sent.
    const amountPaid = instant ? (input.paymentMethod === 'cash' ? (input.amountPaid ?? totalAmount) : totalAmount) : 0
    const changeAmount = instant ? amountPaid - totalAmount : 0

    if (instant && changeAmount < 0) {
      throw new AppError('Insufficient payment amount', 400)
    }

    // Refuse a short line before anything is written. The database checks again under the stock lock as it
    // moves stock; a payment confirmed later (QRIS) can then only log a shortfall.
    const allowShortStock = !!input.allowShortStock && (await this.offlineShortfallCovered(resolvedItems, input))
    if (!allowShortStock) await this.checkStock(resolvedItems, input.outletId, input.tenantId)

    const transactionId =
      input.transactionId ?? `TRX-${Date.now()}-${Math.random().toString(36).substr(2, 9).toUpperCase()}`

    let sale: Awaited<ReturnType<TransactionRepository['checkout']>>
    try {
      sale = await this.transactionRepo.checkout({
        transaction: {
          transactionId,
          tenantId: input.tenantId,
          outletId: input.outletId,
          cashierId: input.cashierId,
          deviceId: input.deviceId ?? null,
          shiftId: input.shiftId ?? null,
          status: instant ? 'completed' : 'pending',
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
          customerId: input.note?.customerId ?? input.customerId ?? null,
          vehicleId: input.note?.vehicleId ?? null,
          serviceOrderId: input.note?.serviceOrderId ?? null,
          voucherId: input.note?.voucher?.id ?? null,
          voucherDiscount,
        },
        items: resolvedItems.map((item) => ({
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
        payment: input.payment,
        note: input.note
          ? {
              serviceOrderId: input.note.serviceOrderId,
              customerId: input.note.customerId,
              voucher: input.note.voucher ? { id: input.note.voucher.id, code: input.note.voucher.code } : null,
            }
          : null,
        promotion,
        allowShortStock,
        actorId: input.cashierId,
      })
    } catch (error) {
      throw withProductName(error, resolvedItems)
    }
    logShortages(sale.shortages, transactionId)

    return this.result(sale, input.outletId)
  }

  /**
   * A pending payment (QRIS, transfer) confirmed: payment, completion, stock, daily sales, note and stamp in one
   * database transaction. The money is in, so a short line takes stock down and is logged instead of refused.
   */
  async confirmPayment(input: {
    tenantId: string
    paymentId: string
    actorId: string
    proofUrl?: string | null
    notes?: string | null
    reference?: string | null
  }) {
    const result = await this.transactionRepo.confirmPayment(
      input.tenantId,
      input.paymentId,
      input.actorId,
      input.proofUrl ?? null,
      input.notes ?? null,
      input.reference,
    )
    logShortages(result.shortages, result.transactionId)
    return result
  }

  /** Cancels a note's unpaid checkouts (a closed QRIS screen): payments cancelled, sales voided, vouchers back. */
  async cancelNoteCheckouts(input: {
    tenantId: string
    serviceOrderId: string
    paymentId?: string | null
    actorId: string
  }) {
    return this.transactionRepo.cancelNoteCheckouts(
      input.tenantId,
      input.serviceOrderId,
      input.paymentId ?? null,
      input.actorId,
    )
  }

  /**
   * Voids a sale in one database transaction. A completed sale gives its tracked items back to today's stock
   * and leaves the daily sales of the day it was made. Returns the status the sale had before.
   */
  async voidSale(input: {
    tenantId: string
    transactionId: string
    reason: string
    voidedBy: string
    approvalId?: string
  }): Promise<string> {
    return this.transactionRepo.voidSale(
      input.tenantId,
      input.transactionId,
      input.reason,
      input.voidedBy,
      input.approvalId,
    )
  }

  private async pricePromotion(input: CreateTransactionInput, cartTotal: number): Promise<CheckoutWrite['promotion']> {
    if (!input.promotion) return null
    if ('code' in input.promotion) {
      const priced = await this.promotions.validate({ code: input.promotion.code, cartTotal }, input.tenantId)
      return { promotionId: priced.promoId, discount: priced.discountAmount, enforceLimit: true }
    }
    if (!input.occurredAt) {
      throw new DomainException(
        DomainErrorCode.PROMOTION_NOT_APPLICABLE,
        'A promotion is applied by its code; a discount amount is only accepted for a sale made offline',
      )
    }
    const claimed = input.promotion.discount
    const priced = await this.promotions.priceForOfflineSale(
      { promotionId: input.promotion.promotionId, cartTotal, at: input.occurredAt },
      input.tenantId,
    )
    if (!Number.isFinite(claimed) || claimed < 0 || claimed > priced.discountAmount + PROMOTION_ROUNDING_TOLERANCE) {
      throw new DomainException(
        DomainErrorCode.PROMOTION_NOT_APPLICABLE,
        `The promotion gives at most ${priced.discountAmount} on this sale, not ${claimed}`,
      )
    }
    return { promotionId: priced.promoId, discount: claimed, enforceLimit: false }
  }

  /**
   * In a store that checks discounts, refuses a discount given by hand that the person may not give: any amount
   * needs pos.discount.apply_small, and more than SMALL_DISCOUNT_MAX_PERCENT of the sale at list price needs
   * pos.discount.apply_large. Offline sales too: a refused one stays on the device for the owner (migration 067), so
   * the flag cannot be used to get around this.
   */
  private async authorizeCashierDiscount(
    input: CreateTransactionInput,
    items: ResolvedTransactionItem[],
    manualAmount: number,
  ): Promise<void> {
    if (!input.canGiveDiscount) return
    const listSubtotal = items.reduce((sum, item) => sum + item.quantity * item.listPrice, 0)
    const lineDiscount = items
      .filter((item) => item.discountedByHand)
      .reduce((sum, item) => sum + item.quantity * Math.max(0, item.listPrice - item.unitPrice), 0)
    const permission = requiredDiscountPermission(listSubtotal, lineDiscount + manualAmount)
    if (!permission) return
    if (await input.canGiveDiscount(permission)) return

    throw new DomainException(
      DomainErrorCode.DISCOUNT_NOT_ALLOWED,
      permission === 'pos.discount.apply_large'
        ? `Discounts above ${SMALL_DISCOUNT_MAX_PERCENT}% of the sale need a manager`
        : 'You are not allowed to give discounts',
      403,
    )
  }

  private async result(
    sale: Awaited<ReturnType<TransactionRepository['checkout']>>,
    outletId: string,
  ): Promise<CreateTransactionResult> {
    const transaction = await this.transactionRepo.findById(sale.id)
    if (!transaction) {
      throw new Error('Failed to reload transaction')
    }
    if (sale.replayed && transaction.outletId !== outletId) {
      throw new AppError('Transaction ID conflict', 409)
    }
    return {
      success: true,
      transaction,
      transactionId: transaction.transactionId,
      replayed: sale.replayed,
      payment: sale.paymentId
        ? { id: sale.paymentId, status: sale.paymentStatus ?? 'pending', amount: sale.amount }
        : null,
      loyalty: sale.loyalty,
    }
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
        throw new AppError(`Product not found: ${item.productId}`, 404)
      }

      const listPrice = this.resolveUnitPrice(product, item.unitPrice)
      let unitPrice = listPrice
      let justification: DiscountJustification | null = null
      let discountedByHand = false
      if (item.agreedUnitPrice !== undefined) {
        unitPrice = item.agreedUnitPrice
        if (unitPrice < listPrice) {
          justification = item.agreedReason ?? null
          discountedByHand = true
        }
      } else if (item.priceOverride && item.priceOverride.unitPrice < listPrice) {
        justification = justifyDiscount(item.priceOverride)
        unitPrice = Math.max(0, item.priceOverride.unitPrice)
        discountedByHand = true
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
        discountedByHand,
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
  /**
   * Whether every short tracked line of an offline sale fits what its cashier could have seen offline
   * (offlineStockAllowance). A sale with no shift to measure from never goes short.
   */
  private async offlineShortfallCovered(items: ResolvedTransactionItem[], input: CreateTransactionInput) {
    const openedAt = input.offlineShift?.openedAt
    if (!openedAt) return false
    const wanted = await this.trackedQuantities(items, input.tenantId)
    for (const [productId, line] of wanted) {
      const latest = await this.dailyStockRepo.getLatestByProduct(input.outletId, productId)
      // Never counted at the outlet: nothing the device could have seen, unless a fill came in since.
      const current = latest?.stockAkhir ?? 0
      if (current >= line.quantity) continue
      const ledger = await this.stockLedger.ledgerSince(input.tenantId, input.outletId, productId, openedAt)
      const allowance = offlineStockAllowance(ledger, current, input.cashierId)
      if (line.quantity > allowance) {
        logger.warn('Offline sale refused: more than the cashier could have seen in stock', {
          productId,
          outletId: input.outletId,
          cashierId: input.cashierId,
          wanted: line.quantity,
          stock: current,
          allowance,
        })
        return false
      }
    }
    return true
  }

  /** Quantity per stock-tracked product of a sale. */
  private async trackedQuantities(items: ResolvedTransactionItem[], tenantId: string) {
    const products = await this.productRepo.getByIds(
      items.map((item) => item.productId),
      tenantId,
    )
    const tracked = new Set(
      products
        .filter(
          (product) => ((product.stock_behavior ?? StockBehavior.TRACKED) as StockBehavior) === StockBehavior.TRACKED,
        )
        .map((product) => product.id),
    )
    const wanted = new Map<string, { name: string; quantity: number }>()
    for (const item of items) {
      if (!tracked.has(item.productId)) continue
      const line = wanted.get(item.productId) ?? { name: item.productName, quantity: 0 }
      line.quantity += item.quantity
      wanted.set(item.productId, line)
    }
    return wanted
  }

  private async checkStock(items: ResolvedTransactionItem[], outletId: string, tenantId: string): Promise<void> {
    const wanted = await this.trackedQuantities(items, tenantId)

    for (const [productId, line] of wanted) {
      // No stock record at all counts as none in stock: a tracked product is sold only after its stock is filled
      // in (the stock page, or the cashier screen's fill, stock.fillAtCounter).
      const latest = await this.dailyStockRepo.getLatestByProduct(outletId, productId)
      const available = latest?.stockAkhir ?? 0
      if (available < line.quantity) {
        throw new InsufficientStockError(productId, available, line.quantity, line.name)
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
