/**
 * Transactions Router
 * Handles transaction creation, approval-backed void/refund, and reporting.
 */

import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure } from '../trpc'
import { createAuditLog } from '@/lib/audit'
import { DomainException } from '@/domain/errors/DomainException'
import { supabaseAdmin } from '@/infra/supabase/server'
import {
  getUserOutletIds,
  requirePermission,
  assertOutletAccessible,
  userHasPermission,
} from '@/server/lib/tenant'
import { container } from '@/infra/container'
import { toRangeEnd, toRangeStart } from '@/lib/business/timezone'
import { MONTHLY_TRANSACTION_LIMITS } from '@/lib/plans'
import { manualDiscountInput, priceOverrideInput } from '@/shared/schemas/manualDiscount'
import { loadManualDiscounts } from '@/server/lib/manualDiscountReport'

const PLAN_LIMITS: Record<string, number> = MONTHLY_TRANSACTION_LIMITS

const transactionItemInput = z.object({
  productId: z.string().uuid(),
  productName: z.string().optional(),
  productSku: z.string().optional(),
  quantity: z.number().positive(),
  unitPrice: z.number().nonnegative().optional(),
  priceOverride: priceOverrideInput.optional(),
})

type ApprovalActionType = 'void' | 'refund'

async function createApprovalRequest(input: {
  tenantId: string
  userId: string
  userEmail: string
  transactionId: string
  actionType: ApprovalActionType
  reason: string
  refundAmount?: number
}) {
  const { data: transaction, error: txError } = await supabaseAdmin
    .from('transactions')
    .select('id, status, outlet_id, tenant_id, total_amount')
    .eq('id', input.transactionId)
    .eq('tenant_id', input.tenantId)
    .single()

  if (txError || !transaction) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
  }

  await assertOutletAccessible(input.userId, input.tenantId, transaction.outlet_id)
  await requirePermission(
    input.userId,
    input.tenantId,
    input.actionType === 'void' ? 'pos.transaction.void.request' : 'pos.refund.request',
    transaction.outlet_id,
  )

  if (transaction.status !== 'completed') {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Can only request approval for completed transactions',
    })
  }

  const amount = input.actionType === 'refund'
    ? input.refundAmount ?? transaction.total_amount
    : null

  if (amount !== null && (amount <= 0 || amount > transaction.total_amount)) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Refund amount must be positive and cannot exceed transaction total',
    })
  }

  const { data: existingApproval, error: existingError } = await supabaseAdmin
    .from('transaction_approvals')
    .select('id')
    .eq('tenant_id', input.tenantId)
    .eq('transaction_id', input.transactionId)
    .eq('action_type', input.actionType)
    .eq('status', 'pending')
    .maybeSingle()

  if (existingError) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: existingError.message })
  }

  if (existingApproval) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'A pending approval request already exists for this transaction',
    })
  }

  const { data: approval, error: insertError } = await supabaseAdmin
    .from('transaction_approvals')
    .insert({
      tenant_id: input.tenantId,
      outlet_id: transaction.outlet_id,
      transaction_id: input.transactionId,
      action_type: input.actionType,
      requested_by: input.userId,
      status: 'pending',
      reason: input.reason,
      amount,
      requested_at: new Date().toISOString(),
    })
    .select()
    .single()

  if (insertError) {
    throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: insertError.message })
  }

  await createAuditLog({
    userId: input.userId,
    userEmail: input.userEmail,
    action: 'CREATE',
    entityType: 'transaction_approval',
    entityId: approval.id,
    changes: { approval },
    metadata: {
      actionType: input.actionType,
      transactionId: input.transactionId,
      amount,
    },
  })

  return { success: true, approval }
}

export const transactionsRouter = router({
  /**
   * What the signed-in user may ask for or approve on a sale, from the same role
   * permissions the void and refund requests check (not the older users.permissions flags).
   */
  myActions: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    const [canRequestVoid, canRequestRefund, canApproveVoid, canApproveRefund] = await Promise.all([
      userHasPermission(ctx.userId, tenantId, 'pos.transaction.void.request'),
      userHasPermission(ctx.userId, tenantId, 'pos.refund.request'),
      userHasPermission(ctx.userId, tenantId, 'pos.transaction.void.approve'),
      userHasPermission(ctx.userId, tenantId, 'pos.refund.approve'),
    ])
    return { canRequestVoid, canRequestRefund, canApproveVoid, canApproveRefund }
  }),

  /**
   * Discounts cashiers gave by hand (lines below the list price, amounts off a
   * sale) with who and why. For the owner, admins and anyone allowed outlet reports.
   */
  manualDiscounts: protectedProcedure
    .input(z.object({
      outletId: z.string().uuid().optional(),
      /** Last N days; 0 for all time. */
      days: z.number().int().min(0).max(3660).default(30),
    }))
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const outletIds = await getUserOutletIds(ctx.userId, tenantId)
      if (input.outletId && !outletIds.includes(input.outletId)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: outlet not accessible' })
      }
      if (ctx.session.role !== 'admin') {
        await requirePermission(ctx.userId, tenantId, 'report.outlet.view', input.outletId)
      }
      const since = input.days > 0 ? new Date(Date.now() - input.days * 24 * 60 * 60 * 1000) : null
      return loadManualDiscounts(tenantId, input.outletId ? [input.outletId] : outletIds, since)
    }),

  getPlanUsage: protectedProcedure
    .input(z.object({ outletId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      const plan = await container.getAccountPlanUseCase().execute(ctx.userId)
      const useCase = container.listTransactionsUseCase()
      return useCase.getPlanUsage(input.outletId, plan, PLAN_LIMITS)
    }),

  create: protectedProcedure
    .input(
      z.object({
        transactionId: z.string().min(1).optional(),
        outletId: z.string().uuid(),
        deviceId: z.string().uuid().optional(),
        shiftId: z.string().uuid().optional(),
        status: z.enum(['pending', 'completed']).optional(),
        items: z.array(transactionItemInput).min(1),
        paymentMethod: z.enum(['cash', 'card', 'transfer', 'ewallet']),
        amountPaid: z.number().nonnegative().optional(),
        /** The promo discount; only with promotionId (a sale already made offline with that promotion). */
        discountAmount: z.number().nonnegative().default(0),
        promotionId: z.string().uuid().optional(),
        manualDiscount: manualDiscountInput.optional(),
        notes: z.string().optional(),
        /**
         * A sale made while offline, sent now by the sync manager: it keeps its own
         * time and is not refused for a stock shortfall or the plan limit — the
         * customer already paid.
         */
        offline: z.object({ occurredAt: z.string().datetime() }).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      await requirePermission(ctx.userId, tenantId, 'pos.transaction.create', input.outletId)

      if (input.discountAmount > 0 && !input.promotionId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'A promo discount needs its promo code' })
      }

      if (input.shiftId) {
        const { data: shift, error: shiftError } = await supabaseAdmin
          .from('shifts')
          .select('id, tenant_id, outlet_id, status, device_id')
          .eq('id', input.shiftId)
          .eq('tenant_id', tenantId)
          .single()

        if (shiftError || !shift) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Shift not found' })
        }

        if (shift.outlet_id !== input.outletId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift does not belong to this outlet' })
        }

        if (shift.status !== 'open' && !input.offline) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift is not open' })
        }

        if (input.deviceId && shift.device_id && shift.device_id !== input.deviceId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift does not belong to this device' })
        }
      }

      const plan = await container.getAccountPlanUseCase().execute(ctx.userId)
      const limit = PLAN_LIMITS[plan] ?? 100

      let currentMonthCount = 0
      if (limit !== Infinity && !input.offline) {
        const listUseCase = container.listTransactionsUseCase()
        const planUsage = await listUseCase.getPlanUsage(input.outletId, plan, PLAN_LIMITS)
        currentMonthCount = planUsage.count

        if (currentMonthCount >= limit) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: `PLAN_LIMIT_REACHED:${plan}:${currentMonthCount}:${limit}`,
          })
        }
      }

      try {
        const result = await container.createTransactionUseCase().execute({
          tenantId,
          transactionId: input.transactionId,
          outletId: input.outletId,
          cashierId: ctx.userId,
          deviceId: input.deviceId,
          shiftId: input.shiftId,
          items: input.items,
          paymentMethod: input.paymentMethod,
          // Every sale gets its payment record. A sale sent here was paid at the counter unless it is pending.
          payment: {
            instant: (input.status ?? 'completed') === 'completed',
            methodCode: input.paymentMethod,
            paymentMethodId: null,
          },
          amountPaid: input.amountPaid,
          promotion: input.promotionId ? { promotionId: input.promotionId, discount: input.discountAmount } : null,
          manualDiscount: input.manualDiscount,
          notes: input.notes,
          planLimit: limit === Infinity || input.offline ? null : limit,
          currentMonthCount,
          occurredAt: input.offline ? new Date(input.offline.occurredAt) : undefined,
          allowShortStock: !!input.offline,
        })

        if (!result.replayed) {
          await createAuditLog({
            userId: ctx.userId,
            userEmail: ctx.session.email || 'unknown',
            action: 'CREATE',
            entityType: 'transaction',
            entityId: result.transaction.id,
            changes: { transaction: result.transaction },
            metadata: {
              transactionId: result.transactionId,
              totalAmount: result.transaction.totalAmount,
              status: result.transaction.status,
            },
          })
        }

        return result
      } catch (error) {
        const message = error instanceof Error
          ? error.message
          : 'An unexpected error occurred while creating transaction'

        if (message.startsWith('PLAN_LIMIT_REACHED:')) {
          throw new TRPCError({ code: 'FORBIDDEN', message })
        }

        if (
          message === 'Insufficient payment amount'
          || message === 'Transaction ID conflict'
          || message.startsWith('Cannot finalize transaction')
        ) {
          throw new TRPCError({ code: 'BAD_REQUEST', message })
        }

        if (message.startsWith('Product not found')) {
          throw new TRPCError({ code: 'NOT_FOUND', message })
        }

        // Rethrow domain rule violations untouched so the global mapDomainErrors
        // middleware turns them into the right status. Matching on message strings
        // here is why "Insufficient stock for …" used to surface as a 500.
        if (error instanceof DomainException) {
          throw error
        }

        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message })
      }
    }),

  void: protectedProcedure
    .input(
      z.object({
        transactionId: z.string().uuid(),
        reason: z.string().min(10, 'Reason must be at least 10 characters'),
      })
    )
    .mutation(async ({ input, ctx }) => {
      return createApprovalRequest({
        tenantId: ctx.session.tenantId!,
        userId: ctx.userId,
        userEmail: ctx.session.email || 'unknown',
        transactionId: input.transactionId,
        actionType: 'void',
        reason: input.reason,
      })
    }),

  refund: protectedProcedure
    .input(
      z.object({
        transactionId: z.string().uuid(),
        reason: z.string().min(10, 'Reason must be at least 10 characters'),
        refundAmount: z.number().positive().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      return createApprovalRequest({
        tenantId: ctx.session.tenantId!,
        userId: ctx.userId,
        userEmail: ctx.session.email || 'unknown',
        transactionId: input.transactionId,
        actionType: 'refund',
        reason: input.reason,
        refundAmount: input.refundAmount,
      })
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const tenantOutlets = await getUserOutletIds(ctx.userId, tenantId)
      const useCase = container.listTransactionsUseCase()

      try {
        return await useCase.getById(input.id, tenantOutlets)
      } catch {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
      }
    }),

  /** The sale's append-only history (transaction_events), oldest first. */
  history: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const tenantOutlets = await getUserOutletIds(ctx.userId, tenantId)
      try {
        return await container.listTransactionsUseCase().getHistory(input.id, tenantId, tenantOutlets)
      } catch (error) {
        if (error instanceof Error && error.message === 'Transaction not found') {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
        }
        throw error
      }
    }),

  list: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        status: z.enum(['pending', 'completed', 'voided', 'refunded']).optional(),
        dateFrom: z.string().optional(),
        dateTo: z.string().optional(),
        limit: z.number().default(50),
        offset: z.number().default(0),
      })
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const tenantOutlets = await getUserOutletIds(ctx.userId, tenantId)

      if (input.outletId && !tenantOutlets.includes(input.outletId)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: outlet not accessible' })
      }

      const useCase = container.listTransactionsUseCase()

      try {
        return await useCase.list(tenantOutlets, {
          outletId: input.outletId,
          status: input.status,
          dateFrom: input.dateFrom ? toRangeStart(input.dateFrom) : undefined,
          dateTo: input.dateTo ? toRangeEnd(input.dateTo) : undefined,
          limit: input.limit,
          offset: input.offset,
        })
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to fetch transactions',
        })
      }
    }),

  getSummary: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        dateFrom: z.string(),
        dateTo: z.string(),
      })
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const tenantOutlets = await getUserOutletIds(ctx.userId, tenantId)

      if (input.outletId && !tenantOutlets.includes(input.outletId)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: outlet not accessible' })
      }

      const useCase = container.listTransactionsUseCase()

      try {
        return await useCase.getSummary(tenantOutlets, input.outletId, toRangeStart(input.dateFrom), toRangeEnd(input.dateTo))
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to fetch transaction summary',
        })
      }
    }),
})
