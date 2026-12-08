import { supabaseAdmin as supabase } from '../supabase/server'
import { SupabaseDailyStockRepository } from './SupabaseDailyStockRepository'
import type { SetupFactsRepository } from '@/domain/repositories/SetupFactsRepository'
import type { SetupFacts } from '@/domain/services/SetupGuide'

/** Payment methods that only work once the store enters its own details (QR image, account number). */
const CONFIGURED_METHODS = ['qris_static', 'bank_transfer', 'ewallet_manual']
const PAGE = 1000
const MAX_PAGES = 20

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`Setup facts: ${what}: ${error?.message ?? 'unknown error'}`)
}

export class SupabaseSetupFactsRepository implements SetupFactsRepository {
  async read(tenantId: string, { workshop }: { workshop: boolean }): Promise<SetupFacts> {
    const [tenant, outlets, products, tracked, levels, payments, mechanics, sale, shift] = await Promise.all([
      supabase.from('tenants').select('owner_user_id').eq('id', tenantId).maybeSingle(),
      supabase.from('outlets').select('address').eq('tenant_id', tenantId),
      supabase.from('products').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId),
      this.trackedProductIds(tenantId),
      new SupabaseDailyStockRepository().currentLevels(tenantId),
      supabase
        .from('payment_methods')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('is_active', true)
        .in('code', CONFIGURED_METHODS),
      workshop
        ? supabase
            .from('mechanics')
            .select('id', { count: 'exact', head: true })
            .eq('tenant_id', tenantId)
            .eq('is_active', true)
        : Promise.resolve({ count: 0, error: null }),
      supabase
        .from('transactions')
        .select('id')
        .eq('tenant_id', tenantId)
        .in('status', ['completed', 'refunded'])
        .limit(1),
      supabase
        .from('shifts')
        .select('id')
        .eq('tenant_id', tenantId)
        .in('status', ['closed', 'pending_approval'])
        .limit(1),
    ])
    if (tenant.error) fail('tenant', tenant.error)
    if (outlets.error) fail('outlets', outlets.error)
    if (products.error) fail('products', products.error)
    if (payments.error) fail('payment methods', payments.error)
    if (mechanics.error) fail('mechanics', mechanics.error)
    if (sale.error) fail('sales', sale.error)
    if (shift.error) fail('shifts', shift.error)

    // A self-registered owner's tenant id is their user id; owner_user_id says so for every tenant made since.
    const ownerId = (tenant.data?.owner_user_id as string | null) ?? tenantId
    const staff = await supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .neq('id', ownerId)
    if (staff.error) fail('staff', staff.error)

    const withStock = new Set(levels.map((l) => l.productId))
    const outletRows = outlets.data ?? []
    return {
      outlets: outletRows.length,
      outletsWithoutAddress: outletRows.filter((o) => !o.address?.trim()).length,
      products: products.count ?? 0,
      trackedProducts: tracked.length,
      trackedWithoutStock: tracked.filter((id) => !withStock.has(id)).length,
      paymentMethods: payments.count ?? 0,
      staff: staff.count ?? 0,
      mechanics: mechanics.count ?? 0,
      hasSale: (sale.data ?? []).length > 0,
      hasClosedShift: (shift.data ?? []).length > 0,
    }
  }

  /** Ids of the tenant's stock-tracked products, a page at a time (the API returns at most 1000 rows). */
  private async trackedProductIds(tenantId: string): Promise<string[]> {
    const ids: string[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const { data, error } = await supabase
        .from('products')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('stock_behavior', 'TRACKED')
        .order('id')
        .range(page * PAGE, page * PAGE + PAGE - 1)
      if (error) fail('tracked products', error)
      ids.push(...(data ?? []).map((r) => r.id))
      if ((data ?? []).length < PAGE) break
    }
    return ids
  }
}
