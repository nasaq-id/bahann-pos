import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure } from '../trpc'
import { getUserOutletIds, hasStaffPermission } from '@/server/lib/tenant'
import { supabaseAdmin } from '@/infra/supabase/server'
import { businessDate } from '@/lib/business/timezone'
import { rupiahAmount } from '@/shared/schemas/money'

// The page draws each category's icon itself (lucide-react).
const EXPENSE_CATEGORIES = [
  { value: 'listrik', label: 'Listrik' },
  { value: 'air', label: 'Air' },
  { value: 'gaji', label: 'Gaji Karyawan' },
  { value: 'belanja_bahan', label: 'Belanja Bahan' },
  { value: 'perbaikan', label: 'Perbaikan' },
  { value: 'transport', label: 'Transport' },
  { value: 'sewa', label: 'Sewa' },
  { value: 'lainnya', label: 'Lainnya' },
] as const

const categoryValues = EXPENSE_CATEGORIES.map((c) => c.value) as [
  (typeof EXPENSE_CATEGORIES)[number]['value'],
  ...(typeof EXPENSE_CATEGORIES)[number]['value'][],
]

/** The outlets the caller may see; a requested outlet must be one of them. */
async function scopedOutletIds(userId: string, tenantId: string, outletId?: string): Promise<string[]> {
  const allowed = await getUserOutletIds(userId, tenantId)
  if (!outletId) return allowed
  if (!allowed.includes(outletId)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Outlet not accessible' })
  }
  return [outletId]
}

export const expensesRouter = router({
  /**
   * Get expense categories
   */
  getCategories: protectedProcedure.query(() => {
    return EXPENSE_CATEGORIES
  }),

  /**
   * Create new expense
   */
  create: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid(),
        category: z.enum(categoryValues),
        description: z.string().min(1),
        amount: rupiahAmount().min(1),
        receiptUrl: z.string().optional(),
        expenseDate: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      await scopedOutletIds(ctx.userId, tenantId, input.outletId)

      const { data, error } = await supabaseAdmin
        .from('operational_expenses')
        .insert({
          tenant_id: tenantId,
          outlet_id: input.outletId,
          user_id: ctx.userId,
          category: input.category,
          description: input.description,
          amount: input.amount,
          receipt_url: input.receiptUrl || null,
          expense_date: input.expenseDate || businessDate(),
        })
        .select()
        .single()

      if (error) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      }

      return { success: true, expense: data }
    }),

  /**
   * List expenses with filters
   */
  list: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        startDate: z.string().optional(),
        endDate: z.string().optional(),
        category: z.string().optional(),
        limit: z.number().default(50),
        offset: z.number().default(0),
      }),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!

      const outletIds = await scopedOutletIds(ctx.userId, tenantId, input.outletId)

      let query = supabaseAdmin
        .from('operational_expenses')
        .select(
          `
          *,
          user:users!user_id(id, name, email),
          outlet:outlets!outlet_id(id, name)
        `,
        )
        .eq('tenant_id', tenantId)
        .in('outlet_id', outletIds)
        .order('created_at', { ascending: false })
        .range(input.offset, input.offset + input.limit - 1)

      if (input.startDate) {
        query = query.gte('expense_date', input.startDate)
      }
      if (input.endDate) {
        query = query.lte('expense_date', input.endDate)
      }
      if (input.category) {
        query = query.eq('category', input.category)
      }

      const { data, error } = await query

      if (error) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      }

      return { expenses: data || [] }
    }),

  /**
   * Get daily summary for an outlet
   */
  getDailySummary: protectedProcedure
    .input(
      z.object({
        outletId: z.string().uuid().optional(),
        date: z.string().optional(),
      }),
    )
    .query(async ({ input, ctx }) => {
      const tenantId = ctx.session.tenantId!
      const targetDate = input.date || businessDate()

      const outletIds = await scopedOutletIds(ctx.userId, tenantId, input.outletId)

      // Get expenses for the day
      const { data: expenses, error } = await supabaseAdmin
        .from('operational_expenses')
        .select(
          `
          *,
          user:users!user_id(id, name),
          outlet:outlets!outlet_id(id, name)
        `,
        )
        .eq('tenant_id', tenantId)
        .in('outlet_id', outletIds)
        .eq('expense_date', targetDate)
        .eq('is_voided', false)
        .order('created_at', { ascending: false })

      if (error) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      }

      // Calculate summary
      const totalExpenses = (expenses || []).reduce((sum, e) => sum + Number(e.amount), 0)

      // Group by category
      const byCategory = Object.entries(
        (expenses || []).reduce(
          (acc, e) => {
            acc[e.category] = (acc[e.category] || 0) + Number(e.amount)
            return acc
          },
          {} as Record<string, number>,
        ),
      )
        .map(([category, total]) => ({
          category,
          total: total as number,
          count: (expenses || []).filter((e) => e.category === category).length,
        }))
        .sort((a, b) => b.total - a.total)

      return {
        totalExpenses,
        byCategory,
        expenses: expenses || [],
        date: targetDate,
      }
    }),

  /**
   * Void an expense (admin only)
   */
  void: protectedProcedure
    .input(
      z.object({
        expenseId: z.string().uuid(),
        reason: z.string().optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      // Voiding cash out is for whoever approves the drawer: owners, admins and store managers (shift.approve).
      if (!(await hasStaffPermission(ctx.userId, ctx.session, 'shift.approve'))) {
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Hanya pemilik atau kepala toko yang bisa membatalkan pengeluaran',
        })
      }

      const { data, error } = await supabaseAdmin
        .from('operational_expenses')
        .update({
          is_voided: true,
          voided_by: ctx.userId,
          voided_at: new Date().toISOString(),
          void_reason: input.reason || null,
        })
        .eq('id', input.expenseId)
        .eq('tenant_id', ctx.session.tenantId!)
        .select()
        .maybeSingle()

      if (error) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      }
      if (!data) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Expense not found' })
      }

      return { success: true, expense: data }
    }),
})
