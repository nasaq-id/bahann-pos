import { OutletRepository, OutletRecord, OutletListParams } from '@/domain/repositories/OutletRepository'
import { getLimits, isUnlimited } from '@/lib/plans'
import { AppError } from '@/shared/exceptions/AppError'

export class OutletUseCase {
  constructor(private readonly outletRepo: OutletRepository) {}

  async listByOwner(tenantId: string, params?: OutletListParams): Promise<{ outlets: OutletRecord[]; total: number }> {
    return this.outletRepo.findByOwnerId(tenantId, params)
  }

  async getById(id: string, tenantId: string | null): Promise<OutletRecord> {
    if (tenantId) {
      const outlet = await this.outletRepo.findByIdAndOwner(id, tenantId)
      if (!outlet) throw new AppError('Outlet tidak ditemukan', 404)
      return outlet
    }
    const outlet = await this.outletRepo.findById(id)
    if (!outlet) throw new AppError('Outlet tidak ditemukan', 404)
    return outlet
  }

  async create(
    name: string,
    ownerId: string,
    tenantId: string,
    userPlan: string,
    address?: string | null,
  ): Promise<OutletRecord> {
    const limits = getLimits(userPlan)
    if (!isUnlimited(limits.maxOutlets)) {
      const count = await this.outletRepo.countByOwnerId(tenantId)
      if (count >= limits.maxOutlets) {
        throw new AppError(
          `Plan kamu hanya mendukung ${limits.maxOutlets} outlet. Upgrade untuk menambah lebih banyak.`,
          403,
        )
      }
    }
    return this.outletRepo.create({ name, ownerId, tenantId, address })
  }

  async update(id: string, name: string, tenantId: string, address?: string | null): Promise<OutletRecord> {
    await this.assertOwnership(id, tenantId)
    return this.outletRepo.update(id, { name, address })
  }

  async delete(id: string, tenantId: string): Promise<OutletRecord> {
    await this.assertOwnership(id, tenantId)
    const outlet = await this.outletRepo.findById(id)
    await this.outletRepo.delete(id)
    if (!outlet) throw new AppError('Outlet tidak ditemukan', 404)
    return outlet
  }

  private async assertOwnership(outletId: string, tenantId: string): Promise<void> {
    const outlet = await this.outletRepo.findByIdAndOwner(outletId, tenantId)
    if (!outlet) {
      throw new AppError('Access denied: resource belongs to a different tenant', 403)
    }
  }
}
