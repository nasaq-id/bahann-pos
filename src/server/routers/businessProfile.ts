import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure, protectedProcedure, adminProcedure } from '../trpc'
import { storeDomain } from '@/lib/business/storeHosts'
import { SupabaseBusinessProfileRepository } from '@/infra/repositories/SupabaseBusinessProfileRepository'
import { BusinessProfile, BUSINESS_TYPE_DEFAULTS } from '@/domain/entities/BusinessProfile'
import { BusinessType, BUSINESS_TYPES } from '@/domain/catalog/value-objects/business-type'
import { StockBehavior } from '@/domain/catalog/value-objects/stock-behavior'
import { AppError } from '@/shared/exceptions/AppError'
import { createAuditLog } from '@/lib/audit'
import { OPTIONAL_MODULES } from '@/lib/business/modules'
import { supabaseAdmin } from '@/infra/supabase/server'
import { SupabaseSetupFactsRepository } from '@/infra/repositories/SupabaseSetupFactsRepository'
import { buildSetupGuide } from '@/domain/services/SetupGuide'

const profileRepo = new SupabaseBusinessProfileRepository()
const setupFacts = new SupabaseSetupFactsRepository()

const LOGO_BUCKET = 'tenant-logos'
const STORE_ICON_FILE = 'icon.png'
const LOGO_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const LOGO_MAX_BYTES = 512 * 1024

/** The object path of a logo in the tenant-logos bucket, from its public URL; null for anything else. */
function logoPath(url: string | null | undefined, tenantId: string): string | null {
  const marker = `/object/public/${LOGO_BUCKET}/`
  const i = url?.indexOf(marker) ?? -1
  if (!url || i < 0) return null
  const path = decodeURIComponent(url.slice(i + marker.length).split('?')[0])
  return path.startsWith(`${tenantId}/`) ? path : null
}

async function currentBranding(tenantId: string) {
  const { data, error } = await supabaseAdmin
    .from('tenants')
    .select('name, display_name, logo_url')
    .eq('id', tenantId)
    .maybeSingle()
  if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
  return {
    displayName: (data?.display_name as string | null) ?? null,
    logoUrl: (data?.logo_url as string | null) ?? null,
    /** The name printed on receipts: the display name, else the store's registered name. */
    storeName: (data?.display_name as string | null) || (data?.name as string | null) || null,
  }
}

export const businessProfileRouter = router({
  /**
   * Get current user's business profile
   */
  getMyProfile: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session?.tenantId
    if (tenantId) {
      return await profileRepo.findByTenantId(tenantId)
    }
    return await profileRepo.findByUserId(ctx.userId)
  }),

  /**
   * Setup business profile (first-time only)
   * Creates profile with defaults based on selected business type.
   */
  setup: adminProcedure
    .input(
      z.object({
        businessType: z.enum(BUSINESS_TYPES as [string, ...string[]]),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session?.tenantId
      // Check if profile already exists
      const existing = tenantId
        ? await profileRepo.findByTenantId(tenantId)
        : await profileRepo.findByUserId(ctx.userId)

      if (existing) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'A business profile already exists. Use update to change it.',
        })
      }

      const profile = BusinessProfile.createDefaults(
        ctx.userId,
        input.businessType as BusinessType,
        tenantId || undefined,
      )

      await profileRepo.save(profile)

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'CREATE',
        entityType: 'business_profile',
        entityId: profile.id,
        changes: {
          businessType: profile.businessType,
          enabledModules: profile.enabledModules,
        },
        metadata: { businessType: profile.businessType },
      })

      return profile
    }),

  /**
   * Update business type (admin only)
   * Re-computes default modules based on new type.
   */
  update: adminProcedure
    .input(
      z.object({
        businessType: z.enum(BUSINESS_TYPES as [string, ...string[]]),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session?.tenantId
      const existing = tenantId
        ? await profileRepo.findByTenantId(tenantId)
        : await profileRepo.findByUserId(ctx.userId)

      if (!existing) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Business profile not found. Complete the setup first.',
        })
      }

      // Changing the type replaces the module set, so refuse a change that would
      // leave the tenant's own data contradicting the new type — tracked products
      // under a business type that does not track stock — rather than silently
      // orphaning them behind a validation rule that now forbids the combination.
      const nextDefaults = BUSINESS_TYPE_DEFAULTS[input.businessType as BusinessType]

      if (nextDefaults.defaultStockBehavior !== StockBehavior.TRACKED) {
        const { supabaseAdmin } = await import('@/infra/supabase/server')
        const { count, error: countError } = await supabaseAdmin
          .from('products')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', tenantId!)
          .eq('stock_behavior', StockBehavior.TRACKED)

        if (countError) {
          throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: countError.message })
        }

        if ((count ?? 0) > 0) {
          throw new AppError(
            `${count} product(s) still track stock. Set them to untracked before switching to a business type that does not track stock.`,
            409,
          )
        }
      }

      const newProfile = BusinessProfile.createDefaults(
        ctx.userId,
        input.businessType as BusinessType,
        tenantId || undefined,
      )
      // Preserve the original ID and keep tenantId. Optional modules the tenant
      // switched on (e.g. workshop) are kept; the rest follow the new type.
      const keptOptional = existing.enabledModules.filter((m) => (OPTIONAL_MODULES as readonly string[]).includes(m))
      const updated = new BusinessProfile(
        existing.id,
        ctx.userId,
        newProfile.businessType,
        [...new Set([...newProfile.enabledModules, ...keptOptional])],
        existing.createdAt,
        existing.tenantId || tenantId || undefined,
      )

      await profileRepo.update(updated)

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'business_profile',
        entityId: existing.id,
        changes: {
          before: { businessType: existing.businessType },
          after: { businessType: updated.businessType },
        },
        metadata: { action: 'update_business_type' },
      })

      return updated
    }),

  /**
   * The name and logo for the login page on a store's own domain (migration 072); null on Laku POS's hosts or when no
   * store has the domain. Public: only what the store already shows to anyone who opens its domain.
   */
  storeBranding: publicProcedure.input(z.object({ host: z.string().max(253) })).query(async ({ input }) => {
    const domain = storeDomain(input.host)
    if (!domain) return null
    // Any host that is not Laku POS's own is a store domain; only one set on a store gives a name.
    const { data } = await supabaseAdmin
      .from('tenants')
      .select('id, name, display_name, logo_url')
      .eq('custom_domain', domain)
      .maybeSingle()
    if (!data) return null
    // The browser tab's icon: `<tenant id>/icon.png` in the logo bucket when the store has one (a transparent mark
    // cut close, so it reads at 16 px), else the logo.
    const { data: files } = await supabaseAdmin.storage
      .from(LOGO_BUCKET)
      .list(data.id as string, { search: STORE_ICON_FILE, limit: 1 })
    // The file's time in the URL, so a browser that cached the old icon fetches a replaced one.
    const icon = files?.find((f) => f.name === STORE_ICON_FILE)
    const iconUrl = icon
      ? `${supabaseAdmin.storage.from(LOGO_BUCKET).getPublicUrl(`${data.id}/${STORE_ICON_FILE}`).data.publicUrl}?v=${
          Date.parse(icon.updated_at ?? '') || 0
        }`
      : null
    return {
      name: (data.display_name as string | null) || (data.name as string),
      logoUrl: (data.logo_url as string | null) ?? null,
      iconUrl,
    }
  }),

  /** The store's name and logo for the sidebar (migration 071); null fields mean the Laku POS ones. */
  branding: protectedProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session?.tenantId
    if (!tenantId) return { displayName: null, logoUrl: null, storeName: null }
    return currentBranding(tenantId)
  }),

  /**
   * The owner's setup guide (src/domain/services/SetupGuide.ts): which phase the store is in and the
   * next thing to do, read from what the store has. Owner or admin; cashiers do not set a store up.
   */
  setupGuide: adminProcedure.query(async ({ ctx }) => {
    const tenantId = ctx.session?.tenantId
    if (!tenantId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'No store in this session.' })
    const profile = await profileRepo.findByTenantId(tenantId)
    const modules = profile?.enabledModules ?? []
    const workshop = modules.includes('workshop')
    const facts = await setupFacts.read(tenantId, { workshop })
    return buildSetupGuide(facts, { inventory: modules.includes('inventory'), workshop })
  }),

  /** The name shown in the sidebar; empty goes back to "Laku POS". Owner or admin. */
  setDisplayName: adminProcedure
    .input(z.object({ displayName: z.string().trim().max(40) }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session?.tenantId
      if (!tenantId)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Business profile not found. Complete the setup first.' })
      const before = await currentBranding(tenantId)
      const displayName = input.displayName || null
      const { error } = await supabaseAdmin.from('tenants').update({ display_name: displayName }).eq('id', tenantId)
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'tenant',
        entityId: tenantId,
        changes: { before: { displayName: before.displayName }, after: { displayName } },
        metadata: { action: 'set_display_name' },
      })
      return { displayName }
    }),

  /** Uploads the sidebar logo (PNG, JPEG or WebP, up to 512 KB) and replaces the previous one. Owner or admin. */
  uploadLogo: adminProcedure
    .input(z.object({ base64: z.string().max(800_000), mimeType: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session?.tenantId
      if (!tenantId)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Business profile not found. Complete the setup first.' })
      const extension = LOGO_TYPES[input.mimeType]
      if (!extension) throw new TRPCError({ code: 'BAD_REQUEST', message: 'LOGO_TYPE' })
      const buffer = Buffer.from(input.base64.replace(/^data:[^,]*,/, ''), 'base64')
      if (buffer.length === 0 || buffer.length > LOGO_MAX_BYTES)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'LOGO_SIZE' })

      const before = await currentBranding(tenantId)
      const path = `${tenantId}/${Date.now()}.${extension}`
      const { error: uploadError } = await supabaseAdmin.storage
        .from(LOGO_BUCKET)
        .upload(path, buffer, { contentType: input.mimeType, upsert: false })
      if (uploadError) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: uploadError.message })
      const logoUrl = supabaseAdmin.storage.from(LOGO_BUCKET).getPublicUrl(path).data.publicUrl
      const { error } = await supabaseAdmin.from('tenants').update({ logo_url: logoUrl }).eq('id', tenantId)
      if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
      const old = logoPath(before.logoUrl, tenantId)
      if (old) await supabaseAdmin.storage.from(LOGO_BUCKET).remove([old])
      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'tenant',
        entityId: tenantId,
        changes: { before: { logoUrl: before.logoUrl }, after: { logoUrl } },
        metadata: { action: 'upload_logo', bytes: buffer.length },
      })
      return { logoUrl }
    }),

  /** Back to the Laku POS logo. Owner or admin. */
  removeLogo: adminProcedure.mutation(async ({ ctx }) => {
    const tenantId = ctx.session?.tenantId
    if (!tenantId)
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Business profile not found. Complete the setup first.' })
    const before = await currentBranding(tenantId)
    const { error } = await supabaseAdmin.from('tenants').update({ logo_url: null }).eq('id', tenantId)
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    const old = logoPath(before.logoUrl, tenantId)
    if (old) await supabaseAdmin.storage.from(LOGO_BUCKET).remove([old])
    await createAuditLog({
      userId: ctx.userId!,
      userEmail: ctx.session?.email || 'unknown',
      action: 'UPDATE',
      entityType: 'tenant',
      entityId: tenantId,
      changes: { before: { logoUrl: before.logoUrl }, after: { logoUrl: null } },
      metadata: { action: 'remove_logo' },
    })
    return { logoUrl: null }
  }),

  /**
   * Whether cashiers' voids, refunds and exchanges wait for a manager's PIN (true, the default) or run at once with
   * a notice to the owner (false; migration 070). The voids' same-day rule and every record stay either way.
   */
  setCorrectionApproval: adminProcedure.input(z.object({ required: z.boolean() })).mutation(async ({ input, ctx }) => {
    const tenantId = ctx.session?.tenantId
    if (!tenantId)
      throw new TRPCError({ code: 'NOT_FOUND', message: 'Business profile not found. Complete the setup first.' })
    const { data: before } = await supabaseAdmin
      .from('tenants')
      .select('corrections_need_approval')
      .eq('id', tenantId)
      .maybeSingle()
    const { error } = await supabaseAdmin
      .from('tenants')
      .update({ corrections_need_approval: input.required })
      .eq('id', tenantId)
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    await createAuditLog({
      userId: ctx.userId!,
      userEmail: ctx.session?.email || 'unknown',
      action: 'UPDATE',
      entityType: 'tenant',
      entityId: tenantId,
      changes: {
        before: { correctionsNeedApproval: before?.corrections_need_approval ?? true },
        after: { correctionsNeedApproval: input.required },
      },
      metadata: { action: 'set_correction_approval' },
    })
    return { required: input.required }
  }),

  /**
   * Switch an optional module (e.g. the workshop module) on or off for the tenant.
   * Turning one off hides its screens; its data stays.
   */
  setOptionalModule: adminProcedure
    .input(z.object({ module: z.enum(OPTIONAL_MODULES), enabled: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const tenantId = ctx.session?.tenantId
      const existing = tenantId
        ? await profileRepo.findByTenantId(tenantId)
        : await profileRepo.findByUserId(ctx.userId!)
      if (!existing) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Business profile not found. Complete the setup first.' })
      }

      const modules = existing.enabledModules.filter((m) => m !== input.module)
      if (input.enabled) modules.push(input.module)
      const updated = new BusinessProfile(
        existing.id,
        existing.userId,
        existing.businessType,
        modules,
        existing.createdAt,
        existing.tenantId,
      )
      await profileRepo.update(updated)

      await createAuditLog({
        userId: ctx.userId!,
        userEmail: ctx.session?.email || 'unknown',
        action: 'UPDATE',
        entityType: 'business_profile',
        entityId: existing.id,
        changes: { before: { enabledModules: existing.enabledModules }, after: { enabledModules: modules } },
        metadata: { action: input.enabled ? 'enable_module' : 'disable_module', module: input.module },
      })

      return updated
    }),
})
