/**
 * POS Devices Router
 * Handles device registration, status, and heartbeat for outlet binding
 */

import { z } from 'zod'
import { router, protectedProcedure, adminProcedure } from '../trpc'
import { supabaseAdmin } from '@/infra/supabase/server'
import { TRPCError } from '@trpc/server'
import { assertOutletAccessible } from '@/server/lib/tenant'

export const posDevicesRouter = router({
  /**
   * List all POS devices for the tenant
   * Includes outlet info
   */
  list: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        status: z.enum(['active', 'inactive', 'maintenance']).optional(),
      }).optional(),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      let query = supabaseAdmin
        .from('pos_devices')
        .select(`
          *,
          outlet:outlet_id (
            id,
            name
          )
        `)
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })

      if (input?.outletId) {
        query = query.eq('outlet_id', input.outletId)
      }

      if (input?.status) {
        query = query.eq('status', input.status)
      }

      const { data: devices, error } = await query

      if (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to fetch devices: ${error.message}`,
        })
      }

      return devices || []
    }),

  /**
   * Register a new POS device for an outlet
   * Validates outlet belongs to tenant
   */
  register: adminProcedure
    .input(
      z.object({
        outletId: z.string().uuid(),
        name: z.string().min(1),
        deviceCode: z.string().min(1),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      // Validate outlet belongs to tenant
      const { data: outlet, error: outletError } = await supabaseAdmin
        .from('outlets')
        .select('id')
        .eq('id', input.outletId)
        .eq('tenant_id', tenantId)
        .single()

      if (outletError || !outlet) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Outlet not found or does not belong to this tenant',
        })
      }

      // Check for duplicate device_code
      const { data: existing } = await supabaseAdmin
        .from('pos_devices')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('device_code', input.deviceCode)
        .single()

      if (existing) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'A device with this code already exists',
        })
      }

      const { data: device, error } = await supabaseAdmin
        .from('pos_devices')
        .insert({
          tenant_id: tenantId,
          outlet_id: input.outletId,
          name: input.name,
          device_code: input.deviceCode,
          status: 'active',
        })
        .select()
        .single()

      if (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to register device: ${error.message}`,
        })
      }

      return device
    }),

  /**
   * Update device status
   */
  updateStatus: adminProcedure
    .input(
      z.object({
        deviceId: z.string().uuid(),
        status: z.enum(['active', 'inactive', 'maintenance']),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      const { data: device, error: fetchError } = await supabaseAdmin
        .from('pos_devices')
        .select('id, tenant_id')
        .eq('id', input.deviceId)
        .single()

      if (fetchError || !device) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Device not found' })
      }

      if (device.tenant_id !== tenantId) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied' })
      }

      const { data: updated, error } = await supabaseAdmin
        .from('pos_devices')
        .update({ status: input.status, updated_at: new Date().toISOString() })
        .eq('id', input.deviceId)
        .select()
        .single()

      if (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to update device status: ${error.message}`,
        })
      }

      return updated
    }),

  /**
   * Update device heartbeat (last_seen_at)
   */
  heartbeat: protectedProcedure
    .input(z.object({ deviceId: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      const { data: device, error: fetchError } = await supabaseAdmin
        .from('pos_devices')
        .select('id, tenant_id')
        .eq('id', input.deviceId)
        .single()

      if (fetchError || !device) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Device not found' })
      }

      if (device.tenant_id !== tenantId) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied' })
      }

      const { data: updated, error } = await supabaseAdmin
        .from('pos_devices')
        .update({ last_seen_at: new Date().toISOString() })
        .eq('id', input.deviceId)
        .select()
        .single()

      if (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to update heartbeat: ${error.message}`,
        })
      }

      return updated
    }),

  /**
   * A device's report on its offline queues: sales and service-note operations waiting to be sent or refused by
   * the server. Sent by the sync manager each run; one row per device (device_sync_status).
   */
  reportSync: protectedProcedure
    .input(z.object({
      deviceKey: z.string().min(8).max(64),
      outletId: z.string().uuid().optional(),
      pendingSales: z.number().int().min(0).max(100000),
      failedSales: z.number().int().min(0).max(100000),
      pendingOps: z.number().int().min(0).max(100000),
      failedOps: z.number().int().min(0).max(100000),
      oldestPendingAt: z.string().datetime().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      if (input.outletId) await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      const { error } = await supabaseAdmin.from('device_sync_status').upsert({
        tenant_id: tenantId,
        device_key: input.deviceKey,
        user_id: ctx.userId,
        outlet_id: input.outletId ?? null,
        pending_sales: input.pendingSales,
        failed_sales: input.failedSales,
        pending_ops: input.pendingOps,
        failed_ops: input.failedOps,
        oldest_pending_at: input.oldestPendingAt ?? null,
        user_agent: (ctx.req?.headers.get('user-agent') ?? '').slice(0, 200) || null,
        last_seen_at: new Date().toISOString(),
      }, { onConflict: 'tenant_id,device_key' })
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      return { success: true }
    }),

  /** Devices of the tenant and what they last reported, most recently seen first (owner dashboard). */
  syncStatus: adminProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session!.tenantId!
    const { data, error } = await supabaseAdmin
      .from('device_sync_status')
      .select('device_key, pending_sales, failed_sales, pending_ops, failed_ops, oldest_pending_at, user_agent, last_seen_at, user:users!device_sync_status_user_id_fkey(name), outlet:outlets!device_sync_status_outlet_id_fkey(name)')
      .eq('tenant_id', tenantId)
      .order('last_seen_at', { ascending: false })
      .limit(50)
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    return (data ?? []).map((d) => ({
      deviceKey: d.device_key,
      userName: (d.user as unknown as { name: string } | null)?.name ?? null,
      outletName: (d.outlet as unknown as { name: string } | null)?.name ?? null,
      pendingSales: d.pending_sales,
      failedSales: d.failed_sales,
      pendingOps: d.pending_ops,
      failedOps: d.failed_ops,
      oldestPendingAt: d.oldest_pending_at,
      userAgent: d.user_agent,
      lastSeenAt: d.last_seen_at,
    }))
  }),

  /**
   * Delete a POS device
   */
  delete: adminProcedure
    .input(z.object({ deviceId: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      const { data: device, error: fetchError } = await supabaseAdmin
        .from('pos_devices')
        .select('id, tenant_id')
        .eq('id', input.deviceId)
        .single()

      if (fetchError || !device) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Device not found' })
      }

      if (device.tenant_id !== tenantId) {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied' })
      }

      const { error } = await supabaseAdmin
        .from('pos_devices')
        .delete()
        .eq('id', input.deviceId)

      if (error) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to delete device: ${error.message}`,
        })
      }

      return { success: true }
    }),
})

export type PosDevicesRouter = typeof posDevicesRouter
