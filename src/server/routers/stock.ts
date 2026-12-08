import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure } from '../trpc'
import { container } from '@/infra/container'
import {
  assertOutletAccessible,
  assertProductsInTenant,
  getUserOutletIds,
  requirePermission,
} from '@/server/lib/tenant'

export const stockRouter = router({
  record: protectedProcedure
    .input(
      z.object({
        productId: z.string().uuid(),
        outletId: z.string().uuid(),
        stockIn: z.number().int().min(0),
        stockOut: z.number().int().min(0),
        /** 'receive' (goods in) or 'adjustment' (taken out by hand); kept on the stock movement (migration 075). */
        kind: z.enum(['receive', 'adjustment']).optional(),
        /** The reason or a note; required for an adjustment. */
        reason: z.string().trim().max(200).optional(),
        // Sent by older screens; the server works from the current level instead.
        stockDate: z.string().optional(),
        stockAwal: z.number().optional(),
        stockAkhir: z.number().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      await requirePermission(ctx.userId, tenantId, 'inventory.adjust', input.outletId)
      await assertProductsInTenant(tenantId, [input.productId])

      const useCase = container.adjustStockUseCase()
      const result = await useCase.execute({
        tenantId,
        productId: input.productId,
        outletId: input.outletId,
        stockIn: input.stockIn,
        stockOut: input.stockOut,
        userId: ctx.userId,
        kind: input.kind,
        reason: input.reason,
      })

      return { success: true, ...result }
    }),

  getLatest: protectedProcedure
    .input(
      z.object({
        productId: z.string().uuid(),
        outletId: z.string().uuid(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      await requirePermission(ctx.userId, tenantId, 'inventory.view', input.outletId)

      const useCase = container.listStockUseCase()
      return useCase.getLatest(input.outletId, input.productId)
    }),

  getInventoryList: protectedProcedure
    .input(
      z
        .object({
          outletId: z.string().uuid().optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      if (input?.outletId) {
        await assertOutletAccessible(ctx.userId, tenantId, input.outletId)
      }
      await requirePermission(ctx.userId, tenantId, 'inventory.view', input?.outletId)

      // Without an outlet, the levels of every outlet the caller may see, not the whole tenant's.
      const outletIds = input?.outletId ? [input.outletId] : await getUserOutletIds(ctx.userId, tenantId)
      const useCase = container.listStockUseCase()
      return useCase.getInventoryList(tenantId, outletIds)
    }),

  getMovements: protectedProcedure
    .input(
      z
        .object({
          outletId: z.string().uuid().optional(),
          productId: z.string().uuid().optional(),
          limit: z.number().min(1).max(200).default(50),
          offset: z.number().min(0).default(0),
          source: z.enum(['sales', 'warehouse']).optional(),
          search: z.string().trim().max(100).optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const outletIds = await getUserOutletIds(ctx.userId, tenantId)

      if (input?.outletId) {
        if (!outletIds.includes(input.outletId)) {
          throw new TRPCError({ code: 'FORBIDDEN', message: 'Access denied: outlet not accessible' })
        }
        await requirePermission(ctx.userId, tenantId, 'inventory.view', input.outletId)
      } else {
        await requirePermission(ctx.userId, tenantId, 'inventory.view')
      }

      // No outlets means nothing to show; never fall through to an unfiltered query.
      if (outletIds.length === 0) return { movements: [], total: 0 }

      const useCase = container.listStockUseCase()
      return useCase.getMovements({
        outletId: input?.outletId,
        productId: input?.productId,
        outletIds,
        limit: input?.limit,
        offset: input?.offset,
        source: input?.source,
        search: input?.search || undefined,
        tenantId,
      })
    }),
})
