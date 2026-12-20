import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, superAdminProcedure } from '../trpc'
import { container } from '@/infra/container'
import { createAuditLog, retryFailedAuditLogs } from '@/lib/audit'
import { AppError } from '@/shared/exceptions/AppError'
import { normalizeDomain, storeDomain } from '@/lib/business/storeHosts'
import { listPaymentMethodSwitches, setPaymentMethodSwitch } from '@/server/lib/paymentMethodSwitches'
import {
  attachDomain,
  detachDomain,
  domainStatus,
  recommendedRecords,
  vercelAutomation,
} from '@/server/lib/storeDomains'

const optionalTextSetting = (max: number) => z.string().trim().max(max)
const optionalUrlSetting = (max: number) => z.union([z.literal(''), z.string().trim().url().max(max)])
const optionalPhoneSetting = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[0-9+\-\s()]*$/, 'Format nomor tidak valid')

const platformSettingsSchema = z
  .object({
    solana_wallet_address: optionalTextSetting(120),
    solana_rpc_url: optionalUrlSetting(500),
    bank_name: optionalTextSetting(120),
    bank_account: z
      .string()
      .trim()
      .max(64)
      .regex(/^[0-9\s-]*$/, 'Nomor rekening tidak valid'),
    bank_holder: optionalTextSetting(120),
    support_wa: optionalPhoneSetting(32),
    qris_image_url: optionalUrlSetting(1000),
  })
  .strict()

/** The tenants.id of the store whose owner is this user (the superadmin tenant page passes the owner's id). */
async function storeIdOfOwner(ownerUserId: string): Promise<string> {
  const { supabaseAdmin } = await import('@/infra/supabase/server')
  const { data, error } = await supabaseAdmin
    .from('tenants')
    .select('id')
    .eq('owner_user_id', ownerUserId)
    .maybeSingle()
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  if (!data) throw new TRPCError({ code: 'NOT_FOUND', message: 'Tenant not found' })
  return data.id as string
}

export const superAdminRouter = router({
  globalStats: superAdminProcedure.query(async () => {
    const platformUseCase = container.platformUseCase()
    return platformUseCase.getGlobalStats()
  }),

  listTenants: superAdminProcedure
    .input(
      z
        .object({
          search: z.string().optional(),
          plan: z.string().optional(),
          suspended: z.boolean().optional(),
          limit: z.number().default(50),
          offset: z.number().default(0),
        })
        .optional(),
    )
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

  getTenantDetail: superAdminProcedure.input(z.object({ tenantId: z.string().uuid() })).query(async ({ input }) => {
    const platformUseCase = container.platformUseCase()
    return platformUseCase.getTenantDetail(input.tenantId)
  }),

  suspendTenant: superAdminProcedure
    .input(
      z.object({
        tenantId: z.string().uuid(),
        suspend: z.boolean(),
        reason: z.string().max(500).optional(),
      }),
    )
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
  /**
   * A store's own domain (tenants.custom_domain, migration 072): the domain, the DNS records to set at its registrar,
   * and whether the public internet already reaches Laku POS through it. tenantId is the owner's user id, as on
   * this page.
   */
  storeDomain: superAdminProcedure.input(z.object({ tenantId: z.string().uuid() })).query(async ({ input }) => {
    const { supabaseAdmin } = await import('@/infra/supabase/server')
    const { data, error } = await supabaseAdmin
      .from('tenants')
      .select('custom_domain, store_home_enabled')
      .eq('owner_user_id', input.tenantId)
      .maybeSingle()
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    const domain = (data?.custom_domain as string | null) ?? null
    const homeEnabled = !!data?.store_home_enabled
    if (!domain) return { domain: null, homeEnabled, automation: vercelAutomation(), records: [], status: null }
    const [records, status] = await Promise.all([recommendedRecords(domain), domainStatus(domain)])
    return { domain, homeEnabled, automation: vercelAutomation(), records, status }
  }),

  /** Sets (attaching it to the Vercel project when the server has a token) or clears a store's own domain. */
  setStoreDomain: superAdminProcedure
    .input(z.object({ tenantId: z.string().uuid(), domain: z.string().max(253).nullable() }))
    .mutation(async ({ input, ctx }) => {
      const { supabaseAdmin } = await import('@/infra/supabase/server')
      const { data: tenant, error: readError } = await supabaseAdmin
        .from('tenants')
        .select('id, custom_domain')
        .eq('owner_user_id', input.tenantId)
        .maybeSingle()
      if (readError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: readError.message })
      if (!tenant) throw new TRPCError({ code: 'NOT_FOUND', message: 'Tenant not found' })
      const before = (tenant.custom_domain as string | null) ?? null

      const domain = input.domain ? normalizeDomain(input.domain) : null
      if (domain !== null) {
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(domain))
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'DOMAIN_FORMAT' })
        if (!storeDomain(domain)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'DOMAIN_PLATFORM' })
        const { data: taken } = await supabaseAdmin
          .from('tenants')
          .select('id')
          .eq('custom_domain', domain)
          .neq('id', tenant.id)
          .maybeSingle()
        if (taken) throw new TRPCError({ code: 'CONFLICT', message: 'DOMAIN_TAKEN' })
      }

      let attach: { attached: boolean; error?: string } = { attached: false }
      if (domain) {
        attach = await attachDomain(domain)
        if (attach.error) throw new TRPCError({ code: 'BAD_REQUEST', message: `VERCEL:${attach.error}` })
      }
      const { error } = await supabaseAdmin.from('tenants').update({ custom_domain: domain }).eq('id', tenant.id)
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      if (before && before !== domain) await detachDomain(before)

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'tenant',
        entityId: input.tenantId,
        changes: { before: { custom_domain: before }, after: { custom_domain: domain } },
        metadata: { action: 'set_store_domain', attachedToVercel: attach.attached },
      })
      return { domain, attachedToVercel: attach.attached }
    }),

  /**
   * Turns the store's home page (/beranda, migration 081) on or off at the root of its own domain. Off, the domain
   * opens the login page. Only once the store has agreed to the page.
   */
  setStoreHome: superAdminProcedure
    .input(z.object({ tenantId: z.string().uuid(), enabled: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const { supabaseAdmin } = await import('@/infra/supabase/server')
      const { data, error } = await supabaseAdmin
        .from('tenants')
        .update({ store_home_enabled: input.enabled })
        .eq('owner_user_id', input.tenantId)
        .select('id')
        .maybeSingle()
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      if (!data) throw new TRPCError({ code: 'NOT_FOUND', message: 'Tenant not found' })
      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'tenant',
        entityId: input.tenantId,
        changes: { after: { store_home_enabled: input.enabled } },
        metadata: { action: 'set_store_home' },
      })
      return { enabled: input.enabled }
    }),

  /** A store's payment methods with whether each is ready and switched on. tenantId is the owner's user id. */
  paymentMethodSwitches: superAdminProcedure
    .input(z.object({ tenantId: z.string().uuid() }))
    .query(async ({ input }) => listPaymentMethodSwitches(await storeIdOfOwner(input.tenantId))),

  /** Switches one of a store's payment methods on or off for it, with the same refusals as the owner's switch. */
  setPaymentMethodActive: superAdminProcedure
    .input(z.object({ tenantId: z.string().uuid(), code: z.string().min(1).max(50), active: z.boolean() }))
    .mutation(async ({ input, ctx }) =>
      setPaymentMethodSwitch({
        tenantId: await storeIdOfOwner(input.tenantId),
        code: input.code,
        active: input.active,
        actor: { userId: ctx.userId, email: ctx.session?.email || 'unknown' },
        via: 'superadmin',
      }),
    ),

  /** The store behind a domain, for the superadmin's preview of its home page at /beranda?toko=<domain>. */
  storeHomePreview: superAdminProcedure.input(z.object({ domain: z.string().max(253) })).query(async ({ input }) => {
    const { supabaseAdmin } = await import('@/infra/supabase/server')
    const domain = normalizeDomain(input.domain)
    const { data, error } = await supabaseAdmin
      .from('tenants')
      .select('name, display_name, logo_url, store_home_enabled')
      .eq('custom_domain', domain)
      .maybeSingle()
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    if (!data) return null
    return {
      domain,
      name: (data.display_name as string | null) || (data.name as string),
      logoUrl: (data.logo_url as string | null) ?? null,
      enabled: !!data.store_home_enabled,
    }
  }),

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
      const { data: store } = await supabaseAdmin
        .from('tenants')
        .select('id')
        .eq('owner_user_id', input.tenantId)
        .maybeSingle()
      if (!store) throw new TRPCError({ code: 'NOT_FOUND', message: 'Tenant not found' })
      const { data: counts, error } = await supabaseAdmin.rpc('pos_reset_trial_tenant', { p_tenant_id: store.id })
      if (error) {
        throw new TRPCError({
          code: error.message === 'TENANT_NOT_TRIAL' ? 'BAD_REQUEST' : 'INTERNAL_SERVER_ERROR',
          message: error.message,
        })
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

  /** Audit entries the database refused, waiting to be written again (migration 082). */
  auditFailures: superAdminProcedure.query(async () => {
    const { supabaseAdmin } = await import('@/infra/supabase/server')
    const { data, count, error } = await supabaseAdmin
      .from('audit_log_failures')
      .select('failed_at, error_message', { count: 'exact' })
      .is('written_at', null)
      .order('failed_at', { ascending: true })
      .limit(1)
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    return { waiting: count ?? 0, oldest: data?.[0]?.failed_at ?? null, lastError: data?.[0]?.error_message ?? null }
  }),

  /** Writes the waiting audit entries again now (it also runs nightly). */
  retryAuditFailures: superAdminProcedure.mutation(() => retryFailedAuditLogs()),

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

  updateSettings: superAdminProcedure.input(platformSettingsSchema).mutation(async ({ input, ctx }) => {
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
    .input(
      z.object({
        base64: z.string(),
        fileName: z.string(),
      }),
    )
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
    .input(
      z
        .object({
          search: z.string().optional(),
          role: z.enum(['admin', 'super_admin', 'user', 'manager', 'owner']).optional(),
          limit: z.number().default(50),
          offset: z.number().default(0),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      const { supabaseAdmin } = await import('@/infra/supabase/server')

      let query = supabaseAdmin
        .from('users')
        .select(
          `
          id, name, email, role, outlet_id, is_suspended, created_at,
          outlet:outlets!outlet_id(id, name, owner_id),
          owner:outlets!outlet_id(owner_id)
        `,
        )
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
      let countQuery = supabaseAdmin.from('users').select('*', { count: 'exact', head: true })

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
    .input(
      z.object({
        userId: z.string().uuid(),
        role: z.enum(['admin', 'super_admin', 'user', 'manager', 'owner']),
      }),
    )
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
