import type { DailyStockRepository } from '@/domain/repositories/DailyStockRepository'
import type { ProductRepository } from '@/domain/repositories/ProductRepository'
import { StockBehavior } from '@/domain/catalog/value-objects/stock-behavior'
import { AppError } from '@/shared/exceptions/AppError'

/** Most units one fill from the counter may bring in; more is a delivery for the stock page. */
export const COUNTER_FILL_MAX = 999

export interface FillStockAtCounterInput {
  tenantId: string
  outletId: string
  productId: string
  quantity: number
  userId: string
  /** What the cashier wrote (where the goods came from); kept on the stock movement. */
  note?: string | null
  /**
   * Made while the device was offline and sent later. The stock may have been filled meanwhile by someone else,
   * so it is accepted even when the stock is no longer empty; the owner sees it among the notices either way.
   */
  offline?: boolean
  /** The fill's own id, sent by the device: the database applies the same id once (migration 088). */
  fillId?: string
}

export interface FillStockAtCounterResult {
  productName: string
  previousStock: number
  newStock: number
}

/**
 * Stock filled in from the cashier screen, by any cashier, for a tracked product with nothing in stock (or never
 * counted) at the outlet. It is goods in like the stock page's, kept as reference_type 'counter_fill' (migration
 * 086) so the history and the owner's notices tell it apart. Online it is refused once the stock is above zero:
 * this is the way to sell an empty product, not a second goods-in screen.
 */
export class FillStockAtCounterUseCase {
  constructor(
    private readonly dailyStockRepo: Pick<DailyStockRepository, 'getLatestByProduct' | 'recordMovement'>,
    private readonly productRepo: Pick<ProductRepository, 'getByIds'>,
  ) {}

  async execute(input: FillStockAtCounterInput): Promise<FillStockAtCounterResult> {
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > COUNTER_FILL_MAX) {
      throw new AppError('COUNTER_FILL_QUANTITY', 400)
    }
    const [product] = await this.productRepo.getByIds([input.productId], input.tenantId)
    if (!product) throw new AppError('Product not found', 404)
    if (((product.stock_behavior ?? StockBehavior.TRACKED) as StockBehavior) !== StockBehavior.TRACKED) {
      throw new AppError('COUNTER_FILL_NOT_TRACKED', 400)
    }

    if (!input.offline) {
      const latest = await this.dailyStockRepo.getLatestByProduct(input.outletId, input.productId)
      if (latest && latest.stockAkhir > 0) throw new AppError('COUNTER_FILL_NOT_EMPTY', 409)
    }

    const moved = await this.dailyStockRepo.recordMovement({
      tenantId: input.tenantId,
      outletId: input.outletId,
      productId: input.productId,
      stockIn: input.quantity,
      stockOut: 0,
      userId: input.userId,
      kind: 'counter_fill',
      reason: input.note?.trim() || null,
      referenceId: input.fillId ?? null,
    })
    return { productName: product.name, ...moved }
  }
}
