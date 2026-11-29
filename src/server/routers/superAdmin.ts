import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, superAdminProcedure } from '../trpc'
import { container } from '@/infra/container'
import { createAuditLog } from '@/lib/audit'
import { AppError } from '@/shared/exceptions/AppError'

const optionalTextSetting = (max: number) => z.string().trim().max(max)
const optionalUrlSetting = (max: number) => z.union([z.literal(''), z.string().trim().url().max(max)])
const optionalPhoneSetting = (max: number) =>
  z.string().trim().max(max).regex(/^[0-9+\-\s()]*$/, 'Format nomor tidak valid')

const platformSettingsSchema = z.object({
  solana_wallet_address: optionalTextSetting(120),
  solana_rpc_url: optionalUrlSetting(500),
  bank_name: optionalTextSetting(120),
  bank_account: z.string().trim().max(64).regex(/^[0-9\s-]*$/, 'Nomor rekening tidak valid'),
  bank_holder: optionalTextSetting(120),
  support_wa: optionalPhoneSetting(32),
  qris_image_url: optionalUrlSetting(1000),
}).strict()

export const superAdminRouter = router({
  globalStats: superAdminProcedure.query(async () => {
    const platformUseCase = container.platformUseCase()
    return platformUseCase.getGlobalStats()
  }),

  listTenants: superAdminProcedure
    .input(z.object({
      search: z.string().optional(),
      plan: z.string().optional(),
      suspended: z.boolean().optional(),
      limit: z.number().default(50),
      offset: z.number().default(0),
    }).optional())
    .query(async ({ input }) => {
      const platformUseCase = container.platformUseCase()
      return platformUseCase.listTenants({
        search: input?.search,
        plan: input?.plan,
        suspended: input?.suspended,
        limit: input?.limit ?? 50,
        offset: input?.offset ?? 0,
      })
    }),

  getTenantDetail: superAdminProcedure
    .input(z.object({ tenantId: z.string().uuid() }))
    .query(async ({ input }) => {
      const platformUseCase = container.platformUseCase()
      return platformUseCase.getTenantDetail(input.tenantId)
    }),

  suspendTenant: superAdminProcedure
    .input(z.object({
      tenantId: z.string().uuid(),
      suspend: z.boolean(),
      reason: z.string().max(500).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const platformUseCase = container.platformUseCase()

      const tenant = await platformUseCase.getTenantDetail(input.tenantId)

      await platformUseCase.suspendTenant(input.tenantId, input.suspend)

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: input.suspend ? 'SUSPEND' : 'ACTIVATE',
        entityType: 'tenant',
        entityId: input.tenantId,
        changes: {
          before: { is_suspended: tenant.is_suspended },
          after: { is_suspended: input.suspend },
        },
        metadata: { tenantEmail: tenant.email, reason: input.reason },
      })

      return { success: true }
    }),

  /** Marks a store as still trying the app (its test data may then be cleared), or takes the mark off. */
  setTrialStore: superAdminProcedure
    .input(z.object({ tenantId: z.string().uuid(), trialStore: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const { supabaseAdmin } = await import('@/infra/supabase/server')
      const { data, error } = await supabaseAdmin
        .from('tenants')
        .update({ trial_store: input.trialStore })
        .eq('owner_user_id', input.tenantId)
        .select('id')
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      if (!data?.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'Tenant not found' })
      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'tenant',
        entityId: input.tenantId,
        changes: { after: { trial_store: input.trialStore } },
      })
      return { success: true }
    }),

  /**
   * Clears a trial store's operational data in one database transaction (pos_reset_trial_tenant): sales, history,
   * payments, refunds, stock, shifts, service notes, stamps, vouchers, expenses. Users, outlets, products,
   * customers and settings stay. Refused unless the store is marked trial; the owner's email must be typed.
   */
  resetTrialStore: superAdminProcedure
    .input(z.object({ tenantId: z.string().uuid(), confirmEmail: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const tenant = await container.platformUseCase().getTenantDetail(input.tenantId)
      if (input.confirmEmail.trim().toLowerCase() !== tenant.email.toLowerCase()) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Type the owner email to confirm' })
      }
      const { supabaseAdmin } = await import('@/infra/supabase/server')
      const { data: store } = await supabaseAdmin.from('tenants').select('id').eq('owner_user_id', input.tenantId).maybeSingle()
      if (!store) throw new TRPCError({ code: 'NOT_FOUND', message: 'Tenant not found' })
      const { data: counts, error } = await supabaseAdmin.rpc('pos_reset_trial_tenant', { p_tenant_id: store.id })
      if (error) {
        throw new TRPCError({ code: error.message === 'TENANT_NOT_TRIAL' ? 'BAD_REQUEST' : 'INTERNAL_SERVER_ERROR', message: error.message })
      }
      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'DELETE',
        entityType: 'tenant',
        entityId: input.tenantId,
        changes: { reset: counts },
        metadata: { tenantEmail: tenant.email, trialReset: true },
      })
      return { success: true, counts: counts as Record<string, number> }
    }),

  /**
   * The latest reconciliation of each tenant (migration 068): differences between the sales and what was built
   * from them (daily sales, stock, payments, history, refunds). Tenants with differences first.
   */
  reconciliation: superAdminProcedure.query(async () => {
    const { supabaseAdmin } = await import('@/infra/supabase/server')
    const { data, error } = await supabaseAdmin
      .from('reconciliation_runs')
      .select('tenant_id, run_at, issue_count, issues, tenant:tenants!reconciliation_runs_tenant_id_fkey(name)')
      .order('run_at', { ascending: false })
      .limit(500)
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    const latest = new Map<string, NonNullable<typeof data>[number]>()
    for (const run of data ?? []) if (!latest.has(run.tenant_id)) latest.set(run.tenant_id, run)
    return [...latest.values()]
      .map((r) => ({
        tenantId: r.tenant_id,
        tenantName: (r.tenant as unknown as { name: string } | null)?.name ?? r.tenant_id,
        runAt: r.run_at,
        issueCount: r.issue_count,
        issues: r.issues as { check: string; [key: string]: unknown }[],
      }))
      .sort((a, b) => b.issueCount - a.issueCount)
  }),

  /** Runs the reconciliation now for every tenant (it also runs nightly). */
  runReconciliation: superAdminProcedure.mutation(async ({ ctx }) => {
    const { supabaseAdmin } = await import('@/infra/supabase/server')
    const { data, error } = await supabaseAdmin.rpc('reconcile_all')
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    await createAuditLog({
      userId: ctx.userId,
      userEmail: ctx.session?.email || 'unknown',
      action: 'CREATE',
      entityType: 'reconciliation',
      entityId: 'all',
      changes: { result: data },
    })
    return data as { tenantsChecked: number; tenantsWithIssues: number }
  }),

  getGrowthChart: superAdminProcedure
    .input(z.object({ days: z.number().default(30) }).optional())
    .query(async ({ input }) => {
      const platformUseCase = container.platformUseCase()
      return platformUseCase.getGrowthChart(input?.days ?? 30)
    }),

  getSettings: superAdminProcedure.query(async () => {
    const platformUseCase = container.platformUseCase()
    return platformUseCase.getSettings()
  }),

  updateSettings: superAdminProcedure
    .input(platformSettingsSchema)
    .mutation(async ({ input, ctx }) => {
      const platformUseCase = container.platformUseCase()
      await platformUseCase.updateSettings(input, ctx.userId)

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'tenant',
        changes: input,
        metadata: { scope: 'platform_settings' },
      })

      return { success: true }
    }),

  uploadQris: superAdminProcedure
    .input(z.object({
      base64: z.string(),
      fileName: z.string(),
    }))
    .mutation(async ({ input, ctx }) => {
      try {
        const platformUseCase = container.platformUseCase()
        const url = await platformUseCase.uploadQris(input.base64, input.fileName, ctx.userId)
        return { url }
      } catch (error) {
        if (error instanceof AppError) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: error.message,
          })
        }
        throw error
      }
    }),

  /**
   * List all users across all tenants (superadmin only)
   */
  listAllUsers: superAdminProcedure
    .input(z.object({
      search: z.string().optional(),
      role: z.enum(['admin', 'super_admin', 'user', 'manager', 'owner']).optional(),
      limit: z.number().default(50),
      offset: z.number().default(0),
    }).optional())
    .query(async ({ input }) => {
      const { supabaseAdmin } = await import('@/infra/supabase/server')

      let query = supabaseAdmin
        .from('users')
        .select(`
          id, name, email, role, outlet_id, is_suspended, created_at,
          outlet:outlets!outlet_id(id, name, owner_id),
          owner:outlets!outlet_id(owner_id)
        `)
        .order('created_at', { ascending: false })
        .range(input?.offset ?? 0, (input?.offset ?? 0) + (input?.limit ?? 50) - 1)

      if (input?.search) {
        query = query.or(`name.ilike.%${input.search}%,email.ilike.%${input.search}%`)
      }
      if (input?.role) {
        query = query.eq('role', input.role)
      }

      const { data, error } = await query

      if (error) throw new Error(error.message)

      // Get total count
      let countQuery = supabaseAdmin
        .from('users')
        .select('*', { count: 'exact', head: true })

      if (input?.search) {
        countQuery = countQuery.or(`name.ilike.%${input.search}%,email.ilike.%${input.search}%`)
      }
      if (input?.role) {
        countQuery = countQuery.eq('role', input.role)
      }

      const { count } = await countQuery

      return {
        // `is_active` is not a column; activeness is the inverse of is_suspended.
        users: (data || []).map((u) => ({ ...u, is_active: !u.is_suspended })),
        total: count || 0,
      }
    }),

  /**
   * Update any user's role (superadmin only)
   */
  updateUserRole: superAdminProcedure
    .input(z.object({
      userId: z.string().uuid(),
      role: z.enum(['admin', 'super_admin', 'user', 'manager', 'owner']),
    }))
    .mutation(async ({ input, ctx }) => {
      const { supabaseAdmin } = await import('@/infra/supabase/server')

      // Get current user data
      const { data: currentUser, error: fetchError } = await supabaseAdmin
        .from('users')
        .select('id, name, email, role')
        .eq('id', input.userId)
        .single()

      if (fetchError || !currentUser) {
        throw new Error('User not found')
      }

      // Prevent self-demotion
      if (input.userId === ctx.userId && input.role !== 'super_admin') {
        throw new Error('Cannot change your own superadmin role')
      }

      // Update role
      const { error: updateError } = await supabaseAdmin
        .from('users')
        .update({ role: input.role })
        .eq('id', input.userId)

      if (updateError) throw new Error(updateError.message)

      // Audit log
      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'user',
        entityId: input.userId,
        changes: {
          before: { role: currentUser.role },
          after: { role: input.role },
        },
        metadata: { targetUser: currentUser.email },
      })

      return {
        success: true,
        message: `Role ${currentUser.name} diubah ke ${input.role}`,
      }
    }),
})
