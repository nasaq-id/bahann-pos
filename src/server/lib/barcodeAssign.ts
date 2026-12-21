// Putting a product's own barcode (the one printed on its box) on it in the shop: from the "Pasang Barcode" page
// one scan per item, and from the counter when a scanned code is not known yet. Anyone at the store may give an
// item without a barcode its code; replacing a code is for staff who manage the catalogue (product.manage), and
// taking one off again is for them or for whoever put it on in the last ten minutes (an undo). A code another
// item already carries is refused with that item's name, so one code never sells two things. Every change is
// written to the audit log with the old and the new code.
import { TRPCError } from '@trpc/server'
import { z } from 'zod'
import { supabaseAdmin } from '@/infra/supabase/server'
import { createAuditLog } from '@/lib/audit'
import { hasStaffPermission } from '@/server/lib/tenant'

/** Printed codes: EAN/UPC digits, Code 128/39 letters, dashes, dots and slashes. */
export const barcodeSchema = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .regex(/^[0-9A-Za-z][0-9A-Za-z\-./]*$/, 'BARCODE_INVALID')

export const assignBarcodeInput = z.object({
  productId: z.string().uuid(),
  barcode: barcodeSchema,
  /** Replace the code the product already has (product.manage only). */
  replace: z.boolean().optional(),
})

export const clearBarcodeInput = z.object({
  productId: z.string().uuid(),
  /** The code the caller saw on the product; a code changed since then is not removed. */
  expect: z.string().trim().min(1).max(40),
})

/** Error codes the screens turn into text (products.barcodes.error.<code>). */
export type BarcodeErrorCode =
  'BARCODE_TAKEN' | 'BARCODE_ALREADY_SET' | 'BARCODE_CHANGED' | 'BARCODE_SERVICE' | 'BARCODE_NOT_YOURS'

const UNDO_WINDOW_MS = 10 * 60 * 1000

interface Actor {
  userId: string
  email: string
  session: { role?: string | null; tenantId?: string | null }
}

type ProductRow = { id: string; name: string; sku: string; barcode: string | null; item_type: string }

async function productOf(tenantId: string, productId: string): Promise<ProductRow> {
  const { data, error } = await supabaseAdmin
    .from('products')
    .select('id, name, sku, barcode, item_type')
    .eq('tenant_id', tenantId)
    .eq('id', productId)
    .maybeSingle()
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  if (!data) throw new TRPCError({ code: 'NOT_FOUND', message: 'Product not found' })
  return data as ProductRow
}

/** The other product of the store that carries this code, if any. */
async function holderOf(tenantId: string, barcode: string, exceptId: string) {
  const { data, error } = await supabaseAdmin
    .from('products')
    .select('id, name, sku')
    .eq('tenant_id', tenantId)
    .eq('barcode', barcode)
    .neq('id', exceptId)
    .limit(1)
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  return (data?.[0] as { id: string; name: string; sku: string } | undefined) ?? null
}

function refuse(code: BarcodeErrorCode, detail?: string): never {
  throw new TRPCError({ code: 'CONFLICT', message: detail ? `${code}:${detail}` : code })
}

export async function assignBarcode(actor: Actor, input: z.infer<typeof assignBarcodeInput>) {
  const tenantId = actor.session.tenantId!
  const product = await productOf(tenantId, input.productId)
  const barcode = input.barcode
  if (product.item_type === 'SERVICE') refuse('BARCODE_SERVICE')
  if (product.barcode === barcode) return { id: product.id, name: product.name, sku: product.sku, barcode }

  const holder = await holderOf(tenantId, barcode, product.id)
  if (holder) refuse('BARCODE_TAKEN', holder.name)

  if (product.barcode) {
    if (!input.replace) refuse('BARCODE_ALREADY_SET', product.barcode)
    if (!(await hasStaffPermission(actor.userId, actor.session, 'product.manage')))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'product.manage' })
  }

  // Only while the product still has the code we read, so two people scanning at once cannot both win.
  let update = supabaseAdmin.from('products').update({ barcode }).eq('tenant_id', tenantId).eq('id', product.id)
  update = product.barcode ? update.eq('barcode', product.barcode) : update.or('barcode.is.null,barcode.eq.')
  const { data, error } = await update.select('id')
  if (error) {
    if (error.code === '23505') {
      const late = await holderOf(tenantId, barcode, product.id)
      refuse('BARCODE_TAKEN', late?.name)
    }
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  }
  if (!data || data.length === 0) refuse('BARCODE_CHANGED')

  await createAuditLog({
    userId: actor.userId,
    userEmail: actor.email,
    action: 'UPDATE',
    entityType: 'product',
    entityId: product.id,
    changes: { barcode: { from: product.barcode, to: barcode } },
    metadata: { barcodeAction: product.barcode ? 'replace' : 'assign', barcode, product: product.name },
  })
  return { id: product.id, name: product.name, sku: product.sku, barcode }
}

export async function clearBarcode(actor: Actor, input: z.infer<typeof clearBarcodeInput>) {
  const tenantId = actor.session.tenantId!
  const product = await productOf(tenantId, input.productId)
  if (product.barcode !== input.expect) refuse('BARCODE_CHANGED')

  if (!(await hasStaffPermission(actor.userId, actor.session, 'product.manage'))) {
    // An undo of the caller's own scan, shortly after.
    const since = new Date(Date.now() - UNDO_WINDOW_MS).toISOString()
    const { data: mine, error } = await supabaseAdmin
      .from('audit_logs')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('entity_id', product.id)
      .eq('user_id', actor.userId)
      .eq('metadata->>barcode', input.expect)
      .gte('created_at', since)
      .limit(1)
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    if (!mine || mine.length === 0) refuse('BARCODE_NOT_YOURS')
  }

  const { data, error } = await supabaseAdmin
    .from('products')
    .update({ barcode: null })
    .eq('tenant_id', tenantId)
    .eq('id', product.id)
    .eq('barcode', input.expect)
    .select('id')
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  if (!data || data.length === 0) refuse('BARCODE_CHANGED')

  await createAuditLog({
    userId: actor.userId,
    userEmail: actor.email,
    action: 'UPDATE',
    entityType: 'product',
    entityId: product.id,
    changes: { barcode: { from: input.expect, to: null } },
    metadata: { barcodeAction: 'clear', product: product.name },
  })
  return { id: product.id, barcode: null }
}
