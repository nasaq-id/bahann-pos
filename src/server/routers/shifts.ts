/**
 * Shifts Router
 * Handles cashier shift lifecycle: open → submit → approve/reject
 */

import { z } from 'zod'
import { router, protectedProcedure, staffProcedure } from '../trpc'
import { supabaseAdmin } from '@/infra/supabase/server'
import { assertOutletAccessible, canViewReports, getUserOutletIds } from '@/server/lib/tenant'
import { TRPCError } from '@trpc/server'
import { logger } from '@/lib/logger'

export const shiftsRouter = router({
  /**
   * Open a new shift
   * Verifies outlet access and ensures no active shift exists
   */
  open: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid(),
        openingCash: z.number().min(0).finite(),
        deviceId: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      logger.info('Opening shift', { userId: ctx.userId, outletId: input.outletId, tenantId, openingCash: input.openingCash })

      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)

      // Validate device belongs to outlet if provided
      if (input.deviceId) {
        const { data: device, error: deviceError } = await supabaseAdmin
          .from('pos_devices')
          .select('id')
          .eq('id', input.deviceId)
          .eq('tenant_id', tenantId)
          .eq('outlet_id', input.outletId)
          .single()

        if (deviceError || !device) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Device not found or does not belong to this outlet',
          })
        }
      }

      // Check for existing unclosed shift (any status with closed_at = null)
      // UNIQUE constraint on (cashier_user_id, outlet_id, closed_at) with NULLS NOT DISTINCT
      // prevents inserting another shift while one is still open
      const { data: existing, error: checkError } = await supabaseAdmin
        .from('shifts')
        .select('id, status')
        .eq('tenant_id', tenantId)
        .eq('outlet_id', input.outletId)
        .eq('cashier_user_id', ctx.userId)
        .is('closed_at', null)
        .maybeSingle()

      if (existing) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: `Gagal buka shift — masih ada shift ${existing.status} yang belum ditutup`,
        })
      }

      // Insert new shift
      const { data: shift, error } = await supabaseAdmin
        .from('shifts')
        .insert({
          tenant_id: tenantId,
          outlet_id: input.outletId,
          device_id: input.deviceId || null,
          cashier_user_id: ctx.userId,
          opening_cash: input.openingCash,
          status: 'open',
          expected_cash: null,
          actual_cash: null,
          cashier_note: null,
          manager_note: null,
          closed_at: null,
          submitted_at: null,
          approved_by: null,
          approved_at: null,
        })
        .select()
        .single()

      if (error) {
        logger.error('Shift insert failed', {
          userId: ctx.userId,
          outletId: input.outletId,
          tenantId,
          supabaseError: error,
          code: error.code,
          message: error.message,
          details: error.details,
          hint: error.hint,
        })
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Gagal buka shift: ${error.message}`,
        })
      }

      return shift
    }),

  /**
   * Get current active shift for the authenticated cashier
   * Includes transaction counts
   */
  /** The store's one-tap opening cash amounts (migration 079), for the shift modal. */
  cashPresets: protectedProcedure.query(async ({ ctx }) => {
    const { data } = await supabaseAdmin.from('tenants').select('shift_cash_presets').eq('id', ctx.session.tenantId!).maybeSingle()
    return ((data as { shift_cash_presets?: number[] } | null)?.shift_cash_presets ?? [50_000, 100_000, 200_000, 500_000, 1_000_000])
  }),

  /** Changes those amounts: owners, admins and store managers (shift.approve). Sorted, without repeats. */
  setCashPresets: staffProcedure('shift.approve')
    .input(z.object({ presets: z.array(z.number().int().min(1_000).max(100_000_000)).min(1).max(8) }))
    .mutation(async ({ input, ctx }) => {
      const presets = [...new Set(input.presets)].sort((a, b) => a - b)
      const { error } = await supabaseAdmin.from('tenants').update({ shift_cash_presets: presets }).eq('id', ctx.session.tenantId!)
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `Failed to save the amounts: ${error.message}` })
      return presets
    }),

  /** The caller's own open shifts, one per outlet at most: the top bar's shift button shows whether one is open. */
  myOpen: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session.tenantId!
    const { data, error } = await supabaseAdmin
      .from('shifts')
      .select('id, outlet_id, opened_at, opening_cash')
      .eq('tenant_id', tenantId)
      .eq('cashier_user_id', ctx.userId)
      .eq('status', 'open')
      .order('opened_at', { ascending: false })
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `Failed to read shifts: ${error.message}` })
    return data ?? []
  }),

  getActive: protectedProcedure
    .input(z.object({ outletId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      const { data: shift, error } = await supabaseAdmin
        .from('shifts')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('outlet_id', input.outletId)
        .eq('cashier_user_id', ctx.userId)
        .eq('status', 'open')
        .single()

      if (error || !shift) {
        return null
      }

      // Get transaction counts for this shift
      const { count: totalTransactions } = await supabaseAdmin
        .from('transactions')
        .select('*', { count: 'exact', head: true })
        .eq('shift_id', shift.id)

      const { count: cashTransactions } = await supabaseAdmin
        .from('transactions')
        .select('*', { count: 'exact', head: true })
        .eq('shift_id', shift.id)
        .eq('payment_method', 'cash')

      return {
        ...shift,
        transaction_count: totalTransactions || 0,
        cash_transaction_count: cashTransactions || 0,
      }
    }),

  /**
   * Submit shift for approval
   * Calls submit_shift() DB function which computes expected cash
   * If difference = 0, auto-closes; otherwise status = pending_approval
   */
  submit: protectedProcedure
    .input(
      z.object({
        shiftId: z.string().uuid(),
        actualCash: z.number().min(0),
        cashierNote: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      // Verify shift belongs to user and tenant
      const { data: shift, error: fetchError } = await supabaseAdmin
        .from('shifts')
        .select('id, tenant_id, cashier_user_id, status')
        .eq('id', input.shiftId)
        .single()

      if (fetchError || !shift) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Shift not found' })
      }

      if (shift.tenant_id !== tenantId) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied' })
      }

      if (shift.cashier_user_id !== ctx.userId) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only the shift cashier can submit this shift',
        })
      }

      if (shift.status !== 'open') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Shift is not in open status',
        })
      }

      // Call DB function
      const { data: result, error: rpcError } = await supabaseAdmin.rpc(
        'submit_shift',
        {
          p_shift_id: input.shiftId,
          p_actual_cash: input.actualCash,
          p_cashier_note: input.cashierNote || null,
        },
      )

      if (rpcError) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to submit shift: ${rpcError.message}`,
        })
      }

      // Fetch updated shift
      const { data: updated } = await supabaseAdmin
        .from('shifts')
        .select('*')
        .eq('id', input.shiftId)
        .single()

      return updated
    }),

  /**
   * Approve or reject a submitted shift (admin/manager only)
   * Calls approve_shift() DB function
   */
  approve: staffProcedure('shift.approve')
    .input(
      z.object({
        shiftId: z.string().uuid(),
        action: z.enum(['approve', 'reject']),
        managerNote: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      // Verify shift exists and belongs to this tenant
      const { data: shift, error: fetchError } = await supabaseAdmin
        .from('shifts')
        .select('id, tenant_id, status')
        .eq('id', input.shiftId)
        .single()

      if (fetchError || !shift) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Shift not found' })
      }

      if (shift.tenant_id !== tenantId) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied' })
      }

      if (shift.status !== 'pending_approval') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Shift is not pending approval',
        })
      }

      // Call DB function
      const { data: result, error: rpcError } = await supabaseAdmin.rpc(
        'approve_shift',
        {
          p_shift_id: input.shiftId,
          p_approver_id: ctx.userId,
          p_manager_note: input.managerNote || null,
          p_action: input.action,
        },
      )

      if (rpcError) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to ${input.action} shift: ${rpcError.message}`,
        })
      }

      // Fetch updated shift
      const { data: updated } = await supabaseAdmin
        .from('shifts')
        .select('*')
        .eq('id', input.shiftId)
        .single()

      return updated
    }),

  /**
   * List shifts with optional filters
   * Returns shifts with cashier user info
   */
  list: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        status: z.enum(['open', 'pending_approval', 'closed', 'rejected']).optional(),
        limit: z.number().min(1).max(100).default(50),
        offset: z.number().min(0).default(0),
      }),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const outletIds = await getUserOutletIds(ctx.userId, tenantId)

      if (outletIds.length === 0 || (input.outletId && !outletIds.includes(input.outletId))) {
        return { shifts: [], total: 0 }
      }
      // Other cashiers' drawers (expected and counted cash) are for owners and managers; a cashier sees their own.
      const ownOnly = !(await canViewReports(ctx.userId, ctx.session))

      let query = supabaseAdmin
        .from('shifts')
        .select(
          `
          *,
          cashier:cashier_user_id (
            id,
            name,
            email
          )
        `,
          { count: 'exact' },
        )
        .eq('tenant_id', tenantId)
        .in('outlet_id', input.outletId ? [input.outletId] : outletIds)
        .order('opened_at', { ascending: false })
        .range(input.offset, input.offset + input.limit - 1)

      if (input.status) {
        query = query.eq('status', input.status)
      }
      if (ownOnly) {
        query = query.eq('cashier_user_id', ctx.userId)
      }

      const { data: shifts, error, count } = await query

      if (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to fetch shifts: ${error.message}`,
        })
      }

      return {
        shifts: shifts || [],
        total: count || 0,
      }
    }),

  /**
   * Get shift by ID with transaction details
   */
  getById: protectedProcedure
    .input(z.object({ shiftId: z.string().uuid() }))
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      const { data: shift, error } = await supabaseAdmin
        .from('shifts')
        .select(
          `
          *,
          cashier:cashier_user_id (
            id,
            name,
            email
          )
        `,
        )
        .eq('id', input.shiftId)
        .eq('tenant_id', tenantId)
        .single()

      if (error || !shift) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Shift not found' })
      }
      const outletIds = await getUserOutletIds(ctx.userId, tenantId)
      const ownShift = shift.cashier_user_id === ctx.userId
      if (!outletIds.includes(shift.outlet_id) || (!ownShift && !(await canViewReports(ctx.userId, ctx.session)))) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Shift not found' })
      }

      // Get transactions for this shift
      const { data: transactions } = await supabaseAdmin
        .from('transactions')
        .select('id, total_amount, payment_method, status, created_at')
        .eq('shift_id', input.shiftId)
        .order('created_at', { ascending: true })

      return {
        ...shift,
        transactions: transactions || [],
      }
    }),
})

export type ShiftsRouter = typeof shiftsRouter
