import { User } from '../entities/User'
import type { PlanStatus } from '@/lib/plans'

export interface UserSummary {
  id: string
  email: string
  name: string
  outletId: string | null
  role: string | null
  createdAt: string
}

export interface UserRepository {
  save(user: User): Promise<void>
  findByEmail(email: string): Promise<User | null>
  findById(id: string): Promise<User | null>
  update(user: User): Promise<void>
  delete(id: string): Promise<void>
  updateProfileFields(id: string, fields: { name?: string; whatsappNumber?: string }): Promise<void>
  updatePassword(id: string, passwordHash: string): Promise<void>
  getPlan(userId: string): Promise<string>
  getPlanByTenantId(tenantId: string): Promise<string>
  findByVerifyToken(
    token: string,
  ): Promise<{ id: string; email: string; name: string; emailVerifiedAt: string | null; plan: string } | null>
  activateTrial(userId: string): Promise<void>
  insertBillingHistory(data: {
    userId: string
    plan: string
    previousPlan: string
    amount: number
    note: string
    isTrial: boolean
    changedBy?: string
  }): Promise<void>
  activatePlan(userId: string, plan: string): Promise<void>
  /** Effective plan plus its period and grace, for the account's tenant owner. */
  getPlanStatus(userId: string): Promise<PlanStatus>
  updateVerifyToken(userId: string, token: string): Promise<void>
  getEmailVerificationStatus(userId: string): Promise<{ verified: boolean; plan: string }>
  updateRegistrationDetails(userId: string, outletId: string, verifyToken: string): Promise<void>
  findAll(params: {
    page: number
    limit: number
    search?: string
    tenantId?: string
  }): Promise<{ users: UserSummary[]; total: number }>
}
