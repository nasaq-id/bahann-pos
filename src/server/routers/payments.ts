import { z } from 'zod/v4'
import { TRPCError } from '@trpc/server'
import { router, adminProcedure, protectedProcedure } from '../trpc'
import { container } from '@/infra/container'
import { AppError } from '@/shared/exceptions/AppError'
import { supabaseAdmin } from '@/infra/supabase/server'
import { assertOutletAccessible, discountCheckFor, requirePermission } from '@/server/lib/tenant'
import { offlinePlanCeiling } from '@/domain/sales/offlineSale'
import { createAuditLog } from '@/lib/audit'
import { MONTHLY_TRANSACTION_LIMITS } from '@/lib/plans'
import { pickUniqueCode, qrisWithAmount } from '@/lib/payment/qrisPayload'
import { manualDiscountInput, priceOverrideInput } from '@/shared/schemas/manualDiscount'
import { readNoteCheckout, workshopCheckoutError, type NoteCheckout } from '@/server/lib/workshopSale'
import { assertSaleCustomer } from '@/server/lib/saleCustomer'

type CheckoutMethod = 'cash' | 'qris' | 'bank_transfer' | 'ewallet' | 'debit' | 'credit'

const checkoutMethodSchema = z.enum(['cash', 'qris', 'bank_transfer', 'ewallet', 'debit', 'credit'])

const checkoutItemSchema = z.object({
  productId: z.string().uuid(),
  productName: z.string().optional(),
  productSku: z.string().optional(),
  quantity: z.number().positive(),
  unitPrice: z.number().nonnegative().optional(),
  /** Sold below the catalogue price by the cashier, with the reason. */
  priceOverride: priceOverrideInput.optional(),
})

function methodToCode(method: CheckoutMethod) {
  const mapping: Record<CheckoutMethod, string> = {
    cash: 'cash',
    qris: 'qris_static',
    bank_transfer: 'bank_transfer',
    ewallet: 'ewallet_manual',
    debit: 'debit_card',
    credit: 'credit_card',
  }
  return mapping[method]
}

function methodToTransactionPaymentMethod(method: CheckoutMethod) {
  if (method === 'cash') return 'cash'
  if (method === 'debit' || method === 'credit') return 'card'
  if (method === 'bank_transfer') return 'transfer'
  return 'ewallet'
}

/** Methods that pay into the store's own account and need its settings first. */
const TENANT_CONFIGURED_METHODS = new Set<CheckoutMethod>(['qris', 'bank_transfer', 'ewallet'])
const TENANT_CONFIGURED_CODES = new Set(['qris_static', 'bank_transfer', 'ewallet_manual'])

function isInstantMethod(method: CheckoutMethod) {
  return method === 'cash' || method === 'debit' || method === 'credit'
}

function safeAccountDetails(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function displayDetailsForMethod(method: CheckoutMethod, accountDetails: Record<string, unknown>) {
  if (method === 'bank_transfer') {
    return {
      bankName: accountDetails.bankName ?? null,
      accountNumber: accountDetails.accountNumber ?? null,
      accountHolder: accountDetails.accountHolder ?? null,
    }
  }

  if (method === 'ewallet') {
    return {
      phone: accountDetails.phone ?? null,
      provider: accountDetails.provider ?? null,
    }
  }

  return null
}

export const startCheckoutInput = z.object({
  transactionId: z.string().min(1).optional(),
  outletId: z.string().uuid(),
  deviceId: z.string().uuid().optional(),
  shiftId: z.string().uuid(),
  method: checkoutMethodSchema,
  amountPaid: z.number().nonnegative().optional(),
  items: z.array(checkoutItemSchema).min(1),
  discountAmount: z.number().nonnegative().default(0),
  /** An amount the cashier takes off the whole sale, with a reason (not for service notes). */
  manualDiscount: manualDiscountInput.optional(),
  notes: z.string().optional(),
  customerName: z.string().optional(),
  customerPhone: z.string().optional(),
  /** A promotion applied at the counter; its discount is priced on the server. */
  promotionCode: z.string().max(50).optional(),
  /** Paying a workshop service note: items, prices and discount then come from the note. */
  serviceOrderId: z.string().uuid().optional(),
  voucherCode: z.string().max(40).optional(),
  /** A member chosen at the quick cashier; a service note's customer comes from the note. */
  customerId: z.string().uuid().optional(),
})

export type StartCheckoutInput = z.infer<typeof startCheckoutInput>

/**
 * The rupiah added to a QRIS payment's amount so it differs from every other QRIS payment of the store still waiting
 * (migration 074). A retried checkout keeps the code it got; 0 when nothing waiting has the same amount.
 */
async function assignQrisUniqueCode(tenantId: string, paymentId: string, methodId: string | null, amount: number): Promise<number> {
  const { data: current } = await supabaseAdmin.from('payments').select('unique_code, status').eq('id', paymentId).maybeSingle()
  const existing = Number((current as { unique_code?: number } | null)?.unique_code ?? 0)
  if (existing > 0 || (current as { status?: string } | null)?.status !== 'pending') return existing
  const since = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  let query = supabaseAdmin.from('payments').select('amount, unique_code')
    .eq('tenant_id', tenantId).eq('status', 'pending').neq('id', paymentId).gte('created_at', since)
  if (methodId) query = query.eq('payment_method_id', methodId)
  const { data: waiting } = await query
  const code = pickUniqueCode(amount, ((waiting ?? []) as { amount: number; unique_code: number | null }[])
    .map((w) => Number(w.amount) + Number(w.unique_code ?? 0)))
  if (code > 0) await supabaseAdmin.from('payments').update({ unique_code: code }).eq('id', paymentId).eq('status', 'pending')
  return code
}

interface CheckoutContext {
  userId: string
  session: { tenantId?: string | null; email?: string | null; role?: string | null }
}

export interface CheckoutOptions {
  /**
   * A sale made on an offline client and recorded now: it keeps its own time and
   * is not refused for a stock shortfall (the money was taken). Its time must be
   * recent and inside its shift, and it may go only a little past the plan limit
   * (src/domain/sales/offlineSale.ts).
   */
  offline?: { occurredAt: Date }
}

/** The checkout behind payments.startCheckout, shared with the offline sync. */
export async function runCheckout(ctx: CheckoutContext, input: StartCheckoutInput, options: CheckoutOptions = {}) {
    const tenantId = ctx.session.tenantId!
    await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
    await requirePermission(ctx.userId, tenantId, 'pos.transaction.create', input.outletId)
    if (input.voucherCode && !input.serviceOrderId) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Vouchers are redeemed on service notes' })
    }

    const { data: shift, error: shiftError } = await supabaseAdmin
      .from('shifts')
      .select('id, tenant_id, outlet_id, cashier_user_id, status, device_id, opened_at, closed_at')
      .eq('id', input.shiftId)
      .eq('tenant_id', tenantId)
      .single()

    if (shiftError || !shift) {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Shift not found' })
    }

    if (shift.outlet_id !== input.outletId) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift does not belong to this outlet' })
    }

    if (shift.cashier_user_id !== ctx.userId) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the active shift cashier can checkout this sale' })
    }

    // An offline payment was taken while the shift was open; if the cashier closed
    // it before the station could send it, the sale still has to be recorded.
    if (shift.status !== 'open' && !options.offline) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift is not open' })
    }

    if (input.deviceId && shift.device_id && shift.device_id !== input.deviceId) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Shift does not belong to this device' })
    }

    const methodCode = methodToCode(input.method)
    const { data: candidates, error: paymentMethodError } = await supabaseAdmin
      .from('payment_methods')
      .select('id, code, name, account_details, tenant_id, is_active')
      .eq('code', methodCode)
      .or(`tenant_id.eq.${tenantId},tenant_id.is.null`)

    if (paymentMethodError) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: paymentMethodError.message })
    }

    // The store's own row always wins. Methods that pay into an account (QRIS,
    // transfer, e-wallet) must use it: the platform template holds no account,
    // and falling back to anything shared would send money to the wrong store.
    const ownMethod = candidates?.find((m) => m.tenant_id === tenantId)
    const template = candidates?.find((m) => m.tenant_id === null)
    const paymentMethod = TENANT_CONFIGURED_METHODS.has(input.method) ? ownMethod : ownMethod ?? template

    if (TENANT_CONFIGURED_METHODS.has(input.method) && !ownMethod) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Metode ${template?.name ?? input.method} belum diatur untuk toko ini. Atur di Settings → Pembayaran.`,
      })
    }

    if (input.method !== 'cash' && (!paymentMethod || !paymentMethod.is_active)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Payment method is not active' })
    }

    const accountDetails = safeAccountDetails(paymentMethod?.account_details)
    const expiresAt = isInstantMethod(input.method)
      ? null
      : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    const qrisImage = input.method === 'qris' ? String(accountDetails.imageBase64 ?? '') : null

    if (input.method === 'qris' && !qrisImage) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Gambar QRIS belum diupload. Silakan upload di Settings Pembayaran QRIS.',
      })
    }

    const plan = await container.getAccountPlanUseCase().execute(ctx.userId)
    const planLimits: Record<string, number> = MONTHLY_TRANSACTION_LIMITS
    const limit = planLimits[plan] ?? 100
    const effectiveLimit = limit === Infinity ? null : options.offline ? offlinePlanCeiling(limit) : limit
    const planUsage = limit === Infinity
      ? { count: 0 }
      : await container.listTransactionsUseCase().getPlanUsage(input.outletId, plan, planLimits)

    const note: NoteCheckout | null = input.serviceOrderId
      ? await readNoteCheckout(tenantId, input.outletId, input.serviceOrderId, input.voucherCode)
      : null

    // A promo discount is priced on the server from its code; an amount without a code is not accepted.
    if (!note && !input.promotionCode && input.discountAmount > 0) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'A promo discount needs its promo code' })
    }

    if (input.customerId && !note) await assertSaleCustomer(tenantId, input.customerId)

    const instant = isInstantMethod(input.method)
    let transactionResult: Awaited<ReturnType<ReturnType<typeof container.createTransactionUseCase>['execute']>>
    try {
      transactionResult = await container.createTransactionUseCase().execute({
        tenantId,
        transactionId: input.transactionId,
        outletId: input.outletId,
        cashierId: ctx.userId,
        deviceId: input.deviceId,
        shiftId: input.shiftId,
        items: note ? note.items : input.items,
        paymentMethod: methodToTransactionPaymentMethod(input.method),
        payment: {
          instant,
          methodCode: input.method,
          paymentMethodId: paymentMethod?.id ?? null,
          qrisContent: qrisImage,
          expiresAt: expiresAt ? new Date(expiresAt) : null,
          customerName: input.customerName ?? null,
          customerPhone: input.customerPhone ?? null,
          notes: input.notes ?? null,
        },
        amountPaid: input.amountPaid,
        promotion: !note && input.promotionCode ? { code: input.promotionCode } : null,
        note: note
          ? { serviceOrderId: note.serviceOrderId, customerId: note.customerId, vehicleId: note.vehicleId, voucher: note.voucher }
          : null,
        manualDiscount: note ? note.manualDiscount : input.manualDiscount,
        customerId: note ? undefined : input.customerId,
        // Discounts given by hand (a service note's prices and discount included), in stores that check them.
        canGiveDiscount: await discountCheckFor(ctx.userId, tenantId, ctx.session.role, input.outletId),
        notes: note?.voucher ? `Voucher ${note.voucher.code}${input.notes ? ` | ${input.notes}` : ''}` : input.notes,
        planLimit: effectiveLimit,
        currentMonthCount: planUsage.count,
        occurredAt: options.offline?.occurredAt,
        offlineShift: options.offline
          ? {
              openedAt: shift.opened_at ? new Date(shift.opened_at) : null,
              closedAt: shift.closed_at ? new Date(shift.closed_at) : null,
            }
          : null,
        allowShortStock: !!options.offline,
      })
    } catch (err) {
      const workshopError = err instanceof Error ? workshopCheckoutError(err.message) : null
      if (workshopError) throw workshopError
      if (err instanceof Error && err.message.startsWith('PLAN_LIMIT_REACHED:')) {
        throw new TRPCError({ code: 'FORBIDDEN', message: err.message })
      }
      if (err instanceof Error && err.message === 'Promotion usage limit reached') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: err.message })
      }
      throw err
    }

    const payment = transactionResult.payment
    if (!payment) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Checkout has no payment' })
    }
    const loyalty = transactionResult.loyalty

    // QRIS: the store's own QRIS with this sale's amount (plus a unique code when another one waits with the same
    // amount); without the QRIS text stored, the image is shown and the customer types the amount.
    let qrisPayload: string | undefined
    let uniqueCode = 0
    if (input.method === 'qris') {
      uniqueCode = await assignQrisUniqueCode(tenantId, payment.id, paymentMethod?.id ?? null, Number(payment.amount))
      const stored = typeof accountDetails.qrisPayload === 'string' ? accountDetails.qrisPayload : ''
      if (stored) {
        try { qrisPayload = qrisWithAmount(stored, Number(payment.amount) + uniqueCode) } catch { qrisPayload = undefined }
      }
    }

    await createAuditLog({
      userId: ctx.userId,
      userEmail: ctx.session.email || 'unknown',
      action: 'CREATE',
      entityType: 'payment',
      entityId: payment.id,
      changes: { payment },
      metadata: {
        checkoutMethod: input.method,
        transactionId: transactionResult.transaction.id,
        instant,
        replayed: transactionResult.replayed,
      },
    })

    return {
      paymentId: payment.id,
      status: payment.status,
      method: input.method,
      amount: payment.amount,
      transactionId: transactionResult.transaction.id,
      transactionNumber: transactionResult.transaction.transactionId,
      qrisImage: qrisImage ?? undefined,
      /** The QRIS to draw, with the amount in it; absent when only the store's image is known. */
      qrisString: qrisPayload,
      /** What the customer pays by QRIS: the sale total plus the unique code. */
      qrisAmount: input.method === 'qris' ? Number(payment.amount) + uniqueCode : undefined,
      uniqueCode: input.method === 'qris' ? uniqueCode : undefined,
      bankAccountId: input.method === 'bank_transfer' ? paymentMethod?.id : undefined,
      displayDetails: displayDetailsForMethod(input.method, accountDetails),
      expiresAt: expiresAt ? new Date(expiresAt) : undefined,
      loyalty,
    }
}

export const paymentsRouter = router({
  getActiveMethods: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    const { data, error } = await supabaseAdmin
      .from('payment_methods')
      .select('id, code, name, type, is_active, requires_confirmation, icon, instructions, display_order, tenant_id')
      .or(`tenant_id.eq.${tenantId},tenant_id.is.null`)
      .order('display_order', { ascending: true })

    if (error) {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    }

    // One entry per method: the store's own row overrides the template, and
    // account-based methods only appear once the store has configured them.
    const rows = data ?? []
    const methods = rows
      .filter((m) => m.tenant_id === null)
      .map((template) => rows.find((m) => m.tenant_id === tenantId && m.code === template.code) ?? template)
      .filter((m) => m.is_active)
      .filter((m) => !TENANT_CONFIGURED_CODES.has(m.code) || m.tenant_id === tenantId)

    return methods.map((method) => ({
      id: method.id,
      code: method.code,
      name: method.name,
      type: method.type,
      is_active: method.is_active,
      requires_confirmation: method.requires_confirmation,
      icon: method.icon,
      instructions: method.instructions,
      display_order: method.display_order,
    }))
  }),

  startCheckout: protectedProcedure
    .input(startCheckoutInput)
    .mutation(({ input, ctx }) => runCheckout(ctx, input)),

  confirmCheckout: protectedProcedure
    .input(z.object({
      paymentId: z.string().uuid(),
      proofImage: z.string().optional(),
      notes: z.string().optional(),
      /** The reference from the QRIS payment notification; required for a QRIS payment (migration 074). */
      reference: z.string().max(60).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const { data: payment, error: paymentError } = await supabaseAdmin
        .from('payments')
        .select('id, tenant_id, transaction_id, amount, status, expired_at, payment_method_id')
        .eq('id', input.paymentId)
        .eq('tenant_id', tenantId)
        .single()

      if (paymentError || !payment) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Payment not found' })
      }

      if (payment.status === 'paid') {
        return { success: true, loyalty: null }
      }

      if (payment.status === 'expired' || (payment.expired_at && new Date(payment.expired_at).getTime() < Date.now())) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Payment has expired' })
      }

      if (!payment.transaction_id) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Payment is not linked to a transaction' })
      }

      const { data: transaction, error: transactionError } = await supabaseAdmin
        .from('transactions')
        .select('id, tenant_id, outlet_id, total_amount, status')
        .eq('id', payment.transaction_id)
        .eq('tenant_id', tenantId)
        .single()

      if (transactionError || !transaction) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Transaction not found' })
      }

      await assertOutletAccessible(ctx.userId, tenantId, transaction.outlet_id)
      await requirePermission(ctx.userId, tenantId, 'pos.transaction.create', transaction.outlet_id)

      // A QRIS payment is confirmed with the reference from the payment notification, one reference per sale.
      let isQris = false
      if (payment.payment_method_id) {
        const { data: method } = await supabaseAdmin.from('payment_methods').select('code').eq('id', payment.payment_method_id).maybeSingle()
        isQris = (method as { code?: string } | null)?.code === 'qris_static'
      }
      if (isQris && !input.reference?.trim()) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'QRIS_REFERENCE_REQUIRED' })
      }

      // Payment, completion, stock, daily sales, note and stamp in one database transaction; the payment row is
      // locked first, so a second confirmation gets alreadyPaid.
      let confirmed: Awaited<ReturnType<ReturnType<typeof container.createTransactionUseCase>['confirmPayment']>>
      try {
        confirmed = await container.createTransactionUseCase().confirmPayment({
          tenantId,
          paymentId: input.paymentId,
          actorId: ctx.userId,
          proofUrl: input.proofImage ?? null,
          notes: input.notes ?? null,
          reference: isQris ? input.reference ?? '' : null,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : ''
        if (/QRIS_REFERENCE_(REQUIRED|USED)/.test(message)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: message.slice(message.indexOf('QRIS_REFERENCE_')) })
        }
        if (message === 'Payment not found') throw new TRPCError({ code: 'NOT_FOUND', message })
        if (/^Payment (has expired|is not pending|is not linked)/.test(message)) throw new TRPCError({ code: 'BAD_REQUEST', message })
        throw err
      }
      if (confirmed.alreadyPaid) {
        return { success: true, loyalty: null }
      }
      const loyalty = confirmed.loyalty

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session.email || 'unknown',
        action: 'UPDATE',
        entityType: 'payment',
        entityId: input.paymentId,
        changes: { before: { status: payment.status }, after: { status: 'paid' } },
        metadata: { transactionId: transaction.id },
      })

      return { success: true, loyalty }
    }),

  getSettings: protectedProcedure.query(async ({ ctx }) => {
    const useCase = container.listPaymentsUseCase()
    try {
      return await useCase.getSettings(ctx.session.tenantId!)
    } catch (error) {
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: error instanceof Error ? error.message : 'Failed to fetch payment settings',
      })
    }
  }),

  updateBankTransfer: adminProcedure
    .input(z.object({
      bankName: z.string().min(1),
      accountNumber: z.string().min(1),
      accountHolder: z.string().min(1),
      isActive: z.boolean().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const useCase = container.createPaymentUseCase()
      try {
        return await useCase.updateBankTransfer(ctx.session.tenantId!, input)
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to update bank transfer settings',
        })
      }
    }),

  updateEWallet: adminProcedure
    .input(z.object({
      phone: z.string().min(1),
      isActive: z.boolean().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const useCase = container.createPaymentUseCase()
      try {
        return await useCase.updateEWallet(ctx.session.tenantId!, input)
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to update e-wallet settings',
        })
      }
    }),

  updateQRIS: adminProcedure
    .input(z.object({
      imageBase64: z.string().min(1),
      /** The QRIS as text, read from the image in the browser; null when it could not be read. */
      qrisPayload: z.string().max(1000).nullish(),
      merchantName: z.string().optional(),
      isActive: z.boolean().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const useCase = container.createPaymentUseCase()
      try {
        return await useCase.updateQRIS(ctx.session.tenantId!, input)
      } catch (error) {
        if (error instanceof AppError) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: error.message,
          })
        }
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to update QRIS settings',
        })
      }
    }),
})
