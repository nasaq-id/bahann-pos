import { z } from 'zod/v4'
import { TRPCError } from '@trpc/server'
import { router, adminProcedure, protectedProcedure } from '../trpc'
import { container } from '@/infra/container'
import { AppError } from '@/shared/exceptions/AppError'
import { supabaseAdmin } from '@/infra/supabase/server'
import { assertOutletAccessible, discountCheckFor, requirePermission } from '@/server/lib/tenant'
import { offlinePlanCeiling } from '@/domain/sales/offlineSale'
import { createAuditLog } from '@/lib/audit'
import { methodReadiness, missingText, resolveStoreMethods } from '@/lib/payment/methodReadiness'
import {
  listPaymentMethodSwitches,
  readStoreMethodRows,
  setPaymentMethodSwitch,
} from '@/server/lib/paymentMethodSwitches'
import { MONTHLY_TRANSACTION_LIMITS } from '@/lib/plans'
import { normalizeReference, qrisWithAmount } from '@/lib/payment/qrisPayload'
import { manualDiscountInput, priceOverrideInput } from '@/shared/schemas/manualDiscount'
import { MONEY_MAX, rupiahAmount } from '@/shared/schemas/money'
import {
  readNoteCheckout,
  saleNumberRecorded,
  workshopCheckoutError,
  type NoteCheckout,
} from '@/server/lib/workshopSale'
import { assertSaleCustomer } from '@/server/lib/saleCustomer'

type CheckoutMethod = 'cash' | 'qris' | 'bank_transfer' | 'ewallet' | 'debit' | 'credit'

const checkoutMethodSchema = z.enum(['cash', 'qris', 'bank_transfer', 'ewallet', 'debit', 'credit'])

const checkoutItemSchema = z.object({
  productId: z.string().uuid(),
  productName: z.string().optional(),
  productSku: z.string().optional(),
  quantity: z.number().int().positive(),
  unitPrice: rupiahAmount().optional(),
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

function isInstantMethod(method: CheckoutMethod) {
  return method === 'cash' || method === 'debit' || method === 'credit'
}

function safeAccountDetails(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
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
  /** The sale number made on the device (transactions.transaction_id is varchar(50)). */
  transactionId: z.string().min(1).max(50).optional(),
  outletId: z.string().uuid(),
  deviceId: z.string().uuid().optional(),
  shiftId: z.string().uuid(),
  method: checkoutMethodSchema,
  /** Cash handed over; any other method is charged the total exactly. */
  amountPaid: rupiahAmount().optional(),
  items: z.array(checkoutItemSchema).min(1),
  discountAmount: z.number().nonnegative().max(MONEY_MAX).default(0),
  /** An amount the cashier takes off the whole sale, with a reason (not for service notes). */
  manualDiscount: manualDiscountInput.optional(),
  notes: z.string().optional(),
  // payments.customer_name is varchar(255), customer_phone varchar(20).
  customerName: z.string().max(255).optional(),
  customerPhone: z.string().max(20).optional(),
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
 * (migration 074). Picked in the database under a per-store lock (pos_assign_qris_code, migration 083), so checkouts
 * of the same amount at the same moment never get the same code. A retried checkout keeps the code it got.
 */
async function assignQrisUniqueCode(tenantId: string, paymentId: string): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc('pos_assign_qris_code', {
    p_tenant_id: tenantId,
    p_payment_id: paymentId,
  })
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message, cause: error })
  return Number(data ?? 0)
}

/**
 * Ends the store's QRIS / transfer checkouts past their expiry: the sale is voided and its held stock comes back
 * (pos_expire_checkouts, migration 083). Best effort: a failure here never blocks a sale.
 */
async function expireStaleCheckouts(tenantId: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc('pos_expire_checkouts', { p_tenant_id: tenantId })
  if (error) console.warn('[payments] expiring stale checkouts failed:', error.message)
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

  // A device named on the sale must be one the store registered for this outlet (as transactions.create checks).
  // A sale already paid offline is still recorded if the device was retired since.
  if (input.deviceId) {
    const { data: device } = await supabaseAdmin
      .from('pos_devices')
      .select('id, outlet_id, status')
      .eq('id', input.deviceId)
      .eq('tenant_id', tenantId)
      .maybeSingle()
    if (!device || device.outlet_id !== input.outletId || (device.status !== 'active' && !options.offline)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'This device is not registered for this outlet' })
    }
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
  const paymentMethod = TENANT_CONFIGURED_METHODS.has(input.method) ? ownMethod : (ownMethod ?? template)

  if (TENANT_CONFIGURED_METHODS.has(input.method) && !ownMethod) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Metode ${template?.name ?? input.method} belum diatur untuk toko ini. Atur di Settings → Pembayaran.`,
    })
  }

  if (input.method !== 'cash' && (!paymentMethod || !paymentMethod.is_active)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Payment method is not active' })
  }

  // The same readiness the store's switches use: an account method without its account details takes no money.
  const readiness = methodReadiness(methodCode, ownMethod?.account_details ?? null)
  if (input.method !== 'cash' && input.method !== 'qris' && !readiness.ready) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Metode ${paymentMethod?.name ?? input.method} belum bisa dipakai: ${missingText(readiness.missing)}`,
    })
  }

  const accountDetails = safeAccountDetails(paymentMethod?.account_details)
  const expiresAt = isInstantMethod(input.method) ? null : new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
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
  const planUsage =
    limit === Infinity
      ? { count: 0 }
      : await container.listTransactionsUseCase().getPlanUsage(input.outletId, plan, planLimits)

  const note: NoteCheckout | null = input.serviceOrderId
    ? await readNoteCheckout(tenantId, input.outletId, input.serviceOrderId, input.voucherCode, {
        // A retry of a note payment whose answer was lost: the note is paid now, the stored sale is returned.
        replay: await saleNumberRecorded(tenantId, input.transactionId),
      })
    : null

  // A promo discount is priced on the server from its code; an amount without a code is not accepted.
  if (!note && !input.promotionCode && input.discountAmount > 0) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'A promo discount needs its promo code' })
  }

  if (input.customerId && !note) await assertSaleCustomer(tenantId, input.customerId)

  const instant = isInstantMethod(input.method)
  // Waiting checkouts hold stock (migration 083): give back the ones nobody paid before taking more.
  if (!instant) await expireStaleCheckouts(tenantId)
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
        ? {
            serviceOrderId: note.serviceOrderId,
            customerId: note.customerId,
            vehicleId: note.vehicleId,
            voucher: note.voucher,
          }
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
    uniqueCode = await assignQrisUniqueCode(tenantId, payment.id)
    const stored = typeof accountDetails.qrisPayload === 'string' ? accountDetails.qrisPayload : ''
    if (stored) {
      try {
        qrisPayload = qrisWithAmount(stored, Number(payment.amount) + uniqueCode)
      } catch {
        qrisPayload = undefined
      }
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
    /** When the sale was recorded (the receipt prints this time, as a reprint does). */
    createdAt: transactionResult.transaction.createdAt,
    /** True when this number was already recorded: the stored sale is returned, nothing new was written. */
    replayed: transactionResult.replayed,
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
  /**
   * The cashier cancels a QRIS / transfer / e-wallet checkout the customer did not pay: the sale is voided and its
   * held stock comes back (pos_cancel_checkout, migration 083). If the payment was confirmed meanwhile nothing is
   * cancelled and alreadyPaid says so, so the screen shows the receipt instead.
   */
  cancelCheckout: protectedProcedure
    .input(z.object({ paymentId: z.string().uuid(), reason: z.string().max(200).optional() }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const { data: payment } = await supabaseAdmin
        .from('payments')
        .select('id, transaction_id, status, transactions(outlet_id)')
        .eq('id', input.paymentId)
        .eq('tenant_id', tenantId)
        .maybeSingle()
      if (!payment) throw new TRPCError({ code: 'NOT_FOUND', message: 'Payment not found' })
      const outletId = (payment as { transactions?: { outlet_id?: string } | null }).transactions?.outlet_id
      if (outletId) {
        await assertOutletAccessible(ctx.userId, tenantId, outletId)
        await requirePermission(ctx.userId, tenantId, 'pos.transaction.create', outletId)
      }

      const { data, error } = await supabaseAdmin.rpc('pos_cancel_checkout', {
        p_tenant_id: tenantId,
        p_payment_id: input.paymentId,
        p_actor_id: ctx.userId,
        p_reason: input.reason ?? '',
      })
      if (error) {
        if (error.message === 'Payment not found') throw new TRPCError({ code: 'NOT_FOUND', message: error.message })
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message, cause: error })
      }
      const result = data as { cancelled: boolean; alreadyPaid: boolean; transactionId: string }
      if (result.cancelled) {
        await createAuditLog({
          userId: ctx.userId,
          userEmail: ctx.session.email || 'unknown',
          action: 'UPDATE',
          entityType: 'payment',
          entityId: input.paymentId,
          changes: { before: { status: 'pending' }, after: { status: 'cancelled' } },
          metadata: { transactionId: result.transactionId, reason: input.reason ?? null },
        })
      }
      return result
    }),

  getActiveMethods: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    const rows = await readStoreMethodRows(tenantId)

    // One entry per method, the store's own row over the template, only those ready and switched on (the switches on
    // Pengaturan → Pembayaran). Cash is always there, first, even without a row: the counter must never lose it.
    return resolveStoreMethods(rows, tenantId)
      .filter((m) => m.active)
      .map(({ code, name, row }) => ({
        id: row?.id ?? 'cash',
        code,
        name,
        type: row?.type ?? 'cash',
        is_active: true,
        requires_confirmation: row?.requires_confirmation ?? false,
        icon: row?.icon ?? 'cash',
        instructions: row?.instructions ?? null,
        display_order: row?.display_order ?? 0,
      }))
  }),

  /** Every method with whether it is ready and switched on, for the switches on Pengaturan → Pembayaran. */
  methodSwitches: adminProcedure.query(({ ctx }) => listPaymentMethodSwitches(ctx.session.tenantId!)),

  /** Switches one method on or off for the store; refuses cash off and methods that are not ready. */
  setMethodActive: adminProcedure
    .input(z.object({ code: z.string().min(1).max(50), active: z.boolean() }))
    .mutation(({ input, ctx }) =>
      setPaymentMethodSwitch({
        tenantId: ctx.session.tenantId!,
        code: input.code,
        active: input.active,
        actor: { userId: ctx.userId, email: ctx.session.email || 'unknown' },
        via: 'owner',
      }),
    ),

  startCheckout: protectedProcedure.input(startCheckoutInput).mutation(({ input, ctx }) => runCheckout(ctx, input)),

  confirmCheckout: protectedProcedure
    .input(
      z.object({
        paymentId: z.string().uuid(),
        proofImage: z.string().optional(),
        notes: z.string().optional(),
        /** The reference from the QRIS payment notification; required for a QRIS payment (migration 074). */
        reference: z.string().max(60).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const { data: payment, error: paymentError } = await supabaseAdmin
        .from('payments')
        .select('id, tenant_id, transaction_id, amount, status, expired_at, payment_method_id, reference_code')
        .eq('id', input.paymentId)
        .eq('tenant_id', tenantId)
        .single()

      if (paymentError || !payment) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Payment not found' })
      }

      if (payment.status === 'paid') {
        // Confirmed already: the same reference (or none) is a harmless retry; another one is a second payment
        // notification that belongs to some other sale, and saying "success" would hide it.
        const stored = (payment as { reference_code?: string | null }).reference_code ?? null
        const typed = normalizeReference(input.reference)
        if (stored && typed && typed !== stored) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: `QRIS_ALREADY_CONFIRMED:${stored}` })
        }
        return { success: true, loyalty: null }
      }

      if (payment.status === 'cancelled') {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'PAYMENT_CANCELLED' })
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
        const { data: method } = await supabaseAdmin
          .from('payment_methods')
          .select('code')
          .eq('id', payment.payment_method_id)
          .maybeSingle()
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
          reference: isQris ? (input.reference ?? '') : null,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : ''
        const qrisCode = /QRIS_(REFERENCE_REQUIRED|REFERENCE_USED|ALREADY_CONFIRMED)\S*/.exec(message)
        if (qrisCode) throw new TRPCError({ code: 'BAD_REQUEST', message: qrisCode[0] })
        if (message === 'Payment not found') throw new TRPCError({ code: 'NOT_FOUND', message })
        if (/^Payment (has expired|is not pending|is not linked)/.test(message))
          throw new TRPCError({ code: 'BAD_REQUEST', message })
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
        cause: error,
      })
    }
  }),

  updateBankTransfer: adminProcedure
    .input(
      z.object({
        bankName: z.string().min(1),
        accountNumber: z.string().min(1),
        accountHolder: z.string().min(1),
        isActive: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const useCase = container.createPaymentUseCase()
      try {
        return await useCase.updateBankTransfer(ctx.session.tenantId!, input)
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to update bank transfer settings',
          cause: error,
        })
      }
    }),

  updateEWallet: adminProcedure
    .input(
      z.object({
        phone: z.string().min(1),
        isActive: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const useCase = container.createPaymentUseCase()
      try {
        return await useCase.updateEWallet(ctx.session.tenantId!, input)
      } catch (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: error instanceof Error ? error.message : 'Failed to update e-wallet settings',
          cause: error,
        })
      }
    }),

  updateQRIS: adminProcedure
    .input(
      z.object({
        imageBase64: z.string().min(1),
        /** The QRIS as text, read from the image in the browser; null when it could not be read. */
        qrisPayload: z.string().max(1000).nullish(),
        merchantName: z.string().optional(),
        isActive: z.boolean().optional(),
      }),
    )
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
          cause: error,
        })
      }
    }),
})
