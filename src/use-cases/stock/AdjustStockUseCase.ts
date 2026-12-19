import { DailyStockRepository } from '@/domain/repositories/DailyStockRepository'
import type { ProductRepository } from '@/domain/repositories/ProductRepository'
import { InsufficientStockError } from '@/domain/errors/DomainException'
import { AppError } from '@/shared/exceptions/AppError'

export interface AdjustStockInput {
  tenantId: string
  productId: string
  outletId: string
  /** Units received. */
  stockIn: number
  /** Units taken out (damage, loss, own use). */
  stockOut: number
  userId: string
  /** 'receive' (goods in) or 'adjustment' (taken out by hand), shown in the stock history. */
  kind?: 'receive' | 'adjustment'
  /** Why, or a note (supplier, invoice, "rusak"); an adjustment needs one. */
  reason?: string | null
}

/**
 * Stock in or out from the warehouse screens. Only the change is sent: the database applies it to the
 * current level under the same lock as sales, so a sale made while the form was open is not overwritten.
 */
export class AdjustStockUseCase {
  constructor(
    private readonly dailyStockRepo: DailyStockRepository,
    private readonly productRepo: ProductRepository,
  ) {}

  async execute(input: AdjustStockInput): Promise<{ previousStock: number; newStock: number }> {
    if (input.stockIn < 0 || input.stockOut < 0 || (input.stockIn === 0 && input.stockOut === 0)) {
      throw new AppError('Enter how many units come in or go out', 400)
    }
    if (input.kind === 'adjustment' && !input.reason?.trim()) {
      throw new AppError('An adjustment needs a reason', 400)
    }

    try {
      return await this.dailyStockRepo.recordMovement(input)
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        const [product] = await this.productRepo.getByIds([input.productId], input.tenantId)
        throw new InsufficientStockError(error.productId, error.available, error.requested, product?.name)
      }
      throw error
    }
  }
}
