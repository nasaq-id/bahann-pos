// Stock opname (a stock count) per outlet, migration 089. A count is opened for an outlet, each product's counted
// quantity is saved as it is counted (the store keeps selling meanwhile), and posting sets every counted product to
// what was found in one database transaction (public.stock_opname_post): a sale made after a product was counted
// stays counted, and the difference is kept in the stock history as reference_type 'opname'. Who may do it: the
// 'inventory.opname' grant at the outlet (owner, admin, area and store managers; not cashiers).
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure } from '../trpc'
import { supabaseAdmin } from '@/infra/supabase/server'
import { createAuditLog } from '@/lib/audit'
import { businessDate } from '@/lib/business/timezone'
import {
  assertOutletAccessible,
  assertProductsInTenant,
  getUserOutletIds,
  requirePermission,
} from '@/server/lib/tenant'
import { OPNAME_MAX_COUNT } from '@/domain/stock/opname'

export type OpnameStatus = 'counting' | 'posted' | 'cancelled'

interface OpnameRow {
  id: string
  tenant_id: string
  outlet_id: string
  status: OpnameStatus
  note: string | null
  created_by: string
  created_at: string
  posted_by: string | null
  posted_at: string | null
  cancelled_by: string | null
  cancelled_at: string | null
  lines_count: number | null
  lines_changed: number | null
  units_in: number | null
  units_out: number | null
}

interface LineRow {
  product_id: string
  counted: number
  system_at_count: number | null
  reserved_at_count: number
  counted_at: string
  counted_by: string
  previous_stock: number | null
  new_stock: number | null
  difference: number | null
}

const OPNAME_COLUMNS =
  'id, tenant_id, outlet_id, status, note, created_by, created_at, posted_by, posted_at, cancelled_by, cancelled_at, lines_count, lines_changed, units_in, units_out'
const LINE_COLUMNS =
  'product_id, counted, system_at_count, reserved_at_count, counted_at, counted_by, previous_stock, new_stock, difference'

function fail(message: string): never {
  throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message })
}

/** Refusals raised by the database functions and triggers of migration 089, as the API reports them. */
function refusal(message: string | undefined): TRPCError | null {
  if (!message) return null
  if (message.includes('OPNAME_NOT_OPEN')) return new TRPCError({ code: 'CONFLICT', message: 'OPNAME_NOT_OPEN' })
  if (message.includes('OPNAME_EMPTY')) return new TRPCError({ code: 'BAD_REQUEST', message: 'OPNAME_EMPTY' })
  if (message.includes('OPNAME_NOT_FOUND')) return new TRPCError({ code: 'NOT_FOUND', message: 'OPNAME_NOT_FOUND' })
  if (message.includes('stock_opnames_one_open'))
    return new TRPCError({ code: 'CONFLICT', message: 'OPNAME_ALREADY_OPEN' })
  return null
}

async function namesById(table: 'products' | 'outlets' | 'users', ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))]
  const names = new Map<string, { name: string; sku?: string | null; category?: string | null }>()
  for (let i = 0; i < unique.length; i += 200) {
    const columns = table === 'products' ? 'id, name, sku, category' : 'id, name'
    const { data, error } = await supabaseAdmin
      .from(table)
      .select(columns)
      .in('id', unique.slice(i, i + 200))
    if (error) fail(error.message)
    for (const row of (data ?? []) as unknown as {
      id: string
      name: string | null
      sku?: string | null
      category?: string | null
    }[])
      names.set(row.id, { name: row.name ?? '', sku: row.sku ?? null, category: row.category ?? null })
  }
  return names
}

/** A count of the caller's tenant, after checking they may count at its outlet. */
async function loadOpname(userId: string, tenantId: string, opnameId: string): Promise<OpnameRow> {
  const { data, error } = await supabaseAdmin
    .from('stock_opnames')
    .select(OPNAME_COLUMNS)
    .eq('id', opnameId)
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (error) fail(error.message)
  if (!data) throw new TRPCError({ code: 'NOT_FOUND', message: 'OPNAME_NOT_FOUND' })
  const opname = data as OpnameRow
  await assertOutletAccessible(userId, tenantId, opname.outlet_id)
  await requirePermission(userId, tenantId, 'inventory.opname', opname.outlet_id)
  return opname
}

async function linesOf(opnameId: string): Promise<LineRow[]> {
  const rows: LineRow[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabaseAdmin
      .from('stock_opname_lines')
      .select(LINE_COLUMNS)
      .eq('opname_id', opnameId)
      .order('product_id')
      .range(from, from + 999)
    if (error) fail(error.message)
    rows.push(...((data ?? []) as LineRow[]))
    if ((data?.length ?? 0) < 1000) break
  }
  return rows
}

/** A count with its outlet and people named, and its lines with the product's name, code and category. */
async function describe(opname: OpnameRow, withLines: boolean) {
  const lines = withLines ? await linesOf(opname.id) : []
  const [outlets, users, products] = await Promise.all([
    namesById('outlets', [opname.outlet_id]),
    namesById('users', [
      opname.created_by,
      opname.posted_by ?? '',
      opname.cancelled_by ?? '',
      ...lines.map((l) => l.counted_by),
    ]),
    namesById(
      'products',
      lines.map((l) => l.product_id),
    ),
  ])
  const person = (id: string | null) => (id ? (users.get(id)?.name ?? null) : null)
  return {
    id: opname.id,
    outletId: opname.outlet_id,
    outletName: outlets.get(opname.outlet_id)?.name ?? '',
    status: opname.status,
    note: opname.note,
    createdAt: opname.created_at,
    createdBy: person(opname.created_by),
    postedAt: opname.posted_at,
    postedBy: person(opname.posted_by),
    cancelledAt: opname.cancelled_at,
    cancelledBy: person(opname.cancelled_by),
    linesCount: opname.lines_count,
    linesChanged: opname.lines_changed,
    unitsIn: opname.units_in,
    unitsOut: opname.units_out,
    lines: lines.map((l) => {
      const product = products.get(l.product_id)
      return {
        productId: l.product_id,
        productName: product?.name ?? '',
        sku: product?.sku ?? null,
        category: product?.category ?? null,
        counted: l.counted,
        systemAtCount: l.system_at_count,
        onNotesAtCount: l.reserved_at_count,
        countedAt: l.counted_at,
        countedBy: person(l.counted_by),
        previousStock: l.previous_stock,
        newStock: l.new_stock,
        difference: l.difference,
      }
    }),
  }
}

/**
 * Units per product the outlet's open service notes still owe the books: parts on motors whose stock is taken when
 * the note is paid, less those of a checkout waiting for its money (taken already). The count adds them to what is
 * on the shelf (migrations 090, 091).
 */
async function partsOnOpenNotes(tenantId: string, outletId: string): Promise<Record<string, number>> {
  // What the open notes still owe: a note waiting for its QRIS / transfer money has taken its stock already
  // (migration 091), the same figure the count's trigger stamps on each line.
  const { data, error } = await supabaseAdmin.rpc('opname_owed_by_notes', {
    p_tenant_id: tenantId,
    p_outlet_id: outletId,
  })
  if (error) fail(error.message)
  const out: Record<string, number> = {}
  for (const row of (data ?? []) as { product_id: string; quantity: number }[]) {
    out[row.product_id] = Number(row.quantity)
  }
  return out
}

/** Devices seen in the last week at the outlet that still hold sales or note operations made offline. */
const UNSENT_SEEN_WITHIN_MS = 7 * 24 * 60 * 60 * 1000

async function unsentDeviceWork(tenantId: string, outletId: string) {
  const { data, error } = await supabaseAdmin
    .from('device_sync_status')
    .select('pending_sales, pending_ops')
    .eq('tenant_id', tenantId)
    .eq('outlet_id', outletId)
    .gte('last_seen_at', new Date(Date.now() - UNSENT_SEEN_WITHIN_MS).toISOString())
    .or('pending_sales.gt.0,pending_ops.gt.0')
  if (error) fail(error.message)
  const rows = (data ?? []) as { pending_sales: number; pending_ops: number }[]
  if (rows.length === 0) return null
  return {
    devices: rows.length,
    sales: rows.reduce((n, r) => n + r.pending_sales, 0),
    operations: rows.reduce((n, r) => n + r.pending_ops, 0),
  }
}

/** The product's level at the outlet now, null when it was never counted there. */
async function currentLevel(tenantId: string, outletId: string, productId: string): Promise<number | null> {
  const { data, error } = await supabaseAdmin
    .from('daily_stock')
    .select('stock_akhir')
    .eq('tenant_id', tenantId)
    .eq('outlet_id', outletId)
    .eq('product_id', productId)
    .lte('stock_date', businessDate())
    .order('stock_date', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) fail(error.message)
  return data ? Number((data as { stock_akhir: number | null }).stock_akhir ?? 0) : null
}

export const stockOpnameRouter = router({
  /** Counts at the outlets the caller may count at, newest first, without their lines. */
  list: protectedProcedure
    .input(
      z
        .object({
          outletId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(100).default(30),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      if (input?.outletId) await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      await requirePermission(ctx.userId, tenantId, 'inventory.opname', input?.outletId)
      const outletIds = input?.outletId ? [input.outletId] : await getUserOutletIds(ctx.userId, tenantId)
      if (outletIds.length === 0) return []
      const { data, error } = await supabaseAdmin
        .from('stock_opnames')
        .select(OPNAME_COLUMNS)
        .eq('tenant_id', tenantId)
        .in('outlet_id', outletIds)
        .order('created_at', { ascending: false })
        .limit(input?.limit ?? 30)
      if (error) fail(error.message)
      return Promise.all(((data ?? []) as OpnameRow[]).map((o) => describe(o, false)))
    }),

  /** One count with every line. */
  get: protectedProcedure.input(z.object({ id: z.string().uuid() })).query(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    const opname = await loadOpname(ctx.userId, tenantId, input.id)
    const counting = opname.status === 'counting'
    const [detail, onNotes, unsent] = await Promise.all([
      describe(opname, true),
      counting ? partsOnOpenNotes(tenantId, opname.outlet_id) : Promise.resolve<Record<string, number>>({}),
      counting ? unsentDeviceWork(tenantId, opname.outlet_id) : Promise.resolve(null),
    ])
    return { ...detail, onNotes, unsent }
  }),

  /** Starts a count at an outlet; one open count per outlet. */
  open: protectedProcedure
    .input(z.object({ outletId: z.string().uuid(), note: z.string().trim().max(300).optional() }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      await requirePermission(ctx.userId, tenantId, 'inventory.opname', input.outletId)
      const { data, error } = await supabaseAdmin
        .from('stock_opnames')
        .insert({ tenant_id: tenantId, outlet_id: input.outletId, created_by: ctx.userId, note: input.note || null })
        .select('id')
        .single()
      if (error) throw refusal(error.message) ?? fail(error.message)
      return { id: (data as { id: string }).id }
    }),

  /**
   * Saves what was counted for one product (null takes it out of the count). The level the app has now is kept
   * next to it for the report; posting works from the level at posting time and what moved since the count.
   */
  setCount: protectedProcedure
    .input(
      z.object({
        opnameId: z.string().uuid(),
        productId: z.string().uuid(),
        counted: z.number().int().min(0).max(OPNAME_MAX_COUNT).nullable(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const opname = await loadOpname(ctx.userId, tenantId, input.opnameId)
      if (opname.status !== 'counting') throw new TRPCError({ code: 'CONFLICT', message: 'OPNAME_NOT_OPEN' })
      await assertProductsInTenant(tenantId, [input.productId])

      if (input.counted === null) {
        const { error } = await supabaseAdmin
          .from('stock_opname_lines')
          .delete()
          .eq('opname_id', opname.id)
          .eq('product_id', input.productId)
        if (error) throw refusal(error.message) ?? fail(error.message)
        return { productId: input.productId, counted: null, systemAtCount: null, onNotesAtCount: 0 }
      }

      const systemAtCount = await currentLevel(tenantId, opname.outlet_id, input.productId)
      const { data, error } = await supabaseAdmin
        .from('stock_opname_lines')
        .upsert(
          {
            opname_id: opname.id,
            tenant_id: tenantId,
            product_id: input.productId,
            counted: input.counted,
            system_at_count: systemAtCount,
            counted_by: ctx.userId,
          },
          { onConflict: 'opname_id,product_id' },
        )
        .select('reserved_at_count')
        .single()
      if (error) throw refusal(error.message) ?? fail(error.message)
      // Stamped by the database with the count: what the outlet's open notes held of the product then.
      const onNotesAtCount = Number((data as { reserved_at_count: number }).reserved_at_count ?? 0)
      return { productId: input.productId, counted: input.counted, systemAtCount, onNotesAtCount }
    }),

  /** Sets every counted product to what was found, in one transaction; a count is posted once. */
  post: protectedProcedure.input(z.object({ opnameId: z.string().uuid() })).mutation(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    const opname = await loadOpname(ctx.userId, tenantId, input.opnameId)
    const { data, error } = await supabaseAdmin.rpc('stock_opname_post', {
      p_tenant_id: tenantId,
      p_opname_id: opname.id,
      p_user_id: ctx.userId,
    })
    if (error) throw refusal(error.message) ?? fail(error.message)
    const row = (Array.isArray(data) ? data[0] : data) as {
      lines_count: number
      lines_changed: number
      units_in: number
      units_out: number
    }
    const summary = {
      linesCount: row.lines_count,
      linesChanged: row.lines_changed,
      unitsIn: row.units_in,
      unitsOut: row.units_out,
    }
    await createAuditLog({
      userId: ctx.userId,
      userEmail: ctx.session.email || 'unknown',
      action: 'UPDATE',
      entityType: 'stock',
      entityId: opname.id,
      metadata: { procedure: 'stockOpname.post', stockOpname: true, outletId: opname.outlet_id, ...summary },
    })
    return summary
  }),

  /** Drops an open count; nothing in stock changes. */
  cancel: protectedProcedure.input(z.object({ opnameId: z.string().uuid() })).mutation(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    const opname = await loadOpname(ctx.userId, tenantId, input.opnameId)
    if (opname.status !== 'counting') throw new TRPCError({ code: 'CONFLICT', message: 'OPNAME_NOT_OPEN' })
    const { data, error } = await supabaseAdmin
      .from('stock_opnames')
      .update({ status: 'cancelled', cancelled_by: ctx.userId, cancelled_at: new Date().toISOString() })
      .eq('id', opname.id)
      .eq('status', 'counting')
      .select('id')
    if (error) throw refusal(error.message) ?? fail(error.message)
    if ((data?.length ?? 0) === 0) throw new TRPCError({ code: 'CONFLICT', message: 'OPNAME_NOT_OPEN' })
    return { success: true }
  }),
})
