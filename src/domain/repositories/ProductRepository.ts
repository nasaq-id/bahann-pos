import { Product } from '../entities/Product'

export interface ProductFilters {
  search?: string
  category?: string
  itemType?: string
  stockBehavior?: string
  ownerId?: string
  tenantId?: string
}

export interface CreateProductData {
  sku: string
  barcode?: string | null
  name: string
  category?: string | null
  price?: number | null
  costPrice?: number | null
  ownerId: string
  tenantId: string
  itemType: string
  stockBehavior: string
  pricingModel: string
  pricingTiers?: string | null
  durationMinutes?: number | null
  imageUrl?: string | null
  image_url?: string | null
}

export interface UpdateProductData {
  sku?: string
  barcode?: string | null
  name?: string
  category?: string | null
  price?: number | null
  costPrice?: number | null
  itemType?: string
  stockBehavior?: string
  pricingModel?: string
  pricingTiers?: string | null
  durationMinutes?: number | null
  imageUrl?: string | null
  image_url?: string | null
  /** Who, why and from where a price or cost changes; product_price_history keeps it (migration 087). */
  priceChange?: PriceChangeMeta
}

export interface PriceChangeMeta {
  by: string
  /** The real person behind an impersonation; the same as `by` otherwise. */
  actor?: string | null
  reason?: string | null
  source: 'product_form' | 'catalog_import'
  /** One id per import, so the owner sees an import as one notice. */
  batchId?: string | null
}

export interface ProductRow {
  id: string
  sku: string
  barcode: string | null
  name: string
  category: string | null
  price: number | null
  cost_price?: number | null
  owner_id: string | null
  tenant_id: string
  item_type: string
  stock_behavior: string
  pricing_model: string
  pricing_tiers: unknown
  duration_minutes: number | null
  image_url?: string | null
  created_at?: string
  [key: string]: unknown
}

export interface ProductRepository {
  getBySKU(sku: string, tenantId?: string): Promise<Product | null>
  listAll(tenantId?: string): Promise<Product[]>
  getById(id: string, tenantId?: string): Promise<ProductRow | null>
  list(filters: ProductFilters, page: number, limit: number): Promise<{ data: ProductRow[]; total: number }>
  create(data: CreateProductData): Promise<ProductRow>
  update(id: string, data: UpdateProductData): Promise<ProductRow>
  delete(id: string): Promise<void>
  getCategories(tenantId?: string): Promise<string[]>
  batchUpdateCategory(productIds: string[], category: string | null): Promise<number>
  batchDelete(productIds: string[]): Promise<void>
  getByIds(ids: string[], tenantId?: string): Promise<ProductRow[]>
  countTransactions(productId: string): Promise<number>
  countTransactionsByProducts(productIds: string[]): Promise<Map<string, number>>
}
