/**
 * Transactions Router
 * Handles transaction creation, approval-backed void/refund, and reporting.
 */

import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import {
  approvalError,
  approvalErrorWithNames,
  correctionsNeedApproval,
  createApprovalRequest,
} from '@/server/lib/approvals'
import { router, protectedProcedure } from '../trpc'
import { createAuditLog } from '@/lib/audit'
import { DomainException } from '@/domain/errors/DomainException'
import { supabaseAdmin } from '@/infra/supabase/server'
import {
  getUserOutletIds,
  requirePermission,
  assertOutletAccessible,
  mayActOnSales,
  discountCheckFor,
  assertCanViewReports,
  canViewReports,
} from '@/server/lib/tenant'
import { withoutCostFields } from '@/server/lib/costFields'
import { methodDetailBySale, serviceNoteOfSale } from '@/server/lib/saleMethodDetail'
import { REFINABLE_KINDS } from '@/domain/sales/saleMethod'
import { offlinePlanCeiling } from '@/domain/sales/offlineSale'
import { container } from '@/infra/container'
import { endOfBusinessDay, startOfBusinessDay, toRangeEnd, toRangeStart } from '@/lib/business/timezone'
import { MONTHLY_TRANSACTION_LIMITS } from '@/lib/plans'
import { manualDiscountInput, priceOverrideInput } from '@/shared/schemas/manualDiscount'
import { MONEY_MAX, rupiahAmount } from '@/shared/schemas/money'
import { loadManualDiscounts } from '@/server/lib/manualDiscountReport'
import { assertSaleCustomer } from '@/server/lib/saleCustomer'

const PLAN_LIMITS: Record<string, number> = MONTHLY_TRANSACTION_LIMITS

const transactionItemInput = z.object({
  productId: z.string().uuid(),
  productName: z.string().optional(),
  productSku: z.string().optional(),
  quantity: z.number().int().positive(),
  unitPrice: rupiahAmount().optional(),
  priceOverride: priceOverrideInput.optional(),
})

const exchangeInput = z.object({
  transactionId: z.string().uuid(),
  /** The new sale's number, made once on the device so a retry returns the same exchange. */
  number: z.string().min(6).max(50),
  returnLines: z
    .array(
      z.object({
        itemId: z.string().uuid(),
        quantity: z.number().int().positive(),
        restock: z.boolean(),
      }),
    )
    .min(1)
    .max(200),
  newItems: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().positive().max(10000),
      }),
    )
    .min(1)
    .max(200),
  paymentMethod: z.enum(['cash', 'card', 'transfer', 'ewallet']).optional(),
  tendered: rupiahAmount().optional(),
  reason: z.string().trim().min(10, 'Reason must be at least 10 characters').max(500),
})

interface ExchangePlan {
  lines: { itemId: string; productId: string | null; quantity: number; amount: number; restock: boolean }[]
  returned: number
  newItems: {
    productId: string
    productName: string
    productSku: string | null
    quantity: number
    unitPrice: number
    lineTotal: number
  }[]
  newTotal: number
  difference: number
}

interface ExchangeResult {
  exchangeId: string
  replayed: boolean
  newSaleId: string
  newNumber: string
  returned: number
  newTotal: number
  difference: number
  change: number
}

/** The sale to exchange from, in an outlet the user can reach, by someone allowed to take returns. */
async function saleForExchange(userId: string, tenantId: string, transactionId: string) {
  const { data: sale, error } = await supabaseAdmin
    .from('transactions')
    .select('id, outlet_id')
    .eq('id', transactionId)
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (error || !sale) throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
  await assertOutletAccessible(userId, tenantId, sale.outlet_id)
  await requirePermission(userId, tenantId, 'pos.refund.request', sale.outlet_id)
  return sale
}

/** An exchange plan as the caller may see it: the new items' cost price only for those who see reports. */
async function planForCaller(
  userId: string,
  session: { role?: string | null; tenantId?: string | null },
  plan: ExchangePlan,
): Promise<ExchangePlan> {
  return (await canViewReports(userId, session)) ? plan : withoutCostFields(plan)
}

export const transactionsRouter = router({
  /**
   * What the signed-in user may ask for or approve on a sale, from the same role
   * permissions the void and refund requests check (not the older users.permissions flags).
   */
  myActions: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    // An impersonating superadmin passes requirePermission, so the page offers them the same actions.
    const may = (key: string) => mayActOnSales(ctx.userId, tenantId, key)
    const [canRequestVoid, canRequestRefund, canApproveVoid, canApproveRefund, approvalRequired] = await Promise.all([
      may('pos.transaction.void.request'),
      may('pos.refund.request'),
      may('pos.transaction.void.approve'),
      may('pos.refund.approve'),
      correctionsNeedApproval(tenantId),
    ])
    /** approvalRequired: false when cashiers run voids, refunds and exchanges themselves (the owner gets notices). */
    return { canRequestVoid, canRequestRefund, canApproveVoid, canApproveRefund, approvalRequired }
  }),

  /**
   * Discounts cashiers gave by hand (lines below the list price, amounts off a
   * sale) with who and why. For the owner, admins and anyone allowed outlet reports.
   */
  manualDiscounts: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        /** Last N days; 0 for all time. */
        days: z.number().int().min(0).max(3660).default(30),
        /** A chosen span of WIB business days (YYYY-MM-DD), used instead of `days` when both are given. */
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const outletIds = await getUserOutletIds(ctx.userId, tenantId)
      if (input.outletId && !outletIds.includes(input.outletId)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: outlet not accessible' })
      }
      if (ctx.session.role !== 'admin') {
        await requirePermission(ctx.userId, tenantId, 'report.outlet.view', input.outletId)
      }
      if (input.from && input.to) {
        const [first, last] = input.from <= input.to ? [input.from, input.to] : [input.to, input.from]
        return loadManualDiscounts(
          tenantId,
          input.outletId ? [input.outletId] : outletIds,
          new Date(startOfBusinessDay(first)),
          new Date(endOfBusinessDay(last)),
        )
      }
      const since = input.days > 0 ? new Date(Date.now() - input.days * 24 * 60 * 60 * 1000) : null
      return loadManualDiscounts(tenantId, input.outletId ? [input.outletId] : outletIds, since)
    }),

  getPlanUsage: protectedProcedure.input(z.object({ outletId: z.string().uuid() })).query(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
    const plan = await container.getAccountPlanUseCase().execute(ctx.userId)
    const useCase = container.listTransactionsUseCase()
    return useCase.getPlanUsage(input.outletId, plan, PLAN_LIMITS)
  }),

  create: protectedProcedure
    .input(
      z.object({
        /** The sale number made on the device (transactions.transaction_id is varchar(50)). */
        transactionId: z.string().min(1).max(50).optional(),
        outletId: z.string().uuid(),
        deviceId: z.string().uuid().optional(),
        shiftId: z.string().uuid().optional(),
        items: z.array(transactionItemInput).min(1),
        paymentMethod: z.enum(['cash', 'card', 'transfer', 'ewallet']),
        amountPaid: rupiahAmount().optional(),
        /**
         * The promo discount; only with promotionId, and only for a sale already made offline with that
         * promotion. The server checks it against the promotion as it stood at the time of the sale.
         */
        discountAmount: z.number().nonnegative().max(MONEY_MAX).default(0),
        promotionId: z.string().uuid().optional(),
        manualDiscount: manualDiscountInput.optional(),
        notes: z.string().optional(),
        /**
         * A sale made while offline, sent now by the sync manager: it keeps its own
         * time and a stock shortfall does not refuse it when the cashier could have
         * seen that stock offline (src/domain/sales/offlineStock.ts) — the customer
         * already paid. Its time must be recent and inside its shift, and it may go
         * only a little past the plan limit (src/domain/sales/offlineSale.ts).
         */
        offline: z.object({ occurredAt: z.string().datetime() }).optional(),
        /** A member chosen at the quick cashier, sent with a sale made offline. */
        customerId: z.string().uuid().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      if (input.customerId) await assertSaleCustomer(tenantId, input.customerId)
      await requirePermission(ctx.userId, tenantId, 'pos.transaction.create', input.outletId)

      if (input.discountAmount > 0 && !input.promotionId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'A promo discount needs its promo code' })
      }

      // Online, a promotion is applied by its code through payments.startCheckout, priced on the server. Only a
      // sale already made offline may name a promotion and the discount it gave.
      if (input.promotionId && !input.offline) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Apply a promotion by its code at checkout',
        })
      }

      // A device named on the sale must be one the store registered for this outlet and still uses.
      if (input.deviceId) {
        const { data: device } = await supabaseAdmin
          .from('pos_devices')
          .select('id, outlet_id, status')
          .eq('id', input.deviceId)
          .eq('tenant_id', tenantId)
          .maybeSingle()

        if (!device || device.outlet_id !== input.outletId || device.status !== 'active') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'This device is not registered for this outlet' })
        }
      }

      const occurredAt = input.offline ? new Date(input.offline.occurredAt) : undefined
      let shiftWindow: { openedAt: Date | null; closedAt: Date | null } | null = null

      // An offline sale queued without its shift (older app, or a page reloaded offline): it belongs to the shift
      // this cashier had open at this outlet when the sale was made, so the drawer count includes it.
      let shiftId = input.shiftId
      if (!shiftId && input.offline) {
        const at = new Date(input.offline.occurredAt).toISOString()
        const { data: openThen } = await supabaseAdmin
          .from('shifts')
          .select('id')
          .eq('tenant_id', tenantId)
          .eq('outlet_id', input.outletId)
          .eq('cashier_user_id', ctx.userId)
          .lte('opened_at', at)
          .or(`closed_at.is.null,closed_at.gte.${at}`)
          .order('opened_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        shiftId = openThen?.id
      }

      // A sale made now goes into the caller's open shift, as payments.startCheckout requires, so the drawer count
      // includes it. Only a sale already paid offline may be recorded without one (none was found above).
      if (!shiftId && !input.offline) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift is not open' })
      }

      if (shiftId) {
        const { data: shift, error: shiftError } = await supabaseAdmin
          .from('shifts')
          .select('id, tenant_id, outlet_id, cashier_user_id, status, device_id, opened_at, closed_at')
          .eq('id', shiftId)
          .eq('tenant_id', tenantId)
          .single()

        if (shiftError || !shift) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Shift not found' })
        }

        if (shift.outlet_id !== input.outletId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift does not belong to this outlet' })
        }

        // Another cashier's drawer never takes this caller's sale. An offline sale queued by someone else on a shared
        // device is refused and kept on the device until that cashier signs in and sends it again.
        if (shift.cashier_user_id !== ctx.userId) {
          throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the active shift cashier can checkout this sale' })
        }

        if (shift.status !== 'open' && !input.offline) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift is not open' })
        }

        if (input.deviceId && shift.device_id && shift.device_id !== input.deviceId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift does not belong to this device' })
        }

        shiftWindow = {
          openedAt: shift.opened_at ? new Date(shift.opened_at) : null,
          closedAt: shift.closed_at ? new Date(shift.closed_at) : null,
        }
      }

      const plan = await container.getAccountPlanUseCase().execute(ctx.userId)
      const limit = PLAN_LIMITS[plan] ?? 100
      // Offline sales were already paid, so they get some headroom past the plan limit, but they still count:
      // otherwise sending every sale as "offline" would get around the limit.
      const effectiveLimit = limit === Infinity ? null : input.offline ? offlinePlanCeiling(limit) : limit

      let currentMonthCount = 0
      if (effectiveLimit !== null) {
        const listUseCase = container.listTransactionsUseCase()
        const planUsage = await listUseCase.getPlanUsage(input.outletId, plan, PLAN_LIMITS)
        currentMonthCount = planUsage.count

        // An offline sale is checked in the use case, after a resend of a sale already recorded is answered.
        if (!input.offline && currentMonthCount >= effectiveLimit) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: `PLAN_LIMIT_REACHED:${plan}:${currentMonthCount}:${effectiveLimit}`,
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
          shiftId,
          items: input.items,
          paymentMethod: input.paymentMethod,
          // Every sale gets its payment record. A sale sent here was paid at the counter: it is always completed
          // (a waiting payment goes through payments.startCheckout, which gives it an expiry).
          payment: {
            instant: true,
            methodCode: input.paymentMethod,
            paymentMethodId: null,
          },
          amountPaid: input.amountPaid,
          promotion: input.promotionId ? { promotionId: input.promotionId, discount: input.discountAmount } : null,
          manualDiscount: input.manualDiscount,
          customerId: input.customerId,
          canGiveDiscount: await discountCheckFor(ctx.userId, tenantId, ctx.session.role, input.outletId),
          notes: input.notes,
          planLimit: effectiveLimit,
          currentMonthCount,
          occurredAt,
          offlineShift: shiftWindow,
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
        const message =
          error instanceof Error ? error.message : 'An unexpected error occurred while creating transaction'

        if (message.startsWith('PLAN_LIMIT_REACHED:')) {
          throw new TRPCError({ code: 'FORBIDDEN', message })
        }

        if (
          message === 'Insufficient payment amount' ||
          message === 'Transaction ID conflict' ||
          message.startsWith('Cannot finalize transaction')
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
      }),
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
        refundAmount: rupiahAmount().min(1).optional(),
        /** Chosen items; without them the request is for refundAmount, or for what is left of the sale. */
        lines: z
          .array(
            z.object({
              itemId: z.string().uuid(),
              quantity: z.number().int().positive(),
              restock: z.boolean(),
            }),
          )
          .max(200)
          .optional(),
      }),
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
        refundLines: input.lines,
      })
    }),

  /**
   * Prices an exchange before it is made (pos_exchange_plan): what the returned lines are worth, the new items at
   * their current prices, and the difference (positive: the customer pays; negative: money goes back, which needs
   * a manager's approval).
   */
  exchangePreview: protectedProcedure
    .input(exchangeInput.omit({ number: true, reason: true, paymentMethod: true, tendered: true }))
    .query(async ({ input, ctx }) => {
      await saleForExchange(ctx.userId, ctx.session.tenantId!, input.transactionId)
      const { data, error } = await supabaseAdmin.rpc('pos_exchange_plan', {
        p_transaction_id: input.transactionId,
        p_return_lines: input.returnLines as never,
        p_new_items: input.newItems as never,
      })
      if (error) throw approvalError(error)
      return planForCaller(ctx.userId, ctx.session, data as unknown as ExchangePlan)
    }),

  /**
   * Exchanges items of a paid sale for others, as Square and Shopify POS do (migration 069): the returned lines are
   * refunded, the new items become a new sale paid by them, and only the difference changes hands. When money would
   * go back to the customer, this asks a manager instead (status 'pending'); the approval runs the exchange.
   */
  exchange: protectedProcedure.input(exchangeInput).mutation(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    await saleForExchange(ctx.userId, tenantId, input.transactionId)
    const exchangeSale = (plan: unknown) =>
      supabaseAdmin.rpc('pos_exchange_sale', {
        p_tenant_id: tenantId,
        p_transaction_id: input.transactionId,
        p_number: input.number,
        p_plan: plan as never,
        p_payment_method: (input.paymentMethod ?? null) as string,
        p_tendered: (input.tendered ?? null) as number,
        p_reason: input.reason,
        p_requested_by: ctx.userId,
        p_decided_by: null as unknown as string,
        p_approval_id: null as unknown as string,
      })

    // A retry after a lost response: the exchange already happened (the sale may have nothing left to price now),
    // so pos_exchange_sale returns the stored one.
    const { data: existing } = await supabaseAdmin
      .from('transactions')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('transaction_id', input.number)
      .maybeSingle()
    if (existing) {
      const { data, error } = await exchangeSale({})
      if (error) throw approvalError(error)
      const done = data as unknown as ExchangeResult
      return {
        status: 'done' as const,
        result: done,
        plan: {
          lines: [],
          returned: done.returned,
          newItems: [],
          newTotal: done.newTotal,
          difference: done.difference,
        },
      }
    }

    const { data: plan, error: planError } = await supabaseAdmin.rpc('pos_exchange_plan', {
      p_transaction_id: input.transactionId,
      p_return_lines: input.returnLines as never,
      p_new_items: input.newItems as never,
    })
    if (planError) throw approvalError(planError)
    const priced = plan as unknown as ExchangePlan

    if (priced.difference < 0) {
      const { approval, applied, outcome } = await createApprovalRequest({
        tenantId,
        userId: ctx.userId,
        userEmail: ctx.session.email || 'unknown',
        transactionId: input.transactionId,
        actionType: 'exchange',
        reason: input.reason,
        exchange: { returnLines: input.returnLines, newItems: input.newItems, number: input.number },
      })
      const shown = await planForCaller(ctx.userId, ctx.session, priced)
      if (applied && outcome?.exchange) return { status: 'done' as const, result: outcome.exchange, plan: shown }
      return { status: 'pending' as const, approvalId: approval.id, plan: shown }
    }

    const { data, error } = await exchangeSale(plan)
    if (error) throw await approvalErrorWithNames(error)
    const done = data as unknown as ExchangeResult
    if (!done.replayed) {
      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session.email || 'unknown',
        action: 'CREATE',
        entityType: 'transaction',
        entityId: done.newSaleId,
        changes: { exchange: done },
        metadata: { exchangeOf: input.transactionId, difference: done.difference },
      })
    }
    return { status: 'done' as const, result: done, plan: await planForCaller(ctx.userId, ctx.session, priced) }
  }),

  getById: protectedProcedure.input(z.object({ id: z.string().uuid() })).query(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    const tenantOutlets = await getUserOutletIds(ctx.userId, tenantId)
    const useCase = container.listTransactionsUseCase()

    let sale: Awaited<ReturnType<typeof useCase.getById>>
    try {
      sale = await useCase.getById(input.id, tenantOutlets)
    } catch {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
    }
    const detail = REFINABLE_KINDS.has(sale.paymentMethod)
      ? (await methodDetailBySale(tenantId, [sale.id])).get(sale.id)
      : undefined
    // A service note's sale reprints with its plate, mechanic and member, as the receipt at payment did.
    const workshop = await serviceNoteOfSale(tenantId, sale.id)
    return { ...sale, paymentMethod: detail ?? sale.paymentMethod, workshop }
  }),

  /**
   * What can still be refunded on a sale: per item, how many and what one unit is worth (its share of what the
   * customer paid, sale discounts spread over the lines). pos_refund_plan applies the same rule when it runs.
   */
  refundable: protectedProcedure.input(z.object({ id: z.string().uuid() })).query(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    const tenantOutlets = await getUserOutletIds(ctx.userId, tenantId)
    let sale
    try {
      sale = await container.listTransactionsUseCase().getById(input.id, tenantOutlets)
    } catch {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
    }
    const itemIds = sale.items.map((i) => i.id)
    const [{ data: refunded, error }, { data: products }] = await Promise.all([
      supabaseAdmin
        .from('transaction_refund_items')
        .select('transaction_item_id, quantity')
        .in('transaction_item_id', itemIds),
      supabaseAdmin
        .from('products')
        .select('id, stock_behavior')
        .eq('tenant_id', tenantId)
        .in(
          'id',
          sale.items.map((i) => i.productId).filter((id): id is string => !!id),
        ),
    ])
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    const back = new Map<string, number>()
    for (const r of refunded ?? []) back.set(r.transaction_item_id, (back.get(r.transaction_item_id) ?? 0) + r.quantity)
    const tracked = new Set(
      (products ?? []).filter((p) => (p.stock_behavior ?? 'TRACKED') === 'TRACKED').map((p) => p.id),
    )
    const ratio = sale.subtotal > 0 ? sale.totalAmount / sale.subtotal : 0
    return {
      id: sale.id,
      number: sale.transactionId,
      status: sale.status,
      total: sale.totalAmount,
      refunded: sale.refundAmount ?? 0,
      left: sale.totalAmount - (sale.refundAmount ?? 0),
      items: sale.items.map((i) => ({
        id: i.id,
        name: i.productName,
        sold: i.quantity,
        left: i.quantity - (back.get(i.id) ?? 0),
        unitAmount: Math.round(i.unitPrice * ratio * 100) / 100,
        tracked: !!i.productId && tracked.has(i.productId),
      })),
    }
  }),

  /** The sale's append-only history (transaction_events), oldest first. */
  history: protectedProcedure.input(z.object({ id: z.string().uuid() })).query(async ({ input, ctx }) => {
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
        /** Part of the sale number, as printed on the receipt (an offline sale keeps the number made on the device). */
        search: z.string().max(60).optional(),
        // The database hands out at most 1000 rows per request; exports read 500 at a time.
        limit: z.number().int().min(1).max(500).default(50),
        offset: z.number().int().min(0).default(0),
      }),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const tenantOutlets = await getUserOutletIds(ctx.userId, tenantId)

      if (input.outletId && !tenantOutlets.includes(input.outletId)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: outlet not accessible' })
      }

      const useCase = container.listTransactionsUseCase()
      // Sale numbers are letters, digits and '-'; anything else (spaces, LIKE wildcards) is dropped.
      const search = (input.search ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 50) || undefined

      try {
        const page = await useCase.list(tenantOutlets, {
          outletId: input.outletId,
          status: input.status,
          dateFrom: input.dateFrom ? toRangeStart(input.dateFrom) : undefined,
          dateTo: input.dateTo ? toRangeEnd(input.dateTo) : undefined,
          search,
          limit: input.limit,
          offset: input.offset,
        })
        // A void, refund or exchange still waiting for a manager, one lookup for the whole page: the row says so and
        // offers nothing the server would refuse while it waits (pos_request_approval allows one per sale).
        const ids = page.transactions.map((tx) => tx.id)
        const waiting = new Map<string, string>()
        if (ids.length) {
          const { data: pending, error: pendingError } = await supabaseAdmin
            .from('transaction_approvals')
            .select('transaction_id, action_type')
            .eq('tenant_id', tenantId)
            .eq('status', 'pending')
            .in('transaction_id', ids)
          if (pendingError) throw new Error(`Failed to read pending approvals: ${pendingError.message}`)
          for (const p of pending ?? []) if (p.transaction_id) waiting.set(p.transaction_id, p.action_type)
        }
        // A card sale says which card (debit / credit) its payment was, an e-wallet sale whether it was QRIS.
        const details = await methodDetailBySale(
          tenantId,
          page.transactions.filter((tx) => REFINABLE_KINDS.has(tx.paymentMethod)).map((tx) => tx.id),
        )
        return {
          ...page,
          transactions: page.transactions.map((tx) => ({
            ...tx,
            paymentMethod: details.get(tx.id) ?? tx.paymentMethod,
            pendingApproval: waiting.get(tx.id) ?? null,
          })),
        }
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to fetch transactions',
          cause: error,
        })
      }
    }),

  getSummary: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        dateFrom: z.string(),
        dateTo: z.string(),
      }),
    )
    .query(async ({ input, ctx }) => {
      await assertCanViewReports(ctx.userId, ctx.session)
      const tenantId = ctx.session.tenantId!
      const tenantOutlets = await getUserOutletIds(ctx.userId, tenantId)

      if (input.outletId && !tenantOutlets.includes(input.outletId)) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: outlet not accessible' })
      }

      const useCase = container.listTransactionsUseCase()

      try {
        return await useCase.getSummary(
          tenantOutlets,
          input.outletId,
          toRangeStart(input.dateFrom),
          toRangeEnd(input.dateTo),
        )
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to fetch transaction summary',
          cause: error,
        })
      }
    }),
})
