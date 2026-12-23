import { StartImpersonationUseCase } from '../StartImpersonationUseCase'
import type { ImpersonationRepository, TenantAdminTarget } from '@/domain/repositories/ImpersonationRepository'

const owner: TenantAdminTarget = {
  tenantId: 't1',
  tenantName: 'Toko',
  userId: 'owner',
  userName: 'Pemilik',
  userEmail: 'owner@example.test',
  userRole: 'admin',
  outletId: null,
}
const cashier: TenantAdminTarget = { ...owner, userId: 'kasir', userName: 'Kasir', userRole: 'user', outletId: 'o1' }

function repo(overrides: Partial<ImpersonationRepository> = {}): jest.Mocked<ImpersonationRepository> {
  return {
    findTenantAdmin: jest.fn(async () => owner),
    findTenantMember: jest.fn(async (_t: string, id: string) => (id === 'kasir' ? cashier : null)),
    listCandidates: jest.fn(async () => []),
    findActiveByImpersonator: jest.fn(async () => null),
    findActiveContextById: jest.fn(async () => null),
    findById: jest.fn(async () => null),
    create: jest.fn(async (input) => ({
      id: 's1',
      impersonatorId: input.impersonatorId,
      tenantId: input.tenantId,
      targetUserId: input.targetUserId,
      reason: input.reason,
      startedAt: new Date().toISOString(),
      expiresAt: input.expiresAt,
      endedAt: null,
      endReason: null,
    })),
    end: jest.fn(async () => undefined),
    endAllForImpersonator: jest.fn(async () => 1),
    listHistory: jest.fn(async () => ({ sessions: [], total: 0 })),
    ...overrides,
  } as jest.Mocked<ImpersonationRepository>
}

describe('StartImpersonationUseCase', () => {
  it('enters as the owner when no one is chosen', async () => {
    const r = repo()
    const { target } = await new StartImpersonationUseCase(r).execute({
      impersonatorId: 'sa',
      tenantId: 't1',
      reason: 'bantu',
    })
    expect(target.userId).toBe('owner')
    expect(r.findTenantMember).not.toHaveBeenCalled()
  })

  it('enters as the chosen cashier of that store', async () => {
    const r = repo()
    const { session, target } = await new StartImpersonationUseCase(r).execute({
      impersonatorId: 'sa',
      tenantId: 't1',
      targetUserId: 'kasir',
      reason: 'kasir minta bantuan',
    })
    expect(target.userRole).toBe('user')
    expect(session.targetUserId).toBe('kasir')
    expect(r.findTenantMember).toHaveBeenCalledWith('t1', 'kasir')
  })

  it('refuses someone who is not an active member of the store, and leaves an open session alone', async () => {
    const r = repo({ findActiveByImpersonator: jest.fn(async () => ({ id: 'old' }) as never) })
    await expect(
      new StartImpersonationUseCase(r).execute({
        impersonatorId: 'sa',
        tenantId: 't1',
        targetUserId: 'someone-elsewhere',
        reason: 'coba',
      }),
    ).rejects.toThrow('not an active owner, admin, store manager or cashier')
    expect(r.endAllForImpersonator).not.toHaveBeenCalled()
    expect(r.create).not.toHaveBeenCalled()
  })

  it('lasts 60 minutes', async () => {
    const now = new Date('2026-12-23T10:00:00Z')
    const { session } = await new StartImpersonationUseCase(repo()).execute({
      impersonatorId: 'sa',
      tenantId: 't1',
      reason: 'bantu',
      now,
    })
    expect(session.expiresAt).toBe('2026-12-23T11:00:00.000Z')
  })
})
