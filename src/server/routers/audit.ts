/**
 * Audit Logs Router
 * Handles viewing and filtering audit trail for compliance. Open to the owner and to roles granted audit.view
 * (store and area managers, auditors); cashiers do not have it.
 */

import { z } from 'zod'
import { protectedProcedure, router, staffProcedure } from '../trpc'
import { createAuditLog } from '@/lib/audit'
import { container } from '@/infra/container'
import { TRPCError } from '@trpc/server'

const auditProcedure = staffProcedure('audit.view')

export const auditRouter = router({
  /**
   * Get audit logs with filtering and pagination
   */
  getLogs: auditProcedure
    .input(
      z.object({
        userId: z.string().uuid().optional(),
        action: z.string().optional(),
        entityType: z.string().optional(),
        dateFrom: z.string().optional(),
        dateTo: z.string().optional(),
        searchQuery: z.string().optional(),
        limit: z.number().int().min(1).max(500).default(50),
        offset: z.number().int().min(0).default(0),
      }),
    )
    .query(async ({ input, ctx }) => {
      const uc = container.auditUseCase()
      const tenantUserIds = await uc.getTenantUserIds(
        ctx.userId,
        ctx.session.role,
        ctx.session.outletId,
        ctx.session.tenantId,
      )
      return uc.getLogs(tenantUserIds, input)
    }),

  /**
   * Get audit log by ID with full details
   */
  getById: auditProcedure.input(z.object({ id: z.string().uuid() })).query(async ({ input, ctx }) => {
    const uc = container.auditUseCase()
    const tenantUserIds = await uc.getTenantUserIds(
      ctx.userId,
      ctx.session.role,
      ctx.session.outletId,
      ctx.session.tenantId,
    )
    try {
      return await uc.getById(input.id, tenantUserIds)
    } catch {
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Audit log not found' })
    }
  }),

  /**
   * Get summary statistics for audit logs
   */
  getStats: auditProcedure
    .input(
      z
        .object({
          dateFrom: z.string().optional(),
          dateTo: z.string().optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      const uc = container.auditUseCase()
      const tenantUserIds = await uc.getTenantUserIds(
        ctx.userId,
        ctx.session.role,
        ctx.session.outletId,
        ctx.session.tenantId,
      )
      return uc.getStats(tenantUserIds, input)
    }),

  /**
   * Get distinct values for filters
   */
  getFilterOptions: auditProcedure.query(async ({ ctx }) => {
    const uc = container.auditUseCase()
    const tenantUserIds = await uc.getTenantUserIds(
      ctx.userId,
      ctx.session.role,
      ctx.session.outletId,
      ctx.session.tenantId,
    )
    return uc.getFilterOptions(tenantUserIds)
  }),

  /**
   * Records an export the browser made (Excel or PDF of products, sales, stock or reports): the file is built on
   * the device, so this is the only trace that the data left the app.
   */
  recordExport: protectedProcedure
    .input(
      z.object({
        kind: z.string().trim().min(1).max(60),
        format: z.enum(['xlsx', 'pdf']),
        rows: z.number().int().min(0).max(10_000_000),
        filters: z.array(z.string().max(200)).max(10).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session.email,
        action: 'EXPORT',
        entityType: 'export',
        metadata: { kind: input.kind, format: input.format, rows: input.rows, filters: input.filters ?? [] },
      })
      return { ok: true }
    }),
})
