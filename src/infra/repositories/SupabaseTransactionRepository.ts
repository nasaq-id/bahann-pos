import { supabaseAdmin as supabase } from '../supabase/server'
import type {
  Transaction,
  TransactionItem,
} from '@/domain/entities/Transaction'
import { InsufficientStockError } from '@/domain/errors/DomainException'
import type {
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
const PASS_THROUGH = ['Transaction not found', 'Insufficient payment amount', 'Cannot finalize transaction']

function saleError(message: string, action: string): Error {
  const short = /^INSUFFICIENT_STOCK:([0-9a-f-]+):(-?\d+):(\d+)$/.exec(message)
  if (short) return new InsufficientStockError(short[1], Number(short[2]), Number(short[3]))
  if (PASS_THROUGH.some((text) => message.startsWith(text))) return new Error(message)
  return new Error(`Failed to ${action}: ${message}`)
}

export class SupabaseTransactionRepository implements TransactionRepository {
  async createSale(
    transaction: Omit<Transaction, 'id' | 'createdAt'> & { createdAt?: Date },
    items: Omit<TransactionItem, 'id' | 'transactionId' | 'tenantId'>[],
    allowShortStock: boolean,
  ): Promise<{ id: string; replayed: boolean; shortages: StockShortage[] }> {
    const { data, error } = await supabase.rpc('pos_create_sale', {
      p_tx: {
        transaction_id: transaction.transactionId,
        tenant_id: transaction.tenantId,
        outlet_id: transaction.outletId,
        cashier_id: transaction.cashierId,
        device_id: transaction.deviceId,
        shift_id: transaction.shiftId,
        status: transaction.status,
        subtotal: transaction.subtotal,
        discount_amount: transaction.discountAmount,
        manual_discount: transaction.manualDiscount ?? 0,
        discount_reason: transaction.discountReason ?? null,
        discount_note: transaction.discountNote ?? null,
        tax_amount: transaction.taxAmount,
        total_amount: transaction.totalAmount,
        payment_method: transaction.paymentMethod,
        amount_paid: transaction.amountPaid,
        change_amount: transaction.changeAmount,
        notes: transaction.notes,
        created_at: transaction.createdAt?.toISOString() ?? null,
      },
      p_items: items.map((item) => ({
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
      p_allow_short: allowShortStock,
    })

    if (error) throw saleError(error.message, 'create transaction')
    return data as { id: string; replayed: boolean; shortages: StockShortage[] }
  }

  async finalizeSale(tenantId: string, id: string, amountPaid: number | undefined, actorId: string): Promise<{ alreadyCompleted: boolean; shortages: StockShortage[] }> {
    const { data, error } = await supabase.rpc('pos_finalize_sale', {
      p_tenant_id: tenantId,
      p_id: id,
      // NULL means "the total": the function reads it under the row lock.
      p_amount_paid: (amountPaid ?? null) as number,
      p_actor_id: actorId,
    })

    if (error) throw saleError(error.message, 'finalize transaction')
    return data as { alreadyCompleted: boolean; shortages: StockShortage[] }
  }

  async voidSale(tenantId: string, id: string, reason: string, voidedBy: string, operationId?: string): Promise<string> {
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
      .select('seq, event_type, actor_id, occurred_at, recorded_at, reason, changes, snapshot, actor:users!transaction_events_actor_id_fkey(name)')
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

  async findByTransactionId(transactionId: string): Promise<TransactionWithRelations | null> {
    const { data, error } = await supabase
      .from('transactions')
      .select(TRANSACTION_WITH_RELATIONS_SELECT)
      .eq('transaction_id', transactionId)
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
        { count: 'estimated' },
      )
      .in('outlet_id', outletIds)
      .order('created_at', { ascending: false })

    if (filters.outletId) query = query.eq('outlet_id', filters.outletId)
    if (filters.status) query = query.eq('status', filters.status)
    if (filters.dateFrom) query = query.gte('created_at', filters.dateFrom)
    if (filters.dateTo) query = query.lte('created_at', filters.dateTo)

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

  async findByOutletIdsForSummary(
    outletIds: string[],
    outletId: string | undefined,
    dateFrom: string,
    dateTo: string,
  ): Promise<Transaction[]> {
    let query = supabase
      .from('transactions')
      .select('*')
      .in('outlet_id', outletIds)
      .gte('created_at', dateFrom)
      .lte('created_at', dateTo)

    if (outletId) query = query.eq('outlet_id', outletId)

    const { data, error } = await query

    if (error) throw new Error(`Failed to fetch transaction summary: ${error.message}`)

    return (data as TransactionRow[]).map(toTransaction)
  }

  async updateToRefunded(id: string, reason: string, refundedBy: string, refundAmount: number): Promise<void> {
    const { error } = await supabase
      .from('transactions')
      .update({
        status: 'refunded',
        refund_reason: reason,
        refunded_by: refundedBy,
        refunded_at: new Date().toISOString(),
        refund_amount: refundAmount,
      })
      .eq('id', id)

    if (error) throw new Error(`Failed to refund transaction: ${error.message}`)
  }

  async countByOutletSince(outletId: string, since: string): Promise<number> {
    const { count } = await supabase
      .from('transactions')
      .select('id', { count: 'exact', head: true })
      .eq('outlet_id', outletId)
      .eq('status', 'completed')
      .gte('created_at', since)

    return count ?? 0
  }

}
