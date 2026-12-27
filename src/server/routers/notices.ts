// Notices for the owner and managers: what cashiers did to sales (voids, refunds, exchanges, manual discounts),
// read from the append-only history by public.owner_notices (migration 070), so an entry cannot be removed; and
// every stock fill made from the cashier screen (stock_movements with reference_type 'counter_fill', migration 086).
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure } from '../trpc'
import { supabaseAdmin } from '@/infra/supabase/server'
import { userHasPermission } from '@/server/lib/tenant'

export type NoticeKind = 'void' | 'refund' | 'exchange' | 'discount' | 'qris' | 'stock_fill' | 'price_change'

interface NoticeRow {
  at: string
  kind: string
  transaction_id: string
  sale_number: string
  outlet_name: string | null
  actor_id: string | null
  actor_name: string | null
  amount: number | null
  reason: string | null
  details: unknown
}

/** The people who would approve these corrections see them: owner, admin, area and store managers. */
async function canSeeNotices(userId: string, tenantId: string): Promise<boolean> {
  const [refund, voids] = await Promise.all([
    userHasPermission(userId, tenantId, 'pos.refund.approve'),
    userHasPermission(userId, tenantId, 'pos.transaction.void.approve'),
  ])
  return refund || voids
}

interface FillRow {
  id: string
  product_id: string
  outlet_id: string
  user_id: string | null
  quantity: number
  previous_stock: number | null
  new_stock: number | null
  reason: string | null
  created_at: string
}

/** Names of the rows a fill points at, read apart so no embed depends on which foreign keys exist. */
async function namesById(table: 'products' | 'outlets' | 'users', ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const { data, error } = await supabaseAdmin.from(table).select('id, name').in('id', ids)
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  return new Map(((data ?? []) as { id: string; name: string | null }[]).map((r) => [r.id, r.name ?? '']))
}

/** Stock filled in from the cashier screen, newest first, shaped like the other notices. */
async function counterFills(tenantId: string, before: string | undefined, limit: number) {
  let query = supabaseAdmin
    .from('stock_movements')
    .select('id, product_id, outlet_id, user_id, quantity, previous_stock, new_stock, reason, created_at')
    .eq('tenant_id', tenantId)
    .eq('reference_type', 'counter_fill')
    .order('created_at', { ascending: false })
    .limit(limit)
  if (before) query = query.lt('created_at', before)
  const { data, error } = await query
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  const rows = (data ?? []) as FillRow[]
  const [products, outlets, users] = await Promise.all([
    namesById('products', [...new Set(rows.map((r) => r.product_id))]),
    namesById('outlets', [...new Set(rows.map((r) => r.outlet_id))]),
    namesById('users', [...new Set(rows.flatMap((r) => (r.user_id ? [r.user_id] : [])))]),
  ])
  return rows.map((r) => ({
    at: r.created_at,
    kind: 'stock_fill' as const,
    actorId: r.user_id,
    transactionId: r.id,
    saleNumber: '',
    outletName: outlets.get(r.outlet_id) ?? null,
    actorName: r.user_id ? (users.get(r.user_id) ?? null) : null,
    amount: 0,
    reason: r.reason,
    details: {
      productName: products.get(r.product_id) ?? '',
      quantity: Number(r.quantity),
      previousStock: r.previous_stock,
      newStock: r.new_stock,
    },
  }))
}

interface PriceRow {
  at: string
  id: string
  actor_id: string | null
  actor_name: string | null
  product_name: string | null
  product_count: number
  old_price: number | null
  new_price: number | null
  old_cost: number | null
  new_cost: number | null
  reason: string | null
  source: string
}

const num = (v: number | null) => (v === null ? null : Number(v))

/** Price and cost changes (migration 087): one per product-form change, one per import. */
async function priceChanges(tenantId: string, before: string | undefined, limit: number) {
  const { data, error } = await supabaseAdmin.rpc('price_change_notices', {
    p_tenant_id: tenantId,
    p_before: before ?? null,
    p_limit: limit,
  })
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  return ((data ?? []) as PriceRow[]).map((r) => ({
    at: r.at,
    kind: 'price_change' as const,
    actorId: r.actor_id,
    transactionId: r.id,
    saleNumber: '',
    outletName: null,
    actorName: r.actor_name,
    amount: 0,
    reason: r.reason,
    details: {
      productName: r.product_name ?? '',
      productCount: Number(r.product_count),
      oldPrice: num(r.old_price),
      newPrice: num(r.new_price),
      oldCost: num(r.old_cost),
      newCost: num(r.new_cost),
      source: r.source,
    },
  }))
}

export const noticesRouter = router({
  /** Newest first; pass the oldest `at` shown as `before` for the next page. */
  list: protectedProcedure
    .input(
      z
        .object({
          before: z.string().datetime({ offset: true }).optional(),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      if (!(await canSeeNotices(ctx.userId, tenantId)))
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Not allowed to see notices' })
      const [{ data, error }, { data: read }] = await Promise.all([
        supabaseAdmin.rpc('owner_notices', {
          p_tenant_id: tenantId,
          p_before: input?.before,
          p_limit: input?.limit ?? 50,
        }),
        supabaseAdmin
          .from('owner_notice_reads')
          .select('seen_at')
          .eq('tenant_id', tenantId)
          .eq('user_id', ctx.userId)
          .maybeSingle(),
      ])
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      const seenAt = read?.seen_at ?? null
      const limit = input?.limit ?? 50
      const [fills, prices] = await Promise.all([
        counterFills(tenantId, input?.before, limit),
        priceChanges(tenantId, input?.before, limit),
      ])
      const sales = ((data ?? []) as NoticeRow[]).map((n) => ({
        at: n.at,
        kind: n.kind as NoticeKind,
        transactionId: n.transaction_id,
        saleNumber: n.sale_number,
        outletName: n.outlet_name,
        actorName: n.actor_name,
        amount: Number(n.amount ?? 0),
        reason: n.reason,
        details: (n.details ?? {}) as {
          direct?: boolean
          approvedBy?: string | null
          newNumber?: string
          reasons?: string[]
          returned?: number
          newTotal?: number
          reference?: string
          uniqueCode?: number
          productName?: string
          quantity?: number
          previousStock?: number | null
          newStock?: number | null
          productCount?: number
          oldPrice?: number | null
          newPrice?: number | null
          oldCost?: number | null
          newCost?: number | null
          source?: string
        },
        // QRIS confirmations are listed for the record but never counted as unread (migration 074).
        unread: n.kind !== 'qris' && n.actor_id !== ctx.userId && (!seenAt || n.at > seenAt),
      }))
      const stockFills = fills.map(({ actorId, ...f }) => ({
        ...f,
        unread: actorId !== ctx.userId && (!seenAt || f.at > seenAt),
      }))
      const priceNotices = prices.map(({ actorId, ...p }) => ({
        ...p,
        unread: actorId !== ctx.userId && (!seenAt || p.at > seenAt),
      }))
      // Every list is newest first and cut at the same limit, so the first `limit` of them together is the page.
      const notices = [...sales, ...stockFills, ...priceNotices]
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
        .slice(0, limit)
      return { notices }
    }),

  /** Notices by others since this user last opened them; 0 for anyone who does not see notices. */
  unread: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    if (!(await canSeeNotices(ctx.userId, tenantId))) return { count: 0, canSee: false }
    const { data, error } = await supabaseAdmin.rpc('owner_notices_unread', {
      p_tenant_id: tenantId,
      p_user_id: ctx.userId,
    })
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    const { data: read } = await supabaseAdmin
      .from('owner_notice_reads')
      .select('seen_at')
      .eq('tenant_id', tenantId)
      .eq('user_id', ctx.userId)
      .maybeSingle()
    let fills = supabaseAdmin
      .from('stock_movements')
      .select('id', { count: 'exact', head: true })
      .eq('tenant_id', tenantId)
      .eq('reference_type', 'counter_fill')
      .or(`user_id.is.null,user_id.neq.${ctx.userId}`)
    if (read?.seen_at) fills = fills.gt('created_at', read.seen_at)
    const { count: fillCount, error: fillError } = await fills
    if (fillError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: fillError.message })
    const { data: priceCount, error: priceError } = await supabaseAdmin.rpc('price_change_notices_unread', {
      p_tenant_id: tenantId,
      p_user_id: ctx.userId,
      p_since: read?.seen_at ?? null,
    })
    if (priceError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: priceError.message })
    return { count: Number(data ?? 0) + (fillCount ?? 0) + Number(priceCount ?? 0), canSee: true }
  }),

  markSeen: protectedProcedure.mutation(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    if (!(await canSeeNotices(ctx.userId, tenantId))) return { success: false }
    const { error } = await supabaseAdmin
      .from('owner_notice_reads')
      .upsert(
        { tenant_id: tenantId, user_id: ctx.userId, seen_at: new Date().toISOString() },
        { onConflict: 'tenant_id,user_id' },
      )
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    return { success: true }
  }),
})
