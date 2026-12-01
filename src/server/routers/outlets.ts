import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure, adminProcedure } from '../trpc'
import { container } from '@/infra/container'
import { createAuditLog } from '@/lib/audit'
import { supabaseAdmin } from '@/infra/supabase/server'
import { assertOutletAccessible, getUserOutletIds } from '@/server/lib/tenant'

export const outletsRouter = router({
  getAll: protectedProcedure
    .input(
      z.object({
        search: z.string().optional(),
        page: z.number().min(1).default(1),
        limit: z.number().min(1).max(100).default(50),
      }).optional()
    )
    .query(async ({ input, ctx }) => {
      const page = input?.page ?? 1
      const limit = input?.limit ?? 50
      const tenantId = ctx.session.tenantId!
      const allowedOutletIds = await getUserOutletIds(ctx.userId, tenantId)

      if (allowedOutletIds.length === 0) {
        return {
          outlets: [],
          pagination: {
            page,
            limit,
            total: 0,
            totalPages: 0,
          },
        }
      }

      const offset = (page - 1) * limit
      let query = supabaseAdmin
        .from('outlets')
        .select('*', { count: 'exact' })
        .eq('tenant_id', tenantId)
        .in('id', allowedOutletIds)
        .order('name', { ascending: true })
        .range(offset, offset + limit - 1)

      if (input?.search) {
        query = query.or(`name.ilike.%${input.search}%,address.ilike.%${input.search}%`)
      }

      const { data, error, count } = await query

      if (error) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      }

      return {
        outlets: data ?? [],
        pagination: {
          page,
          limit,
          total: count ?? 0,
          totalPages: Math.ceil((count ?? 0) / limit),
        },
      }
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const tenantId = ctx.session.tenantId!
      await assertOutletAccessible(ctx.userId, tenantId, input.id)
      const uc = container.outletUseCase()
      try {
        return await uc.getById(input.id, tenantId)
      } catch {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Outlet tidak ditemukan' })
      }
    }),

  create: adminProcedure
    // The address is printed at the top of the receipt.
    .input(z.object({ name: z.string().min(1), address: z.string().max(300).optional() }))
    .mutation(async ({ input, ctx }) => {
      const uc = container.outletUseCase()
      const { SupabaseUserManagementRepository } = await import('@/infra/repositories/SupabaseUserManagementRepository')
      const userRepo = new SupabaseUserManagementRepository()
      const plan = await userRepo.getPlan(ctx.userId)
      const tenantId = ctx.session.tenantId!

      let data
      try {
        data = await uc.create(input.name, ctx.userId, tenantId, plan, input.address)
      } catch (e) {
        const msg = (e as Error).message
        if (msg.includes('Plan')) throw new TRPCError({ code: 'FORBIDDEN', message: msg })
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: msg })
      }

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'CREATE',
        entityType: 'outlet',
        entityId: data.id,
        changes: { created: input },
        metadata: { name: input.name },
      })

      return data
    }),

  update: adminProcedure
    .input(z.object({ id: z.string().uuid(), name: z.string().min(1), address: z.string().max(300).optional() }))
    .mutation(async ({ input, ctx }) => {
      const uc = container.outletUseCase()
      const tenantId = ctx.session.tenantId!
      let oldData
      try {
        oldData = await uc.getById(input.id, tenantId)
      } catch {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: resource belongs to a different tenant' })
      }

      let data
      try {
        data = await uc.update(input.id, input.name, tenantId, input.address)
      } catch (e) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: (e as Error).message })
      }

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'outlet',
        entityId: input.id,
        changes: { before: oldData, after: { name: input.name, address: input.address } },
        metadata: { name: input.name },
      })

      return data
    }),

  delete: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ input, ctx }) => {
      const uc = container.outletUseCase()
      const tenantId = ctx.session.tenantId!
      let outletData
      try {
        outletData = await uc.delete(input.id, tenantId)
      } catch {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: resource belongs to a different tenant' })
      }

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'DELETE',
        entityType: 'outlet',
        entityId: input.id,
        changes: { deleted: outletData },
        metadata: { name: outletData?.name },
      })

      return { success: true }
    }),
})
