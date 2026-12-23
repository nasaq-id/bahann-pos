/**
 * Impersonation scope: a superadmin acting as a store's owner or admin holds the whole store, but viewing it as a
 * store manager or cashier is checked against that person's own grants and outlets, exactly like the person.
 */
const rpc = jest.fn()
jest.mock('@/infra/supabase/server', () => ({
  supabaseAdmin: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: () => ({ select: () => ({ eq: async () => ({ data: [{ id: 'o1' }, { id: 'o2' }, { id: 'o3' }] }) }) }),
  },
}))

import { runWithRequestContext, impersonatingAsTenantAdmin } from '@/lib/impersonation/requestContext'
import { getUserOutletIds, hasStaffPermission, requirePermission, mayActOnSales } from '../tenant'
import { impersonationRoleOf } from '@/domain/repositories/ImpersonationRepository'

const TENANT = 't1'
const as = <T>(role: 'admin' | 'manager' | 'user' | null, fn: () => T) =>
  runWithRequestContext(
    { tenantId: TENANT, actorUserId: 'superadmin', impersonationId: 'imp1', impersonationRole: role },
    fn,
  )

beforeEach(() => {
  rpc.mockReset()
  rpc.mockImplementation(async (name: string, args: { p_permission_key?: string }) => {
    if (name === 'get_user_outlet_ids') return { data: ['o2'], error: null }
    // The cashier's own grants: they may sell, nothing else.
    if (name === 'user_has_permission') return { data: args.p_permission_key === 'pos.sale.create', error: null }
    return { data: null, error: null }
  })
})

describe('impersonationRoleOf', () => {
  it('maps stored roles to the role a session acts with, unknown ones to the least', () => {
    expect(impersonationRoleOf('owner')).toBe('admin')
    expect(impersonationRoleOf('admin')).toBe('admin')
    expect(impersonationRoleOf('super_admin')).toBe('admin')
    expect(impersonationRoleOf('manager')).toBe('manager')
    expect(impersonationRoleOf('user')).toBe('user')
    expect(impersonationRoleOf('something-new')).toBe('user')
    expect(impersonationRoleOf(null)).toBe('user')
  })
})

describe('impersonating as the store admin', () => {
  it('holds every permission and every outlet of that store only', async () => {
    await as('admin', async () => {
      expect(impersonatingAsTenantAdmin(TENANT)).toBe(true)
      expect(impersonatingAsTenantAdmin('another-store')).toBe(false)
      expect(await getUserOutletIds('owner', TENANT)).toEqual(['o1', 'o2', 'o3'])
      await expect(requirePermission('owner', TENANT, 'settings.manage')).resolves.toBeUndefined()
      expect(await mayActOnSales('owner', TENANT, 'pos.transaction.void.approve')).toBe(true)
    })
  })

  it('treats sessions from before roles existed as the admin', async () => {
    await as(null, async () => {
      expect(impersonatingAsTenantAdmin(TENANT)).toBe(true)
    })
  })
})

describe('impersonating as a cashier or store manager', () => {
  it.each(['user', 'manager'] as const)('as %s: only the person’s own grants and outlets', async (role) => {
    await as(role, async () => {
      expect(impersonatingAsTenantAdmin(TENANT)).toBe(false)
      expect(await getUserOutletIds('kasir', TENANT)).toEqual(['o2'])
      await expect(requirePermission('kasir', TENANT, 'pos.sale.create')).resolves.toBeUndefined()
      await expect(requirePermission('kasir', TENANT, 'settings.manage')).rejects.toThrow('Permission denied')
      expect(await mayActOnSales('kasir', TENANT, 'pos.transaction.void.approve')).toBe(false)
      expect(await hasStaffPermission('kasir', { role, tenantId: TENANT }, 'product.manage')).toBe(false)
    })
    // Every check went to the database for the person's own id.
    expect(rpc.mock.calls.every(([, args]) => (args as { p_user_id: string }).p_user_id === 'kasir')).toBe(true)
  })
})
