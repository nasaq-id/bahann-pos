/**
 * Sends the store's WhatsApp messages from whatsapp_outbox through the WhatsApp Cloud API (migration 073,
 * docs/WHATSAPP.md).
 *
 * Rows are written by the database in the same transaction as the void, refund, exchange or payment, so sending can
 * happen any time after: right after each mutation (the tRPC middleware schedules dispatchWhatsApp with after()),
 * from the daily cron, and from the settings page. whatsapp_claim hands each row to one sender; a failed send is
 * tried again later (1, 5, 30 minutes, 2 hours) and given up after 5 tries or when Meta says it can never go.
 */

import { supabaseAdmin } from '@/infra/supabase/server'
import { logger } from '@/lib/logger'
import { correctionParams, receiptParams, type CorrectionPayload, type ReceiptData } from '@/lib/business/whatsappText'
import { whatsappConfig, type WhatsAppConfig } from './whatsappConfig'

export interface OutboxRow {
  id: string
  tenant_id: string
  kind: 'correction' | 'receipt' | 'test'
  to_number: string
  transaction_id: string | null
  payload: Record<string, unknown>
  attempts: number
}

const MAX_ATTEMPTS = 5
const RETRY_MINUTES = [1, 5, 30, 120]

export class WhatsAppSendError extends Error {
  constructor(
    message: string,
    readonly retry: boolean,
  ) {
    super(message)
  }
}

/** One template message. Returns Meta's message id. */
export async function sendTemplate(
  config: WhatsAppConfig,
  to: string,
  template: string,
  language: string,
  params: string[],
): Promise<string> {
  let res: Response
  try {
    res = await fetch(`https://graph.facebook.com/${config.apiVersion}/${config.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: template,
          language: { code: language },
          ...(params.length
            ? { components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] }
            : {}),
        },
      }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch (e) {
    throw new WhatsAppSendError(e instanceof Error ? e.message : 'network error', true)
  }
  const body = (await res.json().catch(() => ({}))) as {
    messages?: { id: string }[]
    error?: { message?: string; code?: number }
  }
  if (res.ok && body.messages?.[0]?.id) return body.messages[0].id
  const message = `${res.status} ${body.error?.code ?? ''} ${body.error?.message ?? 'no message id'}`.trim()
  // Rate limits, Meta's own trouble and an expired token can pass; a bad number or template will not.
  const retry = res.status === 429 || res.status >= 500 || res.status === 401 || body.error?.code === 190
  throw new WhatsAppSendError(message, retry)
}

/** The receipt of a paid sale, as the customer sees it. */
export async function loadReceipt(tenantId: string, transactionId: string): Promise<ReceiptData | null> {
  const [{ data: sale }, { data: items }, { data: tenant }] = await Promise.all([
    supabaseAdmin
      .from('transactions')
      .select(
        'transaction_id, created_at, status, total_amount, discount_amount, payment_method, amount_paid, change_amount',
      )
      .eq('id', transactionId)
      .eq('tenant_id', tenantId)
      .maybeSingle(),
    supabaseAdmin
      .from('transaction_items')
      .select('product_name, quantity, line_total')
      .eq('transaction_id', transactionId)
      .order('created_at'),
    supabaseAdmin.from('tenants').select('name, display_name').eq('id', tenantId).maybeSingle(),
  ])
  if (!sale) return null
  return {
    store: tenant?.display_name?.trim() || tenant?.name || 'Laku POS',
    saleNumber: sale.transaction_id,
    at: sale.created_at ?? new Date().toISOString(),
    items: (items ?? []).map((i) => ({
      name: i.product_name ?? '-',
      quantity: Number(i.quantity),
      lineTotal: Number(i.line_total),
    })),
    discount: Number(sale.discount_amount ?? 0),
    total: Number(sale.total_amount),
    paymentMethod: sale.payment_method,
    amountPaid: sale.amount_paid != null ? Number(sale.amount_paid) : null,
    change: sale.change_amount != null ? Number(sale.change_amount) : null,
  }
}

async function messageFor(
  config: WhatsAppConfig,
  row: OutboxRow,
): Promise<{ template: string; language: string; params: string[] }> {
  if (row.kind === 'test')
    return { template: config.templates.test, language: config.templates.testLanguage, params: [] }
  if (row.kind === 'correction') {
    return {
      template: config.templates.correction,
      language: config.language,
      params: correctionParams(row.payload as unknown as CorrectionPayload),
    }
  }
  const receipt = row.transaction_id ? await loadReceipt(row.tenant_id, row.transaction_id) : null
  if (!receipt) throw new WhatsAppSendError('SALE_NOT_FOUND', false)
  return { template: config.templates.receipt, language: config.language, params: receiptParams(receipt) }
}

export interface DispatchResult {
  configured: boolean
  sent: number
  retrying: number
  failed: number
}

/** Sends what is due, for one store or all of them. */
export async function dispatchWhatsApp(opts: { tenantId?: string; limit?: number } = {}): Promise<DispatchResult> {
  const config = whatsappConfig()
  const result: DispatchResult = { configured: Boolean(config), sent: 0, retrying: 0, failed: 0 }
  if (!config) return result

  const { data, error } = await supabaseAdmin.rpc('whatsapp_claim', {
    p_limit: opts.limit ?? 20,
    p_tenant_id: opts.tenantId ?? null,
  })
  if (error) {
    logger.error('whatsapp claim failed', { error: error.message })
    return result
  }

  for (const row of (data ?? []) as OutboxRow[]) {
    try {
      const message = await messageFor(config, row)
      const id = await sendTemplate(config, row.to_number, message.template, message.language, message.params)
      await supabaseAdmin
        .from('whatsapp_outbox')
        .update({ status: 'sent', sent_at: new Date().toISOString(), provider_message_id: id, last_error: null })
        .eq('id', row.id)
      result.sent++
    } catch (e) {
      const err =
        e instanceof WhatsAppSendError ? e : new WhatsAppSendError(e instanceof Error ? e.message : String(e), true)
      const giveUp = !err.retry || row.attempts >= MAX_ATTEMPTS
      const wait = RETRY_MINUTES[Math.min(row.attempts - 1, RETRY_MINUTES.length - 1)] ?? 1
      await supabaseAdmin
        .from('whatsapp_outbox')
        .update({
          status: giveUp ? 'failed' : 'pending',
          last_error: err.message.slice(0, 500),
          next_attempt_at: new Date(Date.now() + wait * 60_000).toISOString(),
        })
        .eq('id', row.id)
      if (giveUp) result.failed++
      else result.retrying++
      logger.warn('whatsapp send failed', { id: row.id, kind: row.kind, error: err.message, giveUp })
    }
  }
  return result
}

/** Queues a message that is not tied to the sale history: a receipt sent by hand, or a test. */
export async function enqueueWhatsApp(row: {
  tenantId: string
  kind: 'receipt' | 'test'
  to: string
  transactionId?: string | null
  dedupeKey: string
  payload?: Record<string, unknown>
  createdBy: string
}): Promise<string> {
  const { data, error } = await supabaseAdmin
    .from('whatsapp_outbox')
    .upsert(
      {
        tenant_id: row.tenantId,
        kind: row.kind,
        to_number: row.to,
        transaction_id: row.transactionId ?? null,
        dedupe_key: row.dedupeKey,
        payload: row.payload ?? {},
        created_by: row.createdBy,
      },
      { onConflict: 'dedupe_key', ignoreDuplicates: true },
    )
    .select('id')
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (data?.id) return data.id
  const { data: existing } = await supabaseAdmin
    .from('whatsapp_outbox')
    .select('id')
    .eq('dedupe_key', row.dedupeKey)
    .single()
  return existing!.id
}
