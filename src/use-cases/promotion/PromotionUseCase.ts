import {
  PromotionRepository,
  Promotion,
  PromotionWithCreator,
  CreatePromotionData,
  PromotionUsageStats,
} from '@/domain/repositories/PromotionRepository'
import { DomainException, DomainErrorCode } from '@/domain/errors/DomainException'
import { AppError } from '@/shared/exceptions/AppError'

export interface ValidatePromotionInput {
  code: string
  cartTotal: number
  userId?: string
}

export interface ValidatePromotionResult {
  valid: true
  discountAmount: number
  promoId: string
  promoName: string
  promoCode: string
}

export class PromotionUseCase {
  constructor(private readonly promoRepo: PromotionRepository) {}

  async validate(input: ValidatePromotionInput, tenantId: string): Promise<ValidatePromotionResult> {
    const promo = await this.promoRepo.findByCode(input.code, tenantId)
    if (!promo) throw new AppError('Invalid promotion code', 400)

    const now = new Date()
    if (promo.start_date && new Date(promo.start_date) > now) {
      throw new AppError('Promotion has not started yet', 400)
    }
    if (promo.end_date && new Date(promo.end_date) < now) {
      throw new AppError('Promotion has expired', 400)
    }
    if (promo.max_uses && promo.uses_count >= promo.max_uses) {
      throw new AppError('Promotion usage limit reached', 400)
    }

    if (input.userId && promo.max_uses_per_customer) {
      const count = await this.promoRepo.countUsageByUser(promo.id, input.userId)
      if (count >= promo.max_uses_per_customer) {
        throw new AppError('You have reached the usage limit for this promotion', 400)
      }
    }

    if (promo.min_purchase && input.cartTotal < promo.min_purchase) {
      throw new AppError(`Minimum purchase of ${promo.min_purchase} required`, 400)
    }

    return {
      valid: true,
      discountAmount: discountFor(promo, input.cartTotal),
      promoId: promo.id,
      promoName: promo.name,
      promoCode: promo.code,
    }
  }

  /**
   * Prices a promotion for a sale made offline, as it stood when the sale happened. Its usage limit and whether
   * it is still active are not checked (the sale already happened and was paid); the time window and minimum
   * purchase are. Every refusal is a DomainException so the offline sync keeps the sale as refused, not retried.
   */
  async priceForOfflineSale(
    input: { promotionId: string; cartTotal: number; at: Date },
    tenantId: string,
  ): Promise<{ discountAmount: number; promoId: string }> {
    const promo = await this.promoRepo.findById(input.promotionId, tenantId)
    if (!promo) {
      throw new DomainException(DomainErrorCode.PROMOTION_NOT_APPLICABLE, 'Promotion not found')
    }
    if (promo.start_date && new Date(promo.start_date) > input.at) {
      throw new DomainException(
        DomainErrorCode.PROMOTION_NOT_APPLICABLE,
        'The promotion had not started at the time of the sale',
      )
    }
    if (promo.end_date && new Date(promo.end_date) < input.at) {
      throw new DomainException(
        DomainErrorCode.PROMOTION_NOT_APPLICABLE,
        'The promotion had ended at the time of the sale',
      )
    }
    if (promo.min_purchase && input.cartTotal < promo.min_purchase) {
      throw new DomainException(
        DomainErrorCode.PROMOTION_NOT_APPLICABLE,
        `Minimum purchase of ${promo.min_purchase} required`,
      )
    }
    return { discountAmount: discountFor(promo, input.cartTotal), promoId: promo.id }
  }

  /**
   * Records a promotion on a sale made before checkouts carried it (older cached screens). Counted once per sale;
   * the sale already happened, so its limit is not enforced. Checkouts now record it themselves (pos_checkout).
   */
  async recordUsage(
    tenantId: string,
    data: { promotionId: string; transactionId: string; userId?: string; discountApplied: number },
  ): Promise<void> {
    await this.getById(data.promotionId, tenantId)
    await this.promoRepo.recordUsage(tenantId, data)
  }

  async create(tenantId: string, data: CreatePromotionData): Promise<Promotion> {
    return this.promoRepo.create(tenantId, data)
  }

  async update(
    id: string,
    tenantId: string,
    data: { isActive?: boolean; endDate?: string; maxUses?: number },
  ): Promise<Promotion> {
    const promo = await this.promoRepo.update(id, tenantId, data)
    if (!promo) throw new AppError('Promotion not found', 404)
    return promo
  }

  async list(tenantId: string, filters?: { activeOnly?: boolean }): Promise<PromotionWithCreator[]> {
    return this.promoRepo.findByTenant(tenantId, filters)
  }

  async getById(id: string, tenantId: string): Promise<PromotionWithCreator> {
    const promo = await this.promoRepo.findById(id, tenantId)
    if (!promo) throw new AppError('Promotion not found', 404)
    return promo
  }

  async getUsageStats(promotionId: string, tenantId: string): Promise<PromotionUsageStats> {
    await this.getById(promotionId, tenantId)
    return this.promoRepo.getUsageStats(promotionId)
  }
}

/** The discount a promotion gives on a cart, never more than the cart. */
function discountFor(promo: Promotion, cartTotal: number): number {
  let discountAmount = 0
  if (promo.type === 'fixed') {
    discountAmount = promo.discount_amount || 0
  } else if (promo.type === 'percentage') {
    // Whole rupiah, like every other amount of a sale (a cash drawer cannot match a fraction).
    discountAmount = Math.round((cartTotal * (promo.discount_percentage || 0)) / 100)
    if (promo.max_discount && discountAmount > promo.max_discount) {
      discountAmount = promo.max_discount
    }
  }
  return Math.min(discountAmount, Math.max(0, cartTotal))
}
