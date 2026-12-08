import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure, adminProcedure } from '../trpc'
import { supabaseAdmin } from '@/infra/supabase/server'
import { createAuditLog } from '@/lib/audit'
import { assertOutletAccessible } from '@/server/lib/tenant'
import { normalizeWaNumber, receiptPlainText } from '@/lib/business/whatsappText'
import { whatsappConfigured } from '@/server/lib/whatsappConfig'
import { dispatchWhatsApp, enqueueWhatsApp, loadReceipt } from '@/server/lib/whatsapp'

/**
 * The store's WhatsApp messages (migration 073, docs/WHATSAPP.md): the owner's numbers for voids, refunds and
 * exchanges, receipts to customers, and what was sent.
 */

function tenantOf(session: { tenantId?: string | null } | null | undefined): string {
  const tenantId = session?.tenantId
  if (!tenantId)
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Business profile not found. Complete the setup first.' })
  return tenantId
}

async function paidSale(userId: string, tenantId: string, transactionId: string) {
  const { data: sale } = await supabaseAdmin
    .from('transactions')
    .select('id, outlet_id, status, customer_id')
    .eq('id', transactionId)
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (!sale) throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
  if (sale.outlet_id) await assertOutletAccessible(userId, tenantId, sale.outlet_id)
  if (sale.status !== 'completed') throw new TRPCError({ code: 'BAD_REQUEST', message: 'WA_NOT_PAID' })
  return sale
}

export const whatsappRouter = router({
  settings: adminProcedure.query(async ({ ctx }) => {
    const tenantId = tenantOf(ctx.session)
    const [{ data: tenant }, { data: me }] = await Promise.all([
      supabaseAdmin
        .from('tenants')
        .select('wa_owner_numbers, wa_notify_corrections, wa_send_receipts')
        .eq('id', tenantId)
        .maybeSingle(),
      supabaseAdmin.from('users').select('whatsapp_number').eq('id', ctx.userId).maybeSingle(),
    ])
    return {
      configured: whatsappConfigured(),
      ownerNumbers: tenant?.wa_owner_numbers ?? [],
      notifyCorrections: tenant?.wa_notify_corrections ?? false,
      sendReceipts: tenant?.wa_send_receipts ?? false,
      suggestedNumber: normalizeWaNumber(me?.whatsapp_number),
    }
  }),

  save: adminProcedure
    .input(
      z.object({
        ownerNumbers: z.array(z.string().max(30)).max(3),
        notifyCorrections: z.boolean(),
        sendReceipts: z.boolean(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = tenantOf(ctx.session)
      const numbers: string[] = []
      for (const raw of input.ownerNumbers) {
        if (!raw.trim()) continue
        const n = normalizeWaNumber(raw)
        if (!n) throw new TRPCError({ code: 'BAD_REQUEST', message: 'WA_NUMBER' })
        if (!numbers.includes(n)) numbers.push(n)
      }
      if (input.notifyCorrections && numbers.length === 0)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'WA_NO_NUMBER' })
      const { data: before } = await supabaseAdmin
        .from('tenants')
        .select('wa_owner_numbers, wa_notify_corrections, wa_send_receipts')
        .eq('id', tenantId)
        .maybeSingle()
      const after = {
        wa_owner_numbers: numbers,
        wa_notify_corrections: input.notifyCorrections,
        wa_send_receipts: input.sendReceipts,
      }
      const { error } = await supabaseAdmin.from('tenants').update(after).eq('id', tenantId)
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'tenant',
        entityId: tenantId,
        changes: { before: before ?? {}, after },
        metadata: { action: 'set_whatsapp' },
      })
      return { ownerNumbers: numbers }
    }),

  /** Meta's hello_world template to each owner number, to see that the connection works. */
  sendTest: adminProcedure.mutation(async ({ ctx }) => {
    const tenantId = tenantOf(ctx.session)
    if (!whatsappConfigured()) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'WA_NOT_CONNECTED' })
    const { data: tenant } = await supabaseAdmin
      .from('tenants')
      .select('wa_owner_numbers')
      .eq('id', tenantId)
      .maybeSingle()
    const numbers = tenant?.wa_owner_numbers ?? []
    if (numbers.length === 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'WA_NO_NUMBER' })
    const minute = Math.floor(Date.now() / 60_000)
    for (const to of numbers) {
      await enqueueWhatsApp({
        tenantId,
        kind: 'test',
        to,
        dedupeKey: `test:${tenantId}:${to}:${minute}`,
        createdBy: ctx.userId,
      })
    }
    return dispatchWhatsApp({ tenantId })
  }),

  /** The last messages, newest first, for the settings page. */
  recent: adminProcedure.query(async ({ ctx }) => {
    const tenantId = tenantOf(ctx.session)
    const { data, error } = await supabaseAdmin
      .from('whatsapp_outbox')
      .select('id, kind, to_number, status, attempts, last_error, created_at, sent_at, payload')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(20)
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    return (data ?? []).map((r) => {
      const p = (r.payload ?? {}) as { saleNumber?: string; action?: string }
      return {
        id: r.id,
        kind: r.kind,
        to: r.to_number,
        status: r.status,
        attempts: r.attempts,
        error: r.last_error,
        createdAt: r.created_at,
        sentAt: r.sent_at,
        saleNumber: p.saleNumber ?? null,
        action: p.action ?? null,
      }
    })
  }),

  /** A paid sale's receipt as text, the customer's number if the sale has one, and whether the store can send it itself. */
  receipt: protectedProcedure.input(z.object({ transactionId: z.string().uuid() })).query(async ({ input, ctx }) => {
    const tenantId = tenantOf(ctx.session)
    const sale = await paidSale(ctx.userId, tenantId, input.transactionId)
    const receipt = await loadReceipt(tenantId, sale.id)
    if (!receipt) throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
    let customerPhone: string | null = null
    let customer: { id: string; name: string } | null = null
    if (sale.customer_id) {
      const { data: c } = await supabaseAdmin
        .from('customers')
        .select('id, name, phone')
        .eq('id', sale.customer_id)
        .eq('tenant_id', tenantId)
        .maybeSingle()
      customerPhone = normalizeWaNumber(c?.phone)
      if (c) customer = { id: c.id as string, name: c.name as string }
    }
    return { configured: whatsappConfigured(), customerPhone, customer, text: receiptPlainText(receipt) }
  }),

  /**
   * Keeps the number a receipt was sent to on the sale's customer when they had none, so it serves the next receipt
   * and the service reminders (migration 080). Never replaces a number already there.
   */
  saveCustomerPhone: protectedProcedure
    .input(z.object({ transactionId: z.string().uuid(), phone: z.string().max(30) }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = tenantOf(ctx.session)
      const number = normalizeWaNumber(input.phone)
      if (!number) throw new TRPCError({ code: 'BAD_REQUEST', message: 'WA_NUMBER' })
      const sale = await paidSale(ctx.userId, tenantId, input.transactionId)
      if (!sale.customer_id) return { saved: false }
      const { data, error } = await supabaseAdmin
        .from('customers')
        .update({ phone: `0${number.slice(2)}` })
        .eq('id', sale.customer_id)
        .eq('tenant_id', tenantId)
        .is('phone', null)
        .select('id')
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      return { saved: (data ?? []).length > 0 }
    }),

  /** Sends a paid sale's receipt to a number from the store's WhatsApp Business number. */
  sendReceipt: protectedProcedure
    .input(z.object({ transactionId: z.string().uuid(), phone: z.string().max(30) }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = tenantOf(ctx.session)
      const to = normalizeWaNumber(input.phone)
      if (!to) throw new TRPCError({ code: 'BAD_REQUEST', message: 'WA_NUMBER' })
      const sale = await paidSale(ctx.userId, tenantId, input.transactionId)
      if (!whatsappConfigured()) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'WA_NOT_CONNECTED' })
      const minute = Math.floor(Date.now() / 60_000)
      const id = await enqueueWhatsApp({
        tenantId,
        kind: 'receipt',
        to,
        transactionId: sale.id,
        dedupeKey: `receipt-manual:${sale.id}:${to}:${minute}`,
        createdBy: ctx.userId,
      })
      await dispatchWhatsApp({ tenantId })
      const { data: row } = await supabaseAdmin
        .from('whatsapp_outbox')
        .select('status, last_error')
        .eq('id', id)
        .maybeSingle()
      return { status: row?.status ?? 'pending', error: row?.last_error ?? null }
    }),
})
