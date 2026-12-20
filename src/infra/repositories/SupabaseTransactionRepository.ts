import { supabaseAdmin as supabase } from '../supabase/server'
import type { Database } from '../database.types'
import type { Transaction, TransactionItem } from '@/domain/entities/Transaction'
import { InsufficientStockError } from '@/domain/errors/DomainException'
import type {
  CheckoutWrite,
  CheckoutWriteResult,
  LoyaltyOutcome,
  StockShortage,
  TransactionEvent,
  TransactionRepository,
  TransactionFilters,
  TransactionWithRelations,
  TransactionSummary,
} from '@/domain/repositories/TransactionRepository'

interface TransactionRow {
  id: string
  transaction_id: string
  tenant_id: string
  outlet_id: string
  cashier_id: string
  device_id: string | null
  shift_id: string | null
  status: string
  subtotal: number
  discount_amount: number
  manual_discount?: number | null
  discount_reason?: string | null
  discount_note?: string | null
  tax_amount: number
  total_amount: number
  payment_method: string
  amount_paid: number
  change_amount: number
  notes: string | null
  void_reason: string | null
  voided_by: string | null
  voided_at: string | null
  refund_reason: string | null
  refunded_by: string | null
  refunded_at: string | null
  refund_amount: number | null
  exchange_credit?: number | null
  created_at: string | null
}

interface TransactionItemRow {
  id: string
  tenant_id: string
  transaction_id: string
  product_id: string
  product_name: string
  product_sku: string
  quantity: number
  unit_price: number
  line_total: number
  list_price?: number | null
  discount_reason?: string | null
  discount_note?: string | null
}

/** PostgREST returns at most 1000 rows per request; read a whole result page by page. */
const READ_PAGE = 1000
async function readAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  what: string,
): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await page(from, from + READ_PAGE - 1)
    if (error) throw new Error(`Failed to fetch ${what}: ${error.message}`)
    rows.push(...((data ?? []) as T[]))
    if (!data || data.length < READ_PAGE) return rows
  }
}

const TRANSACTION_WITH_RELATIONS_SELECT = `
  *,
  transaction_items (*),
  outlets (id, name, address),
  cashier:users!cashier_id (id, name, email)
`

function toTransaction(row: TransactionRow): Transaction {
  return {
    id: row.id,
    transactionId: row.transaction_id,
    tenantId: row.tenant_id,
    outletId: row.outlet_id,
    cashierId: row.cashier_id,
    deviceId: row.device_id,
    shiftId: row.shift_id,
    status: row.status as Transaction['status'],
    subtotal: row.subtotal,
    discountAmount: row.discount_amount,
    manualDiscount: Number(row.manual_discount ?? 0),
    discountReason: row.discount_reason ?? null,
    discountNote: row.discount_note ?? null,
    taxAmount: row.tax_amount,
    totalAmount: row.total_amount,
    paymentMethod: row.payment_method as Transaction['paymentMethod'],
    amountPaid: row.amount_paid,
    changeAmount: row.change_amount,
    notes: row.notes,
    voidReason: row.void_reason,
    voidedBy: row.voided_by,
    voidedAt: row.voided_at ? new Date(row.voided_at) : null,
    refundReason: row.refund_reason,
    refundedBy: row.refunded_by,
    refundedAt: row.refunded_at ? new Date(row.refunded_at) : null,
    refundAmount: row.refund_amount,
    exchangeCredit: Number(row.exchange_credit ?? 0),
    createdAt: row.created_at ? new Date(row.created_at) : new Date(),
  }
}

function toTransactionItem(row: TransactionItemRow): TransactionItem {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    transactionId: row.transaction_id,
    productId: row.product_id,
    productName: row.product_name,
    productSku: row.product_sku,
    quantity: row.quantity,
    unitPrice: row.unit_price,
    lineTotal: row.line_total,
    listPrice: row.list_price == null ? null : Number(row.list_price),
    discountReason: row.discount_reason ?? null,
    discountNote: row.discount_note ?? null,
  }
}

// Messages the sale functions raise (061_atomic_sales.sql) that callers act on; anything else is a server fault.
const PASS_THROUGH = [
  'Transaction not found',
  'Insufficient payment amount',
  'Cannot finalize transaction',
  'Payment not found',
  'Payment has expired',
  'Payment is not pending',
  'Payment is not linked to a transaction',
  'Promotion usage limit reached',
  'SERVICE_ORDER_NOT_FOUND',
  'SERVICE_ORDER_NOT_OPEN',
  'SERVICE_ORDER_CHANGED',
  'VOUCHER_NOT_FOUND',
  'VOUCHER_OTHER_CUSTOMER',
  'VOUCHER_NOT_AVAILABLE',
  'VOUCHER_EXPIRED',
]

function saleError(message: string, action: string): Error {
  const short = /^INSUFFICIENT_STOCK:([0-9a-f-]+):(-?\d+):(\d+)$/.exec(message)
  if (short) return new InsufficientStockError(short[1], Number(short[2]), Number(short[3]))
  if (PASS_THROUGH.some((text) => message.startsWith(text))) return new Error(message)
  return new Error(`Failed to ${action}: ${message}`)
}

export class SupabaseTransactionRepository implements TransactionRepository {
  async checkout(input: CheckoutWrite): Promise<CheckoutWriteResult> {
    const t = input.transaction
    const { data, error } = await supabase.rpc('pos_checkout', {
      p_tx: {
        transaction_id: t.transactionId,
        tenant_id: t.tenantId,
        outlet_id: t.outletId,
        cashier_id: t.cashierId,
        device_id: t.deviceId,
        shift_id: t.shiftId,
        status: t.status,
        subtotal: t.subtotal,
        discount_amount: t.discountAmount,
        manual_discount: t.manualDiscount ?? 0,
        discount_reason: t.discountReason ?? null,
        discount_note: t.discountNote ?? null,
        tax_amount: t.taxAmount,
        total_amount: t.totalAmount,
        payment_method: t.paymentMethod,
        amount_paid: t.amountPaid,
        change_amount: t.changeAmount,
        notes: t.notes,
        created_at: t.createdAt?.toISOString() ?? null,
        customer_id: t.customerId ?? null,
        vehicle_id: t.vehicleId ?? null,
        service_order_id: t.serviceOrderId ?? null,
        voucher_id: t.voucherId ?? null,
        voucher_discount: t.voucherDiscount ?? 0,
      },
      p_items: input.items.map((item) => ({
        product_id: item.productId,
        product_name: item.productName,
        product_sku: item.productSku,
        quantity: item.quantity,
        unit_price: item.unitPrice,
        line_total: item.lineTotal,
        unit_cost: item.unitCost ?? null,
        list_price: item.listPrice ?? null,
        discount_reason: item.discountReason ?? null,
        discount_note: item.discountNote ?? null,
      })),
      p_payment: {
        instant: input.payment.instant,
        method_code: input.payment.methodCode,
        payment_method_id: input.payment.paymentMethodId,
        qris_content: input.payment.qrisContent ?? null,
        expired_at: input.payment.expiresAt?.toISOString() ?? null,
        customer_name: input.payment.customerName ?? null,
        customer_phone: input.payment.customerPhone ?? null,
        notes: input.payment.notes ?? null,
      },
      p_note: input.note
        ? {
            service_order_id: input.note.serviceOrderId,
            customer_id: input.note.customerId,
            voucher_id: input.note.voucher?.id ?? null,
            voucher_code: input.note.voucher?.code ?? null,
          }
        : null,
      p_promo: input.promotion
        ? {
            promotion_id: input.promotion.promotionId,
            discount: input.promotion.discount,
            enforce_limit: input.promotion.enforceLimit,
          }
        : null,
      p_allow_short: input.allowShortStock,
      p_actor_id: input.actorId,
    } as unknown as Database['public']['Functions']['pos_checkout']['Args'])

    if (error) throw saleError(error.message, 'check out')
    const result = data as unknown as CheckoutWriteResult
    return { ...result, amount: Number(result.amount) }
  }

  async replayCheckout(id: string): Promise<CheckoutWriteResult> {
    const { data, error } = await supabase.rpc('pos_checkout_replay', { p_transaction_id: id })
    if (error) throw saleError(error.message, 'read checkout')
    const result = data as unknown as CheckoutWriteResult
    return { ...result, amount: Number(result.amount) }
  }

  async confirmPayment(
    tenantId: string,
    paymentId: string,
    actorId: string,
    proofUrl: string | null,
    notes: string | null,
    reference?: string | null,
  ) {
    const { data, error } =
      reference !== undefined && reference !== null
        ? await supabase.rpc('pos_confirm_qris', {
            p_tenant_id: tenantId,
            p_payment_id: paymentId,
            p_actor_id: actorId,
            p_reference: reference,
            p_notes: notes as string,
          })
        : await supabase.rpc('pos_confirm_payment', {
            p_tenant_id: tenantId,
            p_payment_id: paymentId,
            p_actor_id: actorId,
            p_proof_url: proofUrl as string,
            p_notes: notes as string,
          })

    if (error) throw saleError(error.message, 'confirm payment')
    return data as unknown as {
      alreadyPaid: boolean
      transactionId: string
      shortages: StockShortage[]
      loyalty: LoyaltyOutcome | null
    }
  }

  async cancelNoteCheckouts(
    tenantId: string,
    serviceOrderId: string,
    onlyPaymentId: string | null,
    actorId: string,
  ): Promise<number> {
    const { data, error } = await supabase.rpc('pos_cancel_note_checkouts', {
      p_tenant_id: tenantId,
      p_service_order_id: serviceOrderId,
      p_except_number: null as unknown as string,
      p_only_payment: onlyPaymentId as string,
      p_actor_id: actorId,
    })

    if (error) throw saleError(error.message, 'cancel note checkouts')
    return (data as number | null) ?? 0
  }

  async voidSale(
    tenantId: string,
    id: string,
    reason: string,
    voidedBy: string,
    operationId?: string,
  ): Promise<string> {
    const { data, error } = await supabase.rpc('pos_void_sale', {
      p_tenant_id: tenantId,
      p_id: id,
      p_reason: reason,
      p_voided_by: voidedBy,
      ...(operationId ? { p_operation_id: operationId } : {}),
    })

    if (error) throw saleError(error.message, 'void transaction')
    return data as string
  }

  async findEvents(tenantId: string, id: string): Promise<TransactionEvent[]> {
    const { data, error } = await supabase
      .from('transaction_events')
      .select(
        'seq, event_type, actor_id, occurred_at, recorded_at, reason, changes, snapshot, actor:users!transaction_events_actor_id_fkey(name)',
      )
      .eq('tenant_id', tenantId)
      .eq('transaction_id', id)
      .order('seq', { ascending: true })

    if (error) throw new Error(`Failed to fetch transaction history: ${error.message}`)
    return (data ?? []).map((row) => ({
      seq: row.seq,
      type: row.event_type as TransactionEvent['type'],
      actorId: row.actor_id,
      actorName: (row.actor as unknown as { name: string } | null)?.name ?? null,
      occurredAt: new Date(row.occurred_at),
      recordedAt: new Date(row.recorded_at),
      reason: row.reason,
      changes: row.changes as Record<string, unknown> | null,
      snapshot: row.snapshot as Record<string, unknown>,
    }))
  }

  async findById(id: string): Promise<TransactionWithRelations | null> {
    const { data, error } = await supabase
      .from('transactions')
      .select(TRANSACTION_WITH_RELATIONS_SELECT)
      .eq('id', id)
      .single()

    if (error || !data) return null

    const row = data as TransactionRow & {
      transaction_items: TransactionItemRow[]
      outlets: { id: string; name: string; address?: string } | null
      cashier: { id: string; name: string; email?: string } | null
    }

    return {
      ...toTransaction(row),
      items: (row.transaction_items ?? []).map(toTransactionItem),
      outlet: row.outlets ?? undefined,
      cashier: row.cashier ?? undefined,
    }
  }

  async findByTransactionId(tenantId: string, transactionId: string): Promise<TransactionWithRelations | null> {
    const { data, error } = await supabase
      .from('transactions')
      .select(TRANSACTION_WITH_RELATIONS_SELECT)
      .eq('tenant_id', tenantId)
      .eq('transaction_id', transactionId)
      .maybeSingle()

    if (error || !data) return null

    const row = data as TransactionRow & {
      transaction_items: TransactionItemRow[]
      outlets: { id: string; name: string; address?: string } | null
      cashier: { id: string; name: string; email?: string } | null
    }

    return {
      ...toTransaction(row),
      items: (row.transaction_items ?? []).map(toTransactionItem),
      outlet: row.outlets ?? undefined,
      cashier: row.cashier ?? undefined,
    }
  }

  async findByOutletIds(
    outletIds: string[],
    filters: TransactionFilters,
  ): Promise<{ transactions: TransactionWithRelations[]; total: number }> {
    let query = supabase
      .from('transactions')
      .select(
        `
        *,
        transaction_items (*),
        outlets (id, name),
        cashier:users!cashier_id (id, name)
      `,
        // A search narrows the list to a few rows, where the planner's estimate is far off: count those exactly.
        { count: filters.search ? 'exact' : 'estimated' },
      )
      .in('outlet_id', outletIds)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })

    if (filters.outletId) query = query.eq('outlet_id', filters.outletId)
    if (filters.status) query = query.eq('status', filters.status)
    if (filters.dateFrom) query = query.gte('created_at', filters.dateFrom)
    if (filters.dateTo) query = query.lte('created_at', filters.dateTo)
    // The router keeps only letters, digits and '-', so nothing here is a LIKE wildcard.
    if (filters.search) query = query.ilike('transaction_id', `%${filters.search}%`)

    const limit = filters.limit ?? 50
    const offset = filters.offset ?? 0
    query = query.range(offset, offset + limit - 1)

    const { data, count, error } = await query

    if (error) throw new Error(`Failed to fetch transactions: ${error.message}`)

    const transactions = (data ?? []).map((row) => {
      const r = row as TransactionRow & {
        transaction_items: TransactionItemRow[]
        outlets: { id: string; name: string } | null
        cashier: { id: string; name: string } | null
      }
      return {
        ...toTransaction(r),
        items: (r.transaction_items ?? []).map(toTransactionItem),
        outlet: r.outlets ?? undefined,
        cashier: r.cashier ?? undefined,
      }
    })

    return { transactions, total: count ?? 0 }
  }

  async findRefundsForSummary(outletIds: string[], outletId: string | undefined, dateFrom: string, dateTo: string) {
    const rows = await readAllRows<{ amount: number | string; payment_method: string }>(
      (from, to) =>
        supabase
          .from('transaction_refunds')
          .select('amount, payment_method, sale:transactions!transaction_id!inner(outlet_id)')
          .in('sale.outlet_id', outletId ? [outletId] : outletIds)
          .gte('created_at', dateFrom)
          .lte('created_at', dateTo)
          .order('id')
          .range(from, to),
      'refunds for the summary',
    )
    return rows.map((r) => ({ amount: Number(r.amount), paymentMethod: r.payment_method }))
  }

  async findByOutletIdsForSummary(
    outletIds: string[],
    outletId: string | undefined,
    dateFrom: string,
    dateTo: string,
  ): Promise<Transaction[]> {
    const rows = await readAllRows<TransactionRow>((from, to) => {
      let query = supabase
        .from('transactions')
        .select('*')
        .in('outlet_id', outletIds)
        .gte('created_at', dateFrom)
        .lte('created_at', dateTo)
      if (outletId) query = query.eq('outlet_id', outletId)
      return query.order('id').range(from, to)
    }, 'transaction summary')

    return rows.map(toTransaction)
  }

  async countByOutletSince(outletId: string, since: string): Promise<number> {
    const { count } = await supabase
      .from('transactions')
      .select('id', { count: 'exact', head: true })
      .eq('outlet_id', outletId)
      .in('status', ['completed', 'refunded'])
      .gte('created_at', since)

    return count ?? 0
  }
}
