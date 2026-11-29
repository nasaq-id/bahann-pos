// Void and refund requests and their decisions. The writes happen in pos_request_approval and pos_decide_approval
// (supabase/migrations/064_atomic_approvals_refunds.sql), each in one database transaction; this module checks who
// may do it, calls them, maps their errors and writes the audit log.
import { TRPCError } from '@trpc/server'
import { supabaseAdmin } from '@/infra/supabase/server'
import { createAuditLog } from '@/lib/audit'
import { assertOutletAccessible, requirePermission } from '@/server/lib/tenant'

export type ApprovalActionType = 'void' | 'refund'

/** One line of a refund: which sold item, how many, and whether it goes back to stock. */
export interface RefundLineInput {
  itemId: string
  quantity: number
  restock: boolean
}

/** Errors the approval functions raise, as tRPC errors; the screens translate the codes (friendlyError). */
function approvalError(error: { message: string }): TRPCError {
  const message = error.message
  if (message === 'Transaction not found' || message === 'Approval request not found') {
    return new TRPCError({ code: 'NOT_FOUND', message })
  }
  if (message.startsWith('A pending approval request already exists')) {
    return new TRPCError({ code: 'CONFLICT', message: 'A pending approval request already exists for this transaction' })
  }
  if (
    message === 'Approval request is not pending' || message === 'VOID_WINDOW_CLOSED' || message === 'VOID_AFTER_REFUND'
    || message.startsWith('REFUND_') || message.startsWith('Can only ') || message.startsWith('Reason must be')
  ) {
    return new TRPCError({ code: 'BAD_REQUEST', message })
  }
  return new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message })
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
    input.actionType === 'void' ? 'pos.transaction.void.request' : 'pos.refund.request',
    transaction.outlet_id,
  )

  const { data, error } = await supabaseAdmin.rpc('pos_request_approval', {
    p_tenant_id: input.tenantId,
    p_transaction_id: input.transactionId,
    p_action: input.actionType,
    p_reason: input.reason,
    p_requested_by: input.userId,
    p_amount: (input.refundAmount ?? null) as number,
    p_lines: (input.refundLines?.length ? input.refundLines : null) as never,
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

  return { success: true, approval }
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
  const permission = approval.action_type === 'void' ? 'pos.transaction.void.approve'
    : approval.action_type === 'refund' ? 'pos.refund.approve' : null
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
  if (error) throw approvalError(error)
  const outcome = data as unknown as { status: 'approved' | 'rejected'; action: string; refund?: { refundId: string; amount: number } }

  await createAuditLog({
    userId: input.userId,
    userEmail: input.userEmail,
    action: 'UPDATE',
    entityType: 'transaction_approval',
    entityId: input.approvalId,
    changes: { before: { status: 'pending' }, after: { status: outcome.status } },
    metadata: { actionType: approval.action_type, transactionId: approval.transaction_id, note: input.note ?? undefined, refund: outcome.refund },
  })

  return outcome
}
