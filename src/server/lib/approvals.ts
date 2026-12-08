// Void, refund and exchange requests and their decisions. The writes happen in pos_request_approval and pos_decide_approval
// (supabase/migrations/064_atomic_approvals_refunds.sql), each in one database transaction; this module checks who
// may do it, calls them, maps their errors and writes the audit log.
import { TRPCError } from '@trpc/server'
import { supabaseAdmin } from '@/infra/supabase/server'
import { createAuditLog } from '@/lib/audit'
import { assertOutletAccessible, requirePermission } from '@/server/lib/tenant'

export type ApprovalActionType = 'void' | 'refund' | 'exchange'

/** One line of a refund: which sold item, how many, and whether it goes back to stock. */
export interface RefundLineInput {
  itemId: string
  quantity: number
  restock: boolean
}

/** An exchange: what comes back from the sale, what the customer takes instead, and the new sale's number. */
export interface ExchangeInput {
  returnLines: RefundLineInput[]
  newItems: { productId: string; quantity: number }[]
  number: string
}

/** Errors the approval functions raise, as tRPC errors; the screens translate the codes (friendlyError). */
export function approvalError(error: { message: string }): TRPCError {
  const message = error.message
  if (message === 'Transaction not found' || message === 'Approval request not found') {
    return new TRPCError({ code: 'NOT_FOUND', message })
  }
  if (message.startsWith('A pending approval request already exists')) {
    return new TRPCError({
      code: 'CONFLICT',
      message: 'A pending approval request already exists for this transaction',
    })
  }
  if (
    message === 'Approval request is not pending' ||
    message === 'VOID_WINDOW_CLOSED' ||
    message === 'VOID_AFTER_REFUND' ||
    message === 'VOID_EXCHANGE_SALE' ||
    message.startsWith('EXCHANGE_') ||
    message === 'Insufficient payment amount' ||
    message.startsWith('REFUND_') ||
    message.startsWith('Can only ') ||
    message.startsWith('Reason must be') ||
    message === 'Transaction ID conflict' ||
    message === 'APPROVAL_REQUIRED'
  ) {
    return new TRPCError({ code: 'BAD_REQUEST', message })
  }
  if (message.startsWith('INSUFFICIENT_STOCK')) return new TRPCError({ code: 'BAD_REQUEST', message })
  if (message === 'Product not found') return new TRPCError({ code: 'NOT_FOUND', message })
  return new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message })
}

/**
 * approvalError, but a stock shortfall names the product the way InsufficientStockError does, so the screens show
 * "Stok <name> tidak cukup" instead of an id.
 */
export async function approvalErrorWithNames(error: { message: string }): Promise<TRPCError> {
  const short = /^INSUFFICIENT_STOCK:([0-9a-f-]+):(-?\d+):(\d+)$/.exec(error.message)
  if (!short) return approvalError(error)
  const { data } = await supabaseAdmin.from('products').select('name').eq('id', short[1]).maybeSingle()
  return new TRPCError({
    code: 'BAD_REQUEST',
    message: `Insufficient stock for "${data?.name ?? short[1]}": ${short[2]} available, ${short[3]} requested`,
  })
}

export async function createApprovalRequest(input: {
  tenantId: string
  userId: string
  userEmail: string
  transactionId: string
  actionType: ApprovalActionType
  reason: string
  refundAmount?: number
  refundLines?: RefundLineInput[]
  exchange?: ExchangeInput
  /** When the caller names the outlet, the sale must be there. */
  outletId?: string
}) {
  const { data: transaction, error: txError } = await supabaseAdmin
    .from('transactions')
    .select('id, outlet_id')
    .eq('id', input.transactionId)
    .eq('tenant_id', input.tenantId)
    .maybeSingle()
  if (txError || !transaction || (input.outletId && transaction.outlet_id !== input.outletId)) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
  }

  await assertOutletAccessible(input.userId, input.tenantId, transaction.outlet_id)
  await requirePermission(
    input.userId,
    input.tenantId,
    input.actionType === 'void' ? 'pos.transaction.void.request' : 'pos.refund.request', // an exchange is a return
    transaction.outlet_id,
  )

  // A store that lets cashiers correct sales themselves (migration 070): run it now, approved by the cashier; the
  // owner sees it in the notices.
  if (!(await correctionsNeedApproval(input.tenantId))) {
    const { data: applied, error: applyError } = await supabaseAdmin.rpc('pos_apply_correction', {
      p_tenant_id: input.tenantId,
      p_transaction_id: input.transactionId,
      p_action: input.actionType,
      p_reason: input.reason,
      p_actor_id: input.userId,
      p_amount: (input.refundAmount ?? null) as number,
      p_lines: (input.exchange ?? (input.refundLines?.length ? input.refundLines : null)) as never,
    })
    if (applyError) throw await approvalErrorWithNames(applyError)
    const outcome = applied as unknown as ApprovalOutcome & { approvalId: string }
    await createAuditLog({
      userId: input.userId,
      userEmail: input.userEmail,
      action: 'UPDATE',
      entityType: 'transaction_approval',
      entityId: outcome.approvalId,
      changes: { after: { status: 'approved', direct: true } },
      metadata: {
        actionType: input.actionType,
        transactionId: input.transactionId,
        direct: true,
        refund: outcome.refund,
        exchange: outcome.exchange,
      },
    })
    return {
      success: true,
      applied: true as const,
      approval: { id: outcome.approvalId, amount: null, details: null },
      outcome,
    }
  }

  const { data, error } = await supabaseAdmin.rpc('pos_request_approval', {
    p_tenant_id: input.tenantId,
    p_transaction_id: input.transactionId,
    p_action: input.actionType,
    p_reason: input.reason,
    p_requested_by: input.userId,
    p_amount: (input.refundAmount ?? null) as number,
    // For an exchange the request travels in p_lines (see pos_request_approval in 069).
    p_lines: (input.exchange ?? (input.refundLines?.length ? input.refundLines : null)) as never,
  })
  if (error) throw approvalError(error)
  const approval = data as unknown as { id: string; amount: number | null; details: unknown }

  await createAuditLog({
    userId: input.userId,
    userEmail: input.userEmail,
    action: 'CREATE',
    entityType: 'transaction_approval',
    entityId: approval.id,
    changes: { approval },
    metadata: { actionType: input.actionType, transactionId: input.transactionId, amount: approval.amount },
  })

  return { success: true, applied: false as const, approval, outcome: null }
}

/** Whether the store's voids, refunds and exchanges wait for a manager's PIN (tenants.corrections_need_approval). */
export async function correctionsNeedApproval(tenantId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from('tenants')
    .select('corrections_need_approval')
    .eq('id', tenantId)
    .maybeSingle()
  return (data as { corrections_need_approval?: boolean } | null)?.corrections_need_approval ?? true
}

type ApprovalOutcome = {
  status: 'approved' | 'rejected'
  action: string
  refund?: { refundId: string; amount: number }
  exchange?: {
    exchangeId: string
    newSaleId: string
    newNumber: string
    returned: number
    newTotal: number
    difference: number
    change: number
    replayed: boolean
  }
}

/**
 * Approves (running the void or refund) or rejects a pending request, once. The caller has checked the PIN where
 * one is needed; outlet access and the approve permission are checked here.
 */
export async function decideApproval(input: {
  tenantId: string
  userId: string
  userEmail: string
  approvalId: string
  approve: boolean
  note?: string | null
}) {
  const { data: approval, error: fetchError } = await supabaseAdmin
    .from('transaction_approvals')
    .select('id, outlet_id, action_type, transaction_id')
    .eq('id', input.approvalId)
    .eq('tenant_id', input.tenantId)
    .maybeSingle()
  if (fetchError || !approval) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Approval request not found' })
  }

  await assertOutletAccessible(input.userId, input.tenantId, approval.outlet_id)
  const permission =
    approval.action_type === 'void'
      ? 'pos.transaction.void.approve'
      : approval.action_type === 'refund' || approval.action_type === 'exchange'
        ? 'pos.refund.approve'
        : null
  if (!permission) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `Unsupported approval action: ${approval.action_type}` })
  }
  await requirePermission(input.userId, input.tenantId, permission, approval.outlet_id)

  const { data, error } = await supabaseAdmin.rpc('pos_decide_approval', {
    p_tenant_id: input.tenantId,
    p_approval_id: input.approvalId,
    p_decided_by: input.userId,
    p_approve: input.approve,
    p_note: (input.note ?? null) as string,
  })
  if (error) throw await approvalErrorWithNames(error)
  const outcome = data as unknown as ApprovalOutcome

  await createAuditLog({
    userId: input.userId,
    userEmail: input.userEmail,
    action: 'UPDATE',
    entityType: 'transaction_approval',
    entityId: input.approvalId,
    changes: { before: { status: 'pending' }, after: { status: outcome.status } },
    metadata: {
      actionType: approval.action_type,
      transactionId: approval.transaction_id,
      note: input.note ?? undefined,
      refund: outcome.refund,
      exchange: outcome.exchange,
    },
  })

  return outcome
}
