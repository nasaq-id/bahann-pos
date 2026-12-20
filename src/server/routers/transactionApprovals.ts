/**
 * Transaction Approvals Router
 * Void and refund requests and their decisions (src/server/lib/approvals.ts, which runs each in one database
 * transaction): a cashier asks, an approver with the permission and their PIN approves or rejects it once.
 */

import { z } from 'zod'
import { assertPin } from '@/server/lib/pin'
import { TRPCError } from '@trpc/server'
import { createApprovalRequest, decideApproval } from '@/server/lib/approvals'
import { router, protectedProcedure } from '../trpc'
import { canViewReports, getUserOutletIds, mayActOnSales } from '@/server/lib/tenant'
import { withoutCostFields } from '@/server/lib/costFields'
import { rupiahAmount } from '@/shared/schemas/money'
import { supabaseAdmin } from '@/infra/supabase/server'

const approvalActionSchema = z.enum(['void', 'refund'])

export const transactionApprovalsRouter = router({
  /**
   * Requests at the user's outlets. Someone who may approve voids or refunds sees them all; anyone else (a cashier)
   * sees only the requests they made, with their status, not other cashiers' requests and reasons.
   */
  list: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        status: z.enum(['pending', 'approved', 'rejected']).optional(),
        actionType: z
          .enum(['void', 'refund', 'discount_override', 'cash_drawer_open', 'payment_correction', 'shift_close'])
          .optional(),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const outletIds = await getUserOutletIds(ctx.userId, tenantId)

      if (outletIds.length === 0) {
        return { approvals: [] }
      }

      if (input.outletId && !outletIds.includes(input.outletId)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: outlet not accessible' })
      }

      let query = supabaseAdmin
        .from('transaction_approvals')
        .select(
          `
          *,
          requester:users!requested_by(id, name, email),
          approver:users!approved_by(id, name, email),
          outlet:outlets!outlet_id(id, name),
          transaction:transactions!transaction_id(id, transaction_id, total_amount, status)
        `,
        )
        .eq('tenant_id', tenantId)
        .in('outlet_id', input.outletId ? [input.outletId] : outletIds)
        .order('requested_at', { ascending: false })
        .range(input.offset, input.offset + input.limit - 1)

      if (input.status) {
        query = query.eq('status', input.status)
      }
      if (input.actionType) {
        query = query.eq('action_type', input.actionType)
      }
      const [approveVoid, approveRefund] = await Promise.all([
        mayActOnSales(ctx.userId, tenantId, 'pos.transaction.void.approve'),
        mayActOnSales(ctx.userId, tenantId, 'pos.refund.approve'),
      ])
      if (!approveVoid && !approveRefund) {
        query = query.eq('requested_by', ctx.userId)
      }

      const { data, error } = await query

      if (error) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      }

      // An exchange request's details hold the new items' cost price; only those who see reports get it.
      const approvals = data || []
      return { approvals: (await canViewReports(ctx.userId, ctx.session)) ? approvals : withoutCostFields(approvals) }
    }),

  /**
   * Create a new approval request (kasir requests void/refund)
   */
  create: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid(),
        transactionId: z.string().uuid(),
        shiftId: z.string().uuid().optional(),
        actionType: approvalActionSchema,
        reason: z.string().min(10, 'Reason must be at least 10 characters'),
        amount: rupiahAmount().min(1).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      return createApprovalRequest({
        tenantId: ctx.session.tenantId!,
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        transactionId: input.transactionId,
        outletId: input.outletId,
        actionType: input.actionType,
        reason: input.reason,
        refundAmount: input.amount,
      })
    }),

  /**
   * Approve a pending request (admin/manager)
   * If approved → transaction status changes to voided/refunded
   */
  approve: protectedProcedure
    .input(
      z.object({
        approvalId: z.string().uuid(),
        pin: z.string().min(4).max(6).regex(/^\d+$/, 'PIN harus angka'),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      // Verify the approver's own PIN first
      const { data: approver, error: approverError } = await supabaseAdmin
        .from('users')
        .select('id, pin_code_hash, name')
        .eq('id', ctx.userId)
        .eq('tenant_id', tenantId)
        .single()

      if (approverError || !approver) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'User tidak ditemukan' })
      }

      if (!approver.pin_code_hash) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Anda belum mengatur PIN. Atur PIN di Pengaturan → Profil terlebih dahulu.',
        })
      }

      await assertPin(ctx.userId, input.pin, approver.pin_code_hash)

      // The decision and the void or refund it runs are one database transaction; the request row is locked,
      // so it is decided once.
      const outcome = await decideApproval({
        tenantId,
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        approvalId: input.approvalId,
        approve: true,
      })
      return { success: true, outcome }
    }),

  /**
   * Reject a pending request (admin/manager)
   * If rejected → request marked rejected, transaction unchanged
   */
  reject: protectedProcedure
    .input(
      z.object({
        approvalId: z.string().uuid(),
        rejectionReason: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      const outcome = await decideApproval({
        tenantId,
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        approvalId: input.approvalId,
        approve: false,
        note: input.rejectionReason ?? null,
      })
      return { success: true, outcome }
    }),
})
