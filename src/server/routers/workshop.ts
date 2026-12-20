import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router } from '../trpc'
import { container } from '@/infra/container'
import { createAuditLog } from '@/lib/audit'
import { run, workshopAdminProcedure, workshopProcedure } from '@/server/lib/workshopProcedures'
import { assertOutletAccessible, getUserOutletIds } from '@/server/lib/tenant'
import { workshopOfflineRouter } from './workshopOffline'
import { supabaseAdmin } from '@/infra/supabase/server'
import { listDueReminders, recordReminder, reminderSettings } from '@/server/lib/serviceReminders'
import { DEFAULT_REMINDER_MESSAGE } from '@/domain/services/ServiceReminder'
import { DISCOUNT_NOTE_MAX } from '@/domain/sales/manualDiscount'
import { discountReasonSchema } from '@/shared/schemas/manualDiscount'
import { rupiahAmount } from '@/shared/schemas/money'

/**
 * Workshop (bengkel) module: customers and members, vehicles, mechanics, open
 * service notes, and the stamp card. Domain errors are returned with their code
 * as the message, so the client can show DOMAIN_ERROR_MESSAGES_ID/EN[code].
 */

const protectedProcedure = workshopProcedure
const adminProcedure = workshopAdminProcedure

const uc = () => container.workshopUseCase()
const id = z.string().uuid()
const optionalText = (max: number) => z.string().max(max).nullish()

const rewardSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('free_service'), maxValue: z.number().int().positive().nullable() }),
  z.object({ type: z.literal('fixed'), amount: z.number().int().positive() }),
  z.object({
    type: z.literal('percent'),
    percent: z.number().min(1).max(100),
    maxValue: z.number().int().positive().nullable(),
  }),
])

/** Loads a note and checks the user may work at its outlet. */
async function noteInAccessibleOutlet(userId: string, tenantId: string, noteId: string) {
  const note = await run(() => uc().getServiceOrder(tenantId, noteId))
  await assertOutletAccessible(userId, tenantId, note.outletId)
  return note
}

const customersRouter = router({
  search: protectedProcedure
    .input(z.object({ query: z.string().max(100).default('') }))
    .query(({ input, ctx }) => run(() => uc().searchCustomers(ctx.session.tenantId!, input.query))),

  list: protectedProcedure
    .input(z.object({ query: z.string().max(100).default('') }))
    .query(({ input, ctx }) => run(() => uc().listCustomers(ctx.session.tenantId!, input.query))),

  detail: protectedProcedure
    .input(z.object({ id }))
    .query(({ input, ctx }) => run(() => uc().getCustomerDetail(ctx.session.tenantId!, input.id))),

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        phone: optionalText(20),
        notes: optionalText(500),
        enrollAsMember: z.boolean().default(false),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const customer = await run(() => uc().createCustomer(ctx.session.tenantId!, ctx.userId, input))
      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session.email || 'unknown',
        action: 'CREATE',
        entityType: 'customer',
        entityId: customer.id,
        metadata: { name: customer.name, isMember: customer.isMember, memberCode: customer.memberCode },
      })
      return customer
    }),

  update: protectedProcedure
    .input(z.object({ id, name: z.string().trim().min(1).max(100), phone: optionalText(20), notes: optionalText(500) }))
    .mutation(({ input, ctx }) => run(() => uc().updateCustomer(ctx.session.tenantId!, input.id, input))),

  enroll: protectedProcedure.input(z.object({ id })).mutation(async ({ input, ctx }) => {
    const customer = await run(() => uc().enrollMember(ctx.session.tenantId!, input.id))
    await createAuditLog({
      userId: ctx.userId,
      userEmail: ctx.session.email || 'unknown',
      action: 'UPDATE',
      entityType: 'customer',
      entityId: customer.id,
      metadata: { enrolled: true, memberCode: customer.memberCode },
    })
    return customer
  }),
})

const vehiclesRouter = router({
  lookup: protectedProcedure
    .input(z.object({ plate: z.string().min(1).max(20) }))
    .query(({ input, ctx }) => run(() => uc().lookupPlate(ctx.session.tenantId!, input.plate))),

  save: protectedProcedure
    .input(
      z.object({
        id: id.optional(),
        plate: z.string().min(1).max(20),
        brand: optionalText(50),
        model: optionalText(50),
        customerId: id.nullish(),
      }),
    )
    .mutation(({ input, ctx }) => run(() => uc().saveVehicle(ctx.session.tenantId!, input))),

  history: protectedProcedure
    .input(z.object({ vehicleId: id }))
    .query(({ input, ctx }) => run(() => uc().listServiceHistory(ctx.session.tenantId!, input.vehicleId))),
})

const mechanicsRouter = router({
  list: protectedProcedure
    .input(z.object({ includeInactive: z.boolean().default(false) }).optional())
    .query(({ input, ctx }) => run(() => uc().listMechanics(ctx.session.tenantId!, input?.includeInactive ?? false))),

  save: adminProcedure
    .input(
      z.object({
        id: id.optional(),
        name: z.string().trim().min(1).max(100),
        phone: optionalText(20),
        isActive: z.boolean().default(true),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const mechanic = await run(() => uc().saveMechanic(ctx.session!.tenantId!, input))
      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session!.email || 'unknown',
        action: input.id ? 'UPDATE' : 'CREATE',
        entityType: 'mechanic',
        entityId: mechanic.id,
        metadata: { name: mechanic.name, isActive: mechanic.isActive },
      })
      return mechanic
    }),
})

const notesRouter = router({
  listOpen: protectedProcedure.input(z.object({ outletId: id.optional() }).optional()).query(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    let outletIds = await getUserOutletIds(ctx.userId, tenantId)
    if (input?.outletId) {
      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      outletIds = [input.outletId]
    }
    return run(() => uc().listOpenServiceOrders(tenantId, outletIds))
  }),

  get: protectedProcedure
    .input(z.object({ id }))
    .query(({ input, ctx }) => noteInAccessibleOutlet(ctx.userId, ctx.session.tenantId!, input.id)),

  open: protectedProcedure
    .input(
      z.object({
        outletId: id,
        plate: z.string().min(1).max(20),
        brand: optionalText(50),
        model: optionalText(50),
        customerId: id.nullish(),
        mechanicId: id.nullish(),
        complaint: optionalText(1000),
        odometerKm: z.number().int().min(0).max(9_999_999).nullish(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      const noteId = await run(() => uc().openServiceOrder(tenantId, ctx.userId, input))
      return { id: noteId }
    }),

  update: protectedProcedure
    .input(
      z.object({
        id,
        mechanicId: id.nullish(),
        complaint: optionalText(1000),
        odometerKm: z.number().int().min(0).max(9_999_999).nullish(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await noteInAccessibleOutlet(ctx.userId, tenantId, input.id)
      await run(() => uc().updateServiceOrder(tenantId, input.id, input))
      return { success: true }
    }),

  setItem: protectedProcedure
    .input(
      z.object({
        id,
        productId: id,
        quantity: z.number().int().min(0).max(9999),
        unitPrice: rupiahAmount(1_000_000_000).nullish(),
        priceReason: discountReasonSchema.nullish(),
        priceNote: z.string().max(DISCOUNT_NOTE_MAX).nullish(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await noteInAccessibleOutlet(ctx.userId, tenantId, input.id)
      await run(() => uc().setServiceOrderItem(tenantId, ctx.userId, input.id, input))
      return { success: true }
    }),

  /** An amount off the whole note (0 clears it), with a reason. */
  setDiscount: protectedProcedure
    .input(
      z.object({
        id,
        amount: rupiahAmount(1_000_000_000),
        reason: discountReasonSchema.nullish(),
        note: z.string().max(DISCOUNT_NOTE_MAX).nullish(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await noteInAccessibleOutlet(ctx.userId, tenantId, input.id)
      await run(() => uc().setServiceOrderDiscount(tenantId, input.id, input))
      return { success: true }
    }),

  cancel: protectedProcedure
    .input(z.object({ id, reason: z.string().trim().min(1).max(500) }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await noteInAccessibleOutlet(ctx.userId, tenantId, input.id)
      const note = await run(() => uc().cancelServiceOrder(tenantId, ctx.userId, input.id, input.reason))
      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session.email || 'unknown',
        action: 'UPDATE',
        entityType: 'service_order',
        entityId: note.id,
        changes: { before: { status: 'open' }, after: { status: 'cancelled' } },
        metadata: {
          reason: input.reason,
          plate: note.vehicle.plateNumber,
          items: note.items.map((i) => ({ sku: i.productSku, quantity: i.quantity })),
        },
      })
      return { success: true }
    }),

  /** The cashier left a note's payment screen without paying: cancel that checkout and give back its voucher. */
  abandonCheckout: protectedProcedure.input(z.object({ id, paymentId: id })).mutation(async ({ input, ctx }) => {
    const tenantId = ctx.session.tenantId!
    await noteInAccessibleOutlet(ctx.userId, tenantId, input.id)
    await container.createTransactionUseCase().cancelNoteCheckouts({
      tenantId,
      serviceOrderId: input.id,
      paymentId: input.paymentId,
      actorId: ctx.userId,
    })
    return { success: true }
  }),

  /** Quantities of products sitting in open notes, for the "reserved" hint on stock. */
  reserved: protectedProcedure
    .input(z.object({ productIds: z.array(id).max(500) }))
    .query(({ input, ctx }) => run(() => uc().reservedQuantities(ctx.session.tenantId!, input.productIds))),
})

const loyaltyRouter = router({
  stampProgram: protectedProcedure.query(({ ctx }) => run(() => uc().getStampProgram(ctx.session.tenantId!))),

  saveStampProgram: adminProcedure
    .input(
      z.object({
        name: z.string().trim().min(1).max(100),
        isActive: z.boolean(),
        config: z.object({
          requiredStamps: z.number().int().min(1).max(100),
          minSpend: z.number().min(0),
          reward: rewardSchema,
          voucherValidDays: z.number().int().min(1).max(3650).nullable(),
        }),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const program = await run(() => uc().saveStampProgram(ctx.session!.tenantId!, input))
      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session!.email || 'unknown',
        action: 'UPDATE',
        entityType: 'loyalty_program',
        entityId: program.id,
        changes: { after: { isActive: program.isActive, config: program.config } },
      })
      return program
    }),

  issueVoucher: adminProcedure
    .input(z.object({ customerId: id, reward: rewardSchema, validDays: z.number().int().min(1).max(3650).nullable() }))
    .mutation(async ({ input, ctx }) => {
      const voucher = await run(() => uc().issueManualVoucher(ctx.session!.tenantId!, ctx.userId!, input))
      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session!.email || 'unknown',
        action: 'CREATE',
        entityType: 'voucher',
        entityId: voucher.id,
        metadata: { customerId: input.customerId, code: voucher.code, reward: voucher.reward },
      })
      return voucher
    }),

  voidVoucher: adminProcedure
    .input(z.object({ id, reason: z.string().trim().min(1).max(500) }))
    .mutation(async ({ input, ctx }) => {
      await run(() => uc().voidVoucher(ctx.session!.tenantId!, input.id, input.reason))
      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session!.email || 'unknown',
        action: 'UPDATE',
        entityType: 'voucher',
        entityId: input.id,
        changes: { after: { status: 'void' } },
        metadata: { reason: input.reason },
      })
      return { success: true }
    }),
})

/**
 * Service reminders sent by hand from the cashier's WhatsApp (migration 080, src/server/lib/serviceReminders.ts):
 * the motors due, what was done about each, a customer's opt-out, and the store's interval and message.
 */
const remindersRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    return listDueReminders(tenantId, await getUserOutletIds(ctx.userId, tenantId))
  }),

  /** How many need sending now (due within the lead days and with a number), for the top bar. */
  count: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    const due = await listDueReminders(tenantId, await getUserOutletIds(ctx.userId, tenantId))
    return { count: due.filter((r) => r.phone).length }
  }),

  mark: protectedProcedure
    .input(
      z.object({
        vehicleId: id,
        visitId: id,
        action: z.enum(['sent', 'snoozed', 'skipped']),
        snoozeDays: z.number().int().min(1).max(60).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      try {
        await recordReminder({ tenantId: ctx.session.tenantId!, userId: ctx.userId, ...input })
      } catch (e) {
        if ((e as Error).message === 'VISIT_NOT_FOUND')
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Nota servis tidak ditemukan' })
        throw e
      }
      return { success: true }
    }),

  /** A customer who asked not to be reminded (or changed their mind). */
  setOptOut: protectedProcedure
    .input(z.object({ customerId: id, off: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const { error } = await supabaseAdmin
        .from('customers')
        .update({ service_reminders_off: input.off })
        .eq('tenant_id', ctx.session.tenantId!)
        .eq('id', input.customerId)
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      return { success: true }
    }),

  settings: protectedProcedure.query(async ({ ctx }) => {
    const { days, km, message } = await reminderSettings(ctx.session.tenantId!)
    return { days, km, message, defaultMessage: DEFAULT_REMINDER_MESSAGE }
  }),

  saveSettings: adminProcedure
    .input(
      z.object({
        days: z.number().int().min(14).max(365),
        km: z.number().int().min(500).max(20000),
        message: z.string().trim().max(1000).nullable(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const message = input.message && input.message !== DEFAULT_REMINDER_MESSAGE ? input.message : null
      const { error } = await supabaseAdmin
        .from('tenants')
        .update({ service_reminder_days: input.days, service_reminder_km: input.km, service_reminder_message: message })
        .eq('id', ctx.session!.tenantId!)
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session!.email || 'unknown',
        action: 'UPDATE',
        entityType: 'tenant',
        entityId: ctx.session!.tenantId!,
        changes: {
          after: { serviceReminderDays: input.days, serviceReminderKm: input.km, customReminderMessage: !!message },
        },
      })
      return { success: true }
    }),
})

export const workshopRouter = router({
  reminders: remindersRouter,
  offline: workshopOfflineRouter,
  customers: customersRouter,
  vehicles: vehiclesRouter,
  mechanics: mechanicsRouter,
  notes: notesRouter,
  loyalty: loyaltyRouter,
})
