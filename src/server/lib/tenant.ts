/**
 * Tenant & RBAC Helpers
 *
 * Uses normalized RBAC tables and helper functions for:
 * - tenant_id resolution
 * - outlet scope checking
 * - permission checking
 */

import { supabaseAdmin } from '@/infra/supabase/server'
import { TRPCError } from '@trpc/server'
import { getRequestContext } from '@/lib/impersonation/requestContext'

/**
 * Returns the tenant_id for the current user.
 * Reads from session (JWT) or falls back to DB lookup.
 */
export async function getTenantId(userId: string, sessionTenantId?: string): Promise<string | null> {
  if (sessionTenantId) return sessionTenantId

  const { data } = await supabaseAdmin.from('users').select('tenant_id').eq('id', userId).single()

  return data?.tenant_id ?? null
}

/**
 * Returns all outlet IDs a user can access.
 * Uses the DB function get_user_outlet_ids() for RBAC-aware scoping.
 *
 * While a superadmin is impersonating a tenant admin, scope is the whole tenant:
 * acting as the tenant admin means tenant-wide access, and legacy admin accounts
 * frequently have no user_role_assignments rows, which would otherwise make the
 * entire application appear empty to the operator.
 */
export async function getUserOutletIds(userId: string, tenantId: string): Promise<string[]> {
  const requestContext = getRequestContext()
  if (requestContext?.impersonationId && requestContext.tenantId === tenantId) {
    return getTenantOutletIds(tenantId)
  }

  const { data, error } = await supabaseAdmin.rpc('get_user_outlet_ids', {
    p_user_id: userId,
    p_tenant_id: tenantId,
  })

  if (error || !data) return []
  return data as string[]
}

/**
 * Checks if user has a specific permission.
 * Uses the DB function user_has_permission() for RBAC-aware checking.
 */
export async function userHasPermission(
  userId: string,
  tenantId: string,
  permissionKey: string,
  outletId?: string,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc('user_has_permission', {
    p_user_id: userId,
    p_tenant_id: tenantId,
    p_permission_key: permissionKey,
    p_outlet_id: outletId ?? null,
  })

  if (error) return false
  return data === true
}

/**
 * Whether requirePermission would let the user through for the permission at any of their outlets: an
 * impersonating superadmin always, anyone else by the database grant. For pages that hide what the server refuses.
 */
export async function mayActOnSales(userId: string, tenantId: string, permissionKey: string): Promise<boolean> {
  const requestContext = getRequestContext()
  if (requestContext?.impersonationId && requestContext.tenantId === tenantId) return true
  return userHasPermission(userId, tenantId, permissionKey)
}

/**
 * Returns all outlet IDs for a tenant (admin-level access).
 */
export async function getTenantOutletIds(tenantId: string): Promise<string[]> {
  const { data } = await supabaseAdmin.from('outlets').select('id').eq('tenant_id', tenantId)

  return data?.map((o) => o.id) ?? []
}

/**
 * Throws FORBIDDEN if user doesn't have the required permission.
 */
export async function requirePermission(
  userId: string,
  tenantId: string,
  permissionKey: string,
  outletId?: string,
): Promise<void> {
  // Same reasoning as getUserOutletIds: an impersonating superadmin holds
  // tenant-wide authority for the session, and every action they take is recorded
  // against the real actor. Without this, impersonation silently inherits whatever
  // RBAC rows the target happens to have — so a tenant admin with no
  // user_role_assignments (a common legacy state) leaves the platform operator
  // unable to do anything at all.
  const requestContext = getRequestContext()
  if (requestContext?.impersonationId && requestContext.tenantId === tenantId) {
    return
  }

  const has = await userHasPermission(userId, tenantId, permissionKey, outletId)
  if (!has) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: `Permission denied: ${permissionKey}`,
    })
  }
}

/**
 * Throws FORBIDDEN if the outlet is not accessible by the user.
 */
export async function assertOutletAccessible(userId: string, tenantId: string, outletId: string): Promise<void> {
  const allowedOutlets = await getUserOutletIds(userId, tenantId)
  if (!allowedOutlets.includes(outletId)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Access denied: outlet not accessible',
    })
  }
}

/** Throws FORBIDDEN unless every product is one of the tenant's. */
export async function assertProductsInTenant(tenantId: string, productIds: string[]): Promise<void> {
  const ids = [...new Set(productIds)]
  if (ids.length === 0) return
  const { data, error } = await supabaseAdmin.from('products').select('id').eq('tenant_id', tenantId).in('id', ids)
  if (error || (data?.length ?? 0) !== ids.length) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: product not accessible' })
  }
}

// Legacy aliases for backward compatibility during migration
export const getTenantOwnerId = getTenantId
export const resolveTenantOutletIds = getUserOutletIds
export const assertOutletBelongsToTenant = assertOutletAccessible
export const assertProductBelongsToTenant = async (productId: string, adminUserId: string) => {
  // Legacy: check product belongs to user's tenant
  const { data } = await supabaseAdmin.from('products').select('tenant_id').eq('id', productId).single()

  const { data: user } = await supabaseAdmin.from('users').select('tenant_id').eq('id', adminUserId).single()

  if (!data || !user || data.tenant_id !== user.tenant_id) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Access denied: resource belongs to a different tenant',
    })
  }
}

/**
 * The discount check for CreateTransactionUseCase, or undefined when the store does not check discounts. Stores
 * whose cashiers correct sales without a PIN (tenants.corrections_need_approval = false, migration 070) let them give
 * discounts too; every discount is still recorded with its reason and shown to the owner (owner_notices).
 */
export async function discountCheckFor(
  userId: string,
  tenantId: string,
  role: string | null | undefined,
  outletId: string,
): Promise<((permission: string) => Promise<boolean>) | undefined> {
  const { data } = await supabaseAdmin
    .from('tenants')
    .select('corrections_need_approval')
    .eq('id', tenantId)
    .maybeSingle()
  const checks = (data as { corrections_need_approval?: boolean } | null)?.corrections_need_approval ?? true
  return checks ? discountPermissionChecker(userId, tenantId, role, outletId) : undefined
}

/**
 * Answers whether the user may give a cashier discount of the given tier, for CreateTransactionUseCase. Same rules
 * as the rest of the RBAC: the legacy admin role and an impersonating superadmin hold every permission.
 */
export function discountPermissionChecker(
  userId: string,
  tenantId: string,
  role: string | null | undefined,
  outletId: string,
): (permission: string) => Promise<boolean> {
  return async (permission) => {
    if (role === 'admin' || role === 'super_admin') return true
    const requestContext = getRequestContext()
    if (requestContext?.impersonationId && requestContext.tenantId === tenantId) return true
    return userHasPermission(userId, tenantId, permission, outletId)
  }
}

/**
 * Whether the user holds a store permission: owners and admins (legacy role) always, an impersonating superadmin
 * (acting as the tenant admin), and any role the database grants it to (user_has_permission, migrations 035, 078).
 */
export async function hasStaffPermission(
  userId: string,
  session: { role?: string | null; tenantId?: string | null },
  permissionKey: string,
): Promise<boolean> {
  if (session.role === 'admin' || session.role === 'super_admin') return true
  const tenantId = session.tenantId
  if (!tenantId) return false
  const requestContext = getRequestContext()
  if (requestContext?.impersonationId && requestContext.tenantId === tenantId) return true
  return userHasPermission(userId, tenantId, permissionKey)
}

/**
 * Whether the user may read the store's money figures: revenue, profit, cost prices, trends, exports and other
 * staff's shifts. Owners and admins may, and any role granted report.outlet.view (store and area managers,
 * auditors). Cashiers may not; they see what the counter needs (their own shift, today's few recent sales, best
 * sellers), as in Square's and Moka's default cashier permissions.
 */
export async function canViewReports(
  userId: string,
  session: { role?: string | null; tenantId?: string | null },
): Promise<boolean> {
  return hasStaffPermission(userId, session, 'report.outlet.view')
}

/** Throws FORBIDDEN unless canViewReports. */
export async function assertCanViewReports(
  userId: string,
  session: { role?: string | null; tenantId?: string | null },
): Promise<void> {
  if (!(await canViewReports(userId, session))) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Laporan hanya untuk pemilik dan kepala toko' })
  }
}
