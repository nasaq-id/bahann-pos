import type { LedgerSince } from '@/domain/sales/offlineStock'

export interface StockMovement {
  id: string
  movement_type: string
  quantity: number
  previous_stock: number
  new_stock: number
  reason: string | null
  /** Where it came from: sale, void, refund, receive (goods in), adjustment; null on older rows. */
  reference_type?: string | null
  created_at: string
  product?: { id: string; name: string; sku: string } | null
  outlet?: { id: string; name: string } | null
  user?: { id: string; name: string; email: string } | null
}

export interface StockMovementFilters {
  outletId?: string
  productId?: string
  outletIds?: string[]
  /** sales: sales, voids and refunds; warehouse: stock in/out by hand and imports. */
  source?: 'sales' | 'warehouse'
  /** Product name or SKU, the person's name, or the reason; needs tenantId to look up products and people. */
  search?: string
  tenantId?: string
  limit?: number
  offset?: number
}

export interface StockMovementRepository {
  insert(movement: {
    product_id: string
    outlet_id: string
    user_id: string
    movement_type: string
    quantity: number
    previous_stock: number
    new_stock: number
    reason?: string | null
  }): Promise<void>
  list(filters: StockMovementFilters): Promise<{ data: StockMovement[]; total: number }>
  /** A product's stock history at an outlet from `since` on, with the last movement before it. */
  ledgerSince(tenantId: string, outletId: string, productId: string, since: Date): Promise<LedgerSince>
}
