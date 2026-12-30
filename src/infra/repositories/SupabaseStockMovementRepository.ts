import { supabaseAdmin as supabase } from '../supabase/server'
import { getOutletTenantId } from './outletTenant'
import {
  type StockMovementRepository,
  type StockMovement,
  type StockMovementFilters,
} from '@/domain/repositories/StockMovementRepository'
import type { LedgerMovement, LedgerSince } from '@/domain/sales/offlineStock'

type LedgerRow = { previous_stock: number; new_stock: number; user_id: string | null; reference_type: string | null }
const toLedger = (row: LedgerRow): LedgerMovement => ({
  previousStock: row.previous_stock,
  newStock: row.new_stock,
  userId: row.user_id,
  referenceType: row.reference_type,
})

export class SupabaseStockMovementRepository implements StockMovementRepository {
  async insert(movement: {
    product_id: string
    outlet_id: string
    user_id: string
    movement_type: string
    quantity: number
    previous_stock: number
    new_stock: number
    reason?: string | null
  }): Promise<void> {
    const { error } = await supabase.from('stock_movements').insert({
      tenant_id: await getOutletTenantId(movement.outlet_id),
      product_id: movement.product_id,
      outlet_id: movement.outlet_id,
      user_id: movement.user_id,
      movement_type: movement.movement_type,
      quantity: movement.quantity,
      previous_stock: movement.previous_stock,
      new_stock: movement.new_stock,
      reason: movement.reason || null,
    })

    if (error) throw new Error(`Failed to insert stock movement: ${error.message}`)
  }

  async ledgerSince(tenantId: string, outletId: string, productId: string, since: Date): Promise<LedgerSince> {
    const at = since.toISOString()
    const base = () =>
      supabase
        .from('stock_movements')
        .select('previous_stock, new_stock, user_id, reference_type')
        .eq('tenant_id', tenantId)
        .eq('outlet_id', outletId)
        .eq('product_id', productId)
    const [before, after] = await Promise.all([
      base().lte('created_at', at).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1),
      // A shift's worth of one product's movements; capped so a runaway history cannot stall a checkout.
      base().gt('created_at', at).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(5000),
    ])
    if (before.error) throw new Error(`Failed to read stock history: ${before.error.message}`)
    if (after.error) throw new Error(`Failed to read stock history: ${after.error.message}`)
    return {
      before: before.data?.[0] ? toLedger(before.data[0] as LedgerRow) : null,
      after: ((after.data ?? []) as LedgerRow[]).map(toLedger),
    }
  }

  async list(filters: StockMovementFilters): Promise<{ data: StockMovement[]; total: number }> {
    let query = supabase
      .from('stock_movements')
      .select(
        `
        id, movement_type, quantity, previous_stock, new_stock, reason, reference_type, created_at,
        product:products(id, name, sku),
        outlet:outlets(id, name),
        user:users(id, name, email)
      `,
        { count: 'exact' },
      )
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(filters.offset ?? 0, (filters.offset ?? 0) + (filters.limit ?? 50) - 1)

    if (filters.outletId) query = query.eq('outlet_id', filters.outletId)
    if (filters.productId) query = query.eq('product_id', filters.productId)
    if (filters.source === 'sales') query = query.in('reference_type', ['sale', 'void', 'refund'])
    // Warehouse: written on the stock pages (goods in, adjustments, counter fills, stock opname; older rows have no type).
    if (filters.source === 'warehouse')
      query = query.or('reference_type.is.null,reference_type.in.(receive,adjustment,counter_fill,opname)')

    // An empty list matches nothing rather than every outlet.
    if (filters.outletIds) {
      query = query.in('outlet_id', filters.outletIds)
    }

    // Search over every page, not only the one shown: the reason, or the products and people whose name matches.
    // Characters that are part of the filter syntax are dropped; at most 150 products and 50 people keep the URL short.
    const term = filters.search
      ?.replace(/[%,()*\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (term && filters.tenantId) {
      const like = `%${term}%`
      const [products, people] = await Promise.all([
        supabase
          .from('products')
          .select('id')
          .eq('tenant_id', filters.tenantId)
          .or(`name.ilike.${like},sku.ilike.${like}`)
          .limit(150),
        supabase.from('users').select('id').eq('tenant_id', filters.tenantId).ilike('name', like).limit(50),
      ])
      if (products.error) throw new Error(`Failed to search products: ${products.error.message}`)
      if (people.error) throw new Error(`Failed to search users: ${people.error.message}`)
      const either = [`reason.ilike.${like}`]
      if (products.data?.length) either.push(`product_id.in.(${products.data.map((p) => p.id).join(',')})`)
      if (people.data?.length) either.push(`user_id.in.(${people.data.map((u) => u.id).join(',')})`)
      query = query.or(either.join(','))
    }

    const { data, error, count } = await query
    if (error) throw new Error(`Failed to fetch movements: ${error.message}`)

    return {
      data: (data || []) as unknown as StockMovement[],
      total: count || 0,
    }
  }
}
