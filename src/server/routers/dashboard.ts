import { createHash } from 'node:crypto'
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure } from '../trpc'
import { assertCanViewReports, canViewReports, getUserOutletIds } from '@/server/lib/tenant'
import { getLimits } from '@/lib/plans'
import { getRedisClient } from '@/lib/redis-upstash'
import { container } from '@/infra/container'
import { businessDate } from '@/lib/business/timezone'
import { loadDashboardOverview } from '@/infra/repositories/SupabaseDashboardOverview'
import type { Period } from '@/use-cases/dashboard/DashboardUseCase'

const DASHBOARD_CACHE_TTL = 120 // 2 minutes

/**
 * Keyed on the outlets actually read, resolved for the caller before the cache is
 * consulted: a cashier never gets an admin's all-outlet figures, and never fills
 * the admin's entry with their own.
 */
function dashKey(type: string, tenantId: string, outletIds: string[], suffix: string) {
  const scope = createHash('sha1')
    .update([...outletIds].sort().join(','))
    .digest('hex')
    .slice(0, 16)
  return `dash:${type}:${tenantId}:${scope}:${suffix}`
}

async function withCache<T>(key: string, ttl: number, fetcher: () => Promise<T>): Promise<T> {
  const redis = getRedisClient()
  if (redis) {
    try {
      const cached = await redis.get<string>(key)
      if (cached != null) return (typeof cached === 'string' ? JSON.parse(cached) : cached) as T
    } catch {
      /* cache miss — fall through */
    }
  }
  const result = await fetcher()
  if (redis) {
    try {
      await redis.setex(key, ttl, JSON.stringify(result))
    } catch {
      /* non-fatal */
    }
  }
  return result
}

/**
 * Resolve outlet IDs based on user's RBAC scope.
 * If specificOutletId provided, verify access.
 * Otherwise return all accessible outlets.
 */
async function resolveOutletIds(userId: string, tenantId: string, specificOutletId?: string): Promise<string[]> {
  if (specificOutletId) {
    // Verify user has access to this specific outlet
    const userOutlets = await getUserOutletIds(userId, tenantId)
    if (!userOutlets.includes(specificOutletId)) {
      throw new TRPCError({ code: 'FORBIDDEN', message: 'Outlet not accessible' })
    }
    return [specificOutletId]
  }
  // Return all outlets user can access (RBAC-aware)
  return getUserOutletIds(userId, tenantId)
}

/** A chosen span of business days, YYYY-MM-DD, both ends included; used instead of `days` when both are given. */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const span = { from: day.optional(), to: day.optional() }
function periodOf(input: { days?: number; from?: string; to?: string } | undefined, fallback?: number): Period {
  if (input?.from && input?.to) return { from: input.from, to: input.to }
  return input?.days ?? fallback
}
const periodKey = (p: Period) => (typeof p === 'object' ? `${p.from}..${p.to}` : `${p ?? 'all'}`)

/** What a cashier's counter asks for (a few best sellers, the last few sales); reports may ask for more. */
const COUNTER_LIMIT = 10
/** Every product sold in a period, as far as one database read goes. */
const TOP_PRODUCTS_ALL = 1000

export const dashboardRouter = router({
  /**
   * Everything the dashboard cards and charts show for the last `days` business days, with
   * the period before it for the change figures. Built from completed sales only.
   */
  getOverview: protectedProcedure
    .input(z.object({ outletId: z.string().uuid().optional(), days: z.number().int().min(1).max(90).default(7) }))
    .query(async ({ input, ctx }) => {
      await assertCanViewReports(ctx.userId, ctx.session)
      const tenantId = ctx.session.tenantId!
      const outletIds = await resolveOutletIds(ctx.userId, tenantId, input.outletId)
      const cacheKey = dashKey('overview', tenantId, outletIds, `${input.days}:${businessDate()}`)
      return withCache(cacheKey, 60, () => loadDashboardOverview(tenantId, outletIds, input.days))
    }),

  getStats: protectedProcedure
    .input(
      z
        .object({
          outletId: z.string().uuid().optional(),
          days: z.number().optional(),
          ...span,
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      await assertCanViewReports(ctx.userId, ctx.session)
      const tenantId = ctx.session.tenantId!
      const useCase = container.dashboardUseCase()
      const outletIds = await resolveOutletIds(ctx.userId, tenantId, input?.outletId)
      const period = periodOf(input)
      const cacheKey = dashKey('stats', tenantId, outletIds, periodKey(period))
      return withCache(cacheKey, DASHBOARD_CACHE_TTL, async () => {
        return useCase.getStats(outletIds, tenantId, period)
      })
    }),

  getSalesTrend: protectedProcedure
    .input(
      z
        .object({
          outletId: z.string().uuid().optional(),
          days: z.number().default(7),
          ...span,
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      await assertCanViewReports(ctx.userId, ctx.session)
      const period = periodOf(input, 7)
      const tenantId = ctx.session.tenantId!
      const useCase = container.dashboardUseCase()
      const outletIds = await resolveOutletIds(ctx.userId, tenantId, input?.outletId)
      const cacheKey = dashKey('trend', tenantId, outletIds, periodKey(period))
      return withCache(cacheKey, DASHBOARD_CACHE_TTL, async () => {
        return useCase.getSalesTrend(outletIds, period)
      })
    }),

  getTopProducts: protectedProcedure
    .input(
      z
        .object({
          outletId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(1000).default(5),
          days: z.number().default(7),
          ...span,
          /**
           * 'revenue' ranks by money taken (the sales report's "best sellers by revenue"), for those who see revenue;
           * anyone else always gets the ranking by quantity, as the cashier's quick picks use.
           */
          sortBy: z.enum(['quantity', 'revenue']).default('quantity'),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      const period = periodOf(input, 7)
      const asked = input?.limit || 5
      const reports = await canViewReports(ctx.userId, ctx.session)
      const limit = asked > COUNTER_LIMIT && !reports ? COUNTER_LIMIT : asked
      const byRevenue = reports && input?.sortBy === 'revenue'
      const tenantId = ctx.session.tenantId!
      const useCase = container.dashboardUseCase()
      const outletIds = await resolveOutletIds(ctx.userId, tenantId, input?.outletId)
      // get_top_products keeps the rows with the most units sold; ranking by revenue reads every product sold in the
      // period (up to 1000, the most the database hands out at once) and keeps the top ones by revenue.
      const fetched = byRevenue ? TOP_PRODUCTS_ALL : limit
      const cacheKey = dashKey('top', tenantId, outletIds, `${periodKey(period)}:${fetched}`)
      const rows = await withCache(cacheKey, DASHBOARD_CACHE_TTL, async () => {
        return useCase.getTopProducts(outletIds, period, fetched)
      })
      if (byRevenue) {
        return [...rows]
          .sort((a, b) => b.totalRevenue - a.totalRevenue || b.totalQuantity - a.totalQuantity)
          .slice(0, limit)
      }
      // The cashier's quick picks need only what sells; the store's revenue is for those who see reports.
      return reports ? rows : rows.map((row) => ({ ...row, totalRevenue: undefined }))
    }),

  getLowStock: protectedProcedure
    .input(
      z
        .object({
          outletId: z.string().uuid().optional(),
          threshold: z.number().default(10),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      const threshold = input?.threshold || 10
      const today = businessDate()
      const tenantId = ctx.session.tenantId!
      const useCase = container.dashboardUseCase()
      const outletIds = await resolveOutletIds(ctx.userId, tenantId, input?.outletId)
      const cacheKey = dashKey('low', tenantId, outletIds, `${threshold}:${today}`)
      return withCache(cacheKey, DASHBOARD_CACHE_TTL * 2, async () => {
        return useCase.getLowStock(outletIds, threshold)
      })
    }),

  getRecentTransactions: protectedProcedure
    .input(
      z
        .object({
          outletId: z.string().uuid().optional(),
          limit: z.number().int().min(1).max(500).default(10),
          days: z.number().optional(),
          ...span,
          /** Only these statuses, e.g. ['completed'] for a list of money taken; every status when left out. */
          statuses: z.array(z.enum(['pending', 'completed', 'voided', 'refunded'])).optional(),
        })
        .optional(),
    )
    .query(async ({ input, ctx }) => {
      const asked = input?.limit || 10
      const reports = await canViewReports(ctx.userId, ctx.session)
      const limit = asked > COUNTER_LIMIT && !reports ? COUNTER_LIMIT : asked
      // Without report rights, only the caller's own sales (the cashier screen reprints its recent receipts).
      const cashierId = reports ? undefined : ctx.userId
      const period = periodOf(input)
      const statuses = input?.statuses
      const tenantId = ctx.session.tenantId!
      const useCase = container.dashboardUseCase()
      const outletIds = await resolveOutletIds(ctx.userId, tenantId, input?.outletId)
      const cacheKey = dashKey(
        'recent',
        tenantId,
        outletIds,
        `${limit}:${periodKey(period)}:${statuses?.join(',') ?? 'any'}:${cashierId ?? 'all'}`,
      )
      return withCache(cacheKey, 30, async () => {
        return useCase.getRecentTransactions(outletIds, limit, period, statuses, cashierId)
      })
    }),

  exportReport: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        days: z.number().int().min(0).max(3660).default(30),
        ...span,
      }),
    )
    .query(async ({ input, ctx }) => {
      await assertCanViewReports(ctx.userId, ctx.session)
      const tenantId = ctx.session.tenantId!
      const outletIds = await resolveOutletIds(ctx.userId, tenantId, input.outletId)
      const plan = await container.userRepository().getPlan(ctx.userId)
      const useCase = container.dashboardUseCase()
      const result = await useCase.exportReport(outletIds, tenantId, plan, periodOf(input, 30))

      if (!result.allowed) {
        throw new TRPCError({ code: 'FORBIDDEN', message: result.message })
      }

      return { stats: result.stats, salesTrend: result.salesTrend, topProducts: result.topProducts }
    }),
})
