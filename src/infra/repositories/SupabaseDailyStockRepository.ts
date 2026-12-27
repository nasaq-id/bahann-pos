import { supabaseAdmin as supabase } from '../supabase/server'
import { type Tables, type TablesInsert } from '../database.types'
import { DailyStock } from '@/domain/entities/DailyStock'
import {
  DailyStockRepository,
  type DailyStockWithOutlet,
  type StockLevel,
} from '@/domain/repositories/DailyStockRepository'
import { InsufficientStockError } from '@/domain/errors/DomainException'

type DailyStockRow = Tables<'daily_stock'>

export class SupabaseDailyStockRepository implements DailyStockRepository {
  async save(stock: DailyStock): Promise<void> {
    const row: TablesInsert<'daily_stock'> = {
      id: stock.id,
      tenant_id: stock.tenantId,
      product_id: stock.productId,
      outlet_id: stock.outletId,
      stock_date: stock.stockDate.toISOString().split('T')[0],
      stock_awal: stock.stockAwal,
      stock_in: stock.stockIn,
      stock_out: stock.stockOut,
      stock_akhir: stock.stockAkhir,
    }

    const { error } = await supabase.from('daily_stock').upsert(row, { onConflict: 'product_id,outlet_id,stock_date' })
    if (error) throw new Error(`Supabase insert error: ${error.message}`)
  }

  async recordMovement(input: {
    tenantId: string
    outletId: string
    productId: string
    stockIn: number
    stockOut: number
    userId: string
    kind?: 'receive' | 'adjustment' | 'counter_fill'
    referenceId?: string | null
    reason?: string | null
  }): Promise<{ previousStock: number; newStock: number }> {
    const { data, error } = await supabase.rpc('stock_record_movement', {
      p_tenant_id: input.tenantId,
      p_outlet_id: input.outletId,
      p_product_id: input.productId,
      p_in: input.stockIn,
      p_out: input.stockOut,
      p_user_id: input.userId,
      p_reference_type: input.kind ?? null,
      p_reason: input.reason?.trim() || null,
      ...(input.referenceId ? { p_reference_id: input.referenceId } : {}),
    })
    if (error) {
      const short = /^INSUFFICIENT_STOCK:([0-9a-f-]+):(-?\d+):(\d+)$/.exec(error.message)
      if (short) throw new InsufficientStockError(short[1], Number(short[2]), Number(short[3]))
      throw new Error(`Supabase stock_record_movement error: ${error.message}`)
    }
    const row = data?.[0]
    return { previousStock: row?.previous_stock ?? 0, newStock: row?.new_stock ?? 0 }
  }

  async getLatestByProduct(outletId: string, productId: string): Promise<DailyStock | null> {
    const { data, error } = await supabase
      .from('daily_stock')
      .select('*')
      .eq('outlet_id', outletId)
      .eq('product_id', productId)
      .order('stock_date', { ascending: false })
      .limit(1)
      .single()

    if (error && error.code !== 'PGRST116') throw new Error(error.message)
    if (!data) return null

    return {
      id: data.id,
      tenantId: data.tenant_id!,
      productId: data.product_id!,
      outletId: data.outlet_id!,
      stockDate: new Date(data.stock_date),
      stockAwal: data.stock_awal ?? 0,
      stockIn: data.stock_in ?? 0,
      stockOut: data.stock_out ?? 0,
      stockAkhir: data.stock_akhir ?? 0,
      createdAt: data.created_at ? new Date(data.created_at) : new Date(),
    }
  }

  async currentLevels(tenantId: string): Promise<StockLevel[]> {
    // current_stock_levels (migration 057) returns one row per product and outlet, ordered; read it 1000 at a time,
    // the most one request returns.
    const rows: { product_id: string; outlet_id: string; stock: number; stock_date: string }[] = []
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .rpc('current_stock_levels', { p_tenant_id: tenantId })
        .range(from, from + 999)
      if (error) throw new Error(`Failed to read stock levels: ${error.message}`)
      rows.push(...((data ?? []) as typeof rows))
      if (!data || data.length < 1000) break
    }

    const { data: outlets, error } = await supabase.from('outlets').select('id, name').eq('tenant_id', tenantId)
    if (error) throw new Error(`Failed to read outlets: ${error.message}`)
    const names = new Map((outlets ?? []).map((o) => [o.id, o.name]))

    return rows.map((r) => ({
      productId: r.product_id,
      outletId: r.outlet_id,
      outletName: names.get(r.outlet_id) ?? 'Unknown',
      stock: r.stock ?? 0,
      stockDate: r.stock_date,
    }))
  }

  async getStockByProduct(productId: string, outletId?: string, tenantId?: string): Promise<DailyStockWithOutlet[]> {
    let query = supabase.from('daily_stock').select('*, outlets(name)').eq('product_id', productId)

    if (outletId) {
      query = query.eq('outlet_id', outletId)
    }

    if (tenantId) {
      query = query.eq('tenant_id', tenantId)
    }

    const { data, error } = await query
    if (error) throw new Error(error.message)

    return (data || []).map((row) => ({
      id: row.id,
      tenantId: row.tenant_id!,
      productId: row.product_id!,
      outletId: row.outlet_id!,
      stockDate: new Date(row.stock_date),
      stockAwal: row.stock_awal ?? 0,
      stockIn: row.stock_in ?? 0,
      stockOut: row.stock_out ?? 0,
      stockAkhir: row.stock_akhir ?? 0,
      createdAt: row.created_at ? new Date(row.created_at) : new Date(),
      outletName: (row.outlets as unknown as { name: string })?.name,
    }))
  }

  async getByDate(outletId: string, productId: string, date: Date): Promise<DailyStock | null> {
    const { data, error } = await supabase
      .from('daily_stock')
      .select('*')
      .eq('outlet_id', outletId)
      .eq('product_id', productId)
      .eq('stock_date', date.toISOString().split('T')[0])
      .single()

    if (error && error.code !== 'PGRST116') throw new Error(error.message)
    if (!data) return null

    return {
      id: data.id,
      tenantId: data.tenant_id!,
      productId: data.product_id!,
      outletId: data.outlet_id!,
      stockDate: new Date(data.stock_date),
      stockAwal: data.stock_awal ?? 0,
      stockIn: data.stock_in ?? 0,
      stockOut: data.stock_out ?? 0,
      stockAkhir: data.stock_akhir ?? 0,
      createdAt: data.created_at ? new Date(data.created_at) : new Date(),
    }
  }
}
