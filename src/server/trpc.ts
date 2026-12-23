import { initTRPC, TRPCError } from '@trpc/server'
import { FetchCreateContextFnOptions } from '@trpc/server/adapters/fetch'
import superjson from 'superjson'
import { verifyJWT, JWTPayload } from '@/lib/jwt'
import { parseAuthCookieFromHeader } from '@/lib/cookies'
import { logger } from '@/lib/logger'
import { isAccessTokenRevoked } from '@/server/lib/accessTokenRevocation'
import { getTenantId, hasStaffPermission, userHasPermission } from '@/server/lib/tenant'
import { appErrorToTrpcCode } from '@/server/lib/errors'
import { errorRef, INTERNAL_ERROR_PREFIX } from '@/server/lib/errorReport'
import { AppError } from '@/shared/exceptions/AppError'
import { DomainException } from '@/domain/errors/DomainException'
import { after } from 'next/server'
import { whatsappConfigured } from '@/server/lib/whatsappConfig'
import { parseImpersonationCookieFromHeader } from '@/lib/impersonation/sessionCookie'
import { getRequestContext, runWithRequestContext } from '@/lib/impersonation/requestContext'
import { createAuditLog } from '@/lib/audit'
import { activityEntry } from '@/server/lib/activityLog'
import { container } from '@/infra/container'

/**
 * Session data interface
 */
export interface SessionData extends JWTPayload {
  userId: string
  email: string
  name: string
  role?: string
  outletId?: string
  tenantId?: string
  /** True while a superadmin is acting as a tenant admin. */
  impersonating?: boolean
  /** The superadmin behind the session. Equals userId when not impersonating. */
  impersonatorId?: string
  /** Kept so audit entries written when exiting can name the real actor. */
  impersonatorEmail?: string
  impersonationId?: string
  impersonationReason?: string
  impersonationExpiresAt?: string
  /** Display name of the impersonated tenant, for the persistent banner. */
  impersonationTenantName?: string
  /** The role the impersonation acts with: the store's admin, its manager, or a cashier. */
  impersonationRole?: 'admin' | 'manager' | 'user'
  /**
   * The browser still carries an impersonation cookie whose session is over (expired, exited elsewhere, target
   * suspended). Requests are then refused with IMPERSONATION_ENDED instead of quietly reading and writing the
   * superadmin's own account under a screen that still shows the store (see refuseEndedImpersonation).
   */
  impersonationEnded?: boolean
  /** The impersonation cookie could not be checked (the database did not answer); store calls are refused for now. */
  impersonationUnresolved?: boolean
}

/** What a request refused because its impersonation is over carries, for the browser to recognise. */
export const IMPERSONATION_ENDED = 'IMPERSONATION_ENDED'

/** Calls that still work once an impersonation is over: reading that state, leaving it, and signing out. */
const ALLOWED_AFTER_IMPERSONATION = new Set(['impersonation.current', 'impersonation.end', 'auth.logout', 'auth.me'])

/**
 * Calls about the person's own credentials and sessions, refused while impersonating whatever the role: a superadmin
 * helping a store must not sign its owner out of every device, change their name or contact, or send them mail.
 */
const REFUSED_WHILE_IMPERSONATING = new Set([
  'auth.revokeAllSessions',
  'auth.updateProfile',
  'auth.resendVerification',
  'users.setPin',
])

/**
 * tRPC Context
 * Contains user session and request info
 */
export async function createContext(opts: FetchCreateContextFnOptions) {
  // Get token from httpOnly cookie (primary method)
  const cookieHeader = opts.req.headers.get('cookie')
  let token = parseAuthCookieFromHeader(cookieHeader)

  // Fallback: Check Authorization header (for API compatibility during migration)
  if (!token) {
    token = opts.req.headers.get('authorization')?.replace('Bearer ', '') || null
  }

  let userId: string | null = null
  let session: SessionData | null = null

  if (token) {
    try {
      const decoded = verifyJWT(token)
      // A token ended by its logout is refused at once, not only when it expires (migration 085).
      if (await isAccessTokenRevoked(token, (decoded as { exp?: number }).exp)) throw new Error('Access token revoked')
      userId = decoded.userId

      // The signed JWT is the single source of truth for session data.
      // No external session store is consulted here, so an unreachable cache
      // or session backend can never lock users out of the application.
      session = {
        userId: decoded.userId,
        email: decoded.email,
        name: decoded.name,
        role: decoded.role,
        outletId: decoded.outletId,
        tenantId: decoded.tenantId,
      }

      // Older tokens may not carry a tenant; fall back to a database lookup.
      if (!session.tenantId) {
        session.tenantId = (await getTenantId(decoded.userId)) ?? undefined
      }

      // Superadmin impersonation ("masuk sebagai tenant").
      //
      // This is a reversible overlay on top of the JWT: the token keeps the
      // superadmin as the immutable root identity, so removing the cookie restores
      // them instantly and the refresh flow needs no special case. Every value
      // below comes from the database, never from the cookie.
      if (session.role === 'super_admin') {
        const impersonationId = parseImpersonationCookieFromHeader(cookieHeader)
        if (impersonationId) {
          try {
            const active = await container
              .impersonationRepo()
              .findActiveContextById(impersonationId, new Date().toISOString())

            // Only the superadmin who opened the session may use it.
            if (!active || active.impersonatorId !== session.userId) {
              session.impersonationEnded = true
            } else {
              session.impersonating = true
              session.impersonatorId = session.userId
              session.impersonatorEmail = session.email
              session.impersonationId = active.id
              session.impersonationReason = active.reason
              session.impersonationExpiresAt = active.expiresAt
              session.impersonationTenantName = active.tenantName
              session.userId = active.targetUserId
              session.tenantId = active.tenantId
              session.outletId = active.targetOutletId ?? undefined
              session.name = active.targetUserName
              session.email = active.targetUserEmail
              // Act with the target's own role: the store's admin, its manager or a cashier, read from the
              // database on every request. `superAdminProcedure` re-reads the role from the database by userId, so
              // it needs its own guard — a tenant's owner may itself be the platform superadmin.
              session.role = active.targetRole
              session.impersonationRole = active.targetRole
              userId = active.targetUserId
            }
          } catch (error) {
            // Not known whether the session is still on. Falling back to the superadmin's own identity would put
            // the store's screen over their own data, so store calls wait (refused, retried) while leaving the
            // impersonation and signing out still work.
            session.impersonationUnresolved = true
            logger.error('Failed to resolve impersonation session', { error, impersonationId })
          }
        }
      }
    } catch (error) {
      // Invalid token, continue as unauthenticated
      logger.debug('Token verification failed', { error })
    }
  }

  return {
    userId,
    session,
    /** The access token this request carried, so logout can revoke it. */
    accessToken: userId ? token : null,
    req: opts.req,
  }
}

export type Context = Awaited<ReturnType<typeof createContext>>

/**
 * Initialize tRPC with context and transformer
 */
const t = initTRPC.context<Context>().create({
  transformer: superjson,
  // A server fault (5xx) never shows its own text to the user: database messages, SQL and stack traces stay in the
  // server log (src/app/api/trpc/[trpc]/route.ts → logFailedCall), and the browser gets INTERNAL_ERROR:<ref>, which
  // friendlyError turns into plain text with a reference the cashier can read out to whoever checks the log.
  errorFormatter({ shape, error }) {
    if (shape.data.httpStatus < 500) return shape
    const ref = errorRef(error)
    return {
      ...shape,
      message: `${INTERNAL_ERROR_PREFIX}${ref}`,
      data: { ...shape.data, ref, stack: process.env.NODE_ENV === 'development' ? shape.data.stack : undefined },
    }
  },
})

/**
 * Export reusable router and procedure helpers
 */
export const router = t.router

/**
 * Translates domain AppError into the matching TRPCError for every procedure.
 *
 * Use cases sit outside the tRPC layer and throw AppError, which tRPC would
 * otherwise report as INTERNAL_SERVER_ERROR (HTTP 500) — so an ordinary "wrong
 * password" surfaced as a server fault for clients and for Sentry. Mapping it once
 * here means no individual procedure can forget to do it.
 *
 * Anything that is not an AppError passes through untouched, so genuine bugs keep
 * being reported as internal errors.
 */
const mapDomainErrors = t.middleware(async ({ next }) => {
  const result = await next()

  if (!result.ok) {
    const cause = result.error.cause

    if (cause instanceof AppError) {
      throw new TRPCError({
        code: appErrorToTrpcCode(cause.statusCode),
        message: cause.message,
        cause,
      })
    }

    // Domain rule violations (insufficient stock, invalid item/pricing combinations,
    // …) carry an HTTP status. Without this they escaped as INTERNAL_SERVER_ERROR, so
    // the POS showed a generic failure instead of the reason — the same shape as the
    // login 500 fixed earlier.
    if (cause instanceof DomainException) {
      throw new TRPCError({
        code: appErrorToTrpcCode(cause.statusCode),
        message: cause.message,
        cause,
      })
    }
  }

  return result
})

/**
 * Publishes the request's audit context (tenant, real actor, impersonation) to
 * AsyncLocalStorage, so createAuditLog and getUserOutletIds can use it without
 * every call site threading it through. Applies to every authenticated request.
 */
const withRequestContext = t.middleware(({ ctx, next }) => {
  const { session } = ctx
  if (!session?.userId) return next()

  return runWithRequestContext(
    {
      tenantId: session.tenantId ?? null,
      actorUserId: session.impersonatorId ?? session.userId,
      impersonationId: session.impersonationId ?? null,
      impersonationRole: session.impersonationRole ?? null,
    },
    () => next(),
  )
})

/**
 * After a store's mutation succeeds, sends its due WhatsApp messages (migration 073) once the response is out.
 * The void, refund, exchange or payment queued them in its own transaction; this only delivers them, so a slow or
 * failing WhatsApp never holds up the cashier. Outside a request (tests, scripts) there is nothing to schedule on.
 */
const sendWhatsAppAfterMutation = t.middleware(async ({ ctx, type, next }) => {
  const result = await next()
  const tenantId = ctx.session?.tenantId
  if (type === 'mutation' && result.ok && tenantId && whatsappConfigured()) {
    try {
      after(async () => {
        const { dispatchWhatsApp } = await import('@/server/lib/whatsapp')
        await dispatchWhatsApp({ tenantId }).catch((e) => logger.warn('whatsapp dispatch failed', { error: String(e) }))
      })
    } catch {
      // not inside a request
    }
  }
  return result
})

/**
 * The activity log (src/server/lib/activityLog.ts): after every mutation by a signed-in user, one audit entry unless
 * the procedure wrote its own, and a FAILED entry when the change was refused. Written after the response is out
 * (outside a request, in tests and scripts, straight away); a failed write never fails the mutation.
 */
const recordActivity = t.middleware(async ({ ctx, type, path, getRawInput, next }) => {
  const session = ctx.session
  const context = getRequestContext()
  if (type !== 'mutation' || !session?.userId || !context) return next()
  const started = Date.now()
  const before = context.auditEntries ?? 0
  const result = await next()
  try {
    let input: unknown
    try {
      input = await getRawInput()
    } catch {
      input = undefined
    }
    const entry = activityEntry(
      { userId: session.userId, email: session.email },
      {
        path,
        input,
        ok: result.ok,
        data: result.ok ? result.data : undefined,
        error: result.ok ? undefined : { code: result.error.code, message: result.error.message },
        durationMs: Date.now() - started,
        ownEntries: (context.auditEntries ?? 0) - before,
      },
    )
    if (entry) {
      const headers = ctx.req?.headers
      const full = {
        ...entry,
        tenantId: context.tenantId,
        actorUserId: context.actorUserId,
        impersonationId: context.impersonationId,
        ipAddress: headers?.get('x-forwarded-for')?.split(',')[0]?.trim() || headers?.get('x-real-ip') || undefined,
        userAgent: headers?.get('user-agent')?.slice(0, 300) || undefined,
      }
      try {
        after(() => createAuditLog(full))
      } catch {
        await createAuditLog(full) // not inside a request
      }
    }
  } catch (error) {
    logger.warn('activity log entry skipped', { path, error: String(error) })
  }
  return result
})

export const publicProcedure = t.procedure
  .use(mapDomainErrors)
  .use(withRequestContext)
  .use(recordActivity)
  .use(sendWhatsAppAfterMutation)

/**
 * The impersonation guard for every store procedure (protected, admin, staff, permission and outlet scoped; not the
 * superadmin panel's own). An impersonation that is over refuses everything but reading that state, leaving it and
 * signing out, so a screen still showing the store can never act on the superadmin's own account; and the person's
 * own credentials stay out of reach while impersonating.
 */
function guardImpersonation(session: SessionData | null, path: string): void {
  if (!session) return
  if (session.impersonationUnresolved && path !== 'impersonation.end' && path !== 'auth.logout') {
    throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Impersonation session could not be checked' })
  }
  if (session.impersonationEnded && !ALLOWED_AFTER_IMPERSONATION.has(path)) {
    // 412, not 403: offline queues treat it as "try again later" (src/lib/offline/sync-manager.ts), so a sale waiting
    // on this device is never marked refused because the screen's impersonation ran out.
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: IMPERSONATION_ENDED })
  }
  if (session.impersonating && REFUSED_WHILE_IMPERSONATING.has(path)) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Not available while impersonating: this belongs to the account holder.',
    })
  }
}

/**
 * Protected procedure - requires authentication
 */
export const protectedProcedure = publicProcedure.use(({ ctx, path, next }) => {
  if (!ctx.userId || !ctx.session) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'You must be logged in to access this resource',
    })
  }
  guardImpersonation(ctx.session, path)

  return next({
    ctx: {
      ...ctx,
      userId: ctx.userId,
      session: ctx.session,
    },
  })
})

/**
 * Whether the user passes adminProcedure: the legacy admin role, or the RBAC
 * permission settings.manage (OWNER, ADMIN_TENANT). Also used to tell the UI which
 * admin-only actions to show.
 */
export async function isTenantAdmin(
  userId: string,
  session: { role?: string; tenantId?: string | null },
): Promise<boolean> {
  if (session.role === 'admin' || session.role === 'super_admin') return true
  return session.tenantId ? userHasPermission(userId, session.tenantId, 'settings.manage') : false
}

/**
 * Admin procedure - requires authentication AND admin-level role
 * Checks via RBAC: OWNER or ADMIN_TENANT role
 */
export const adminProcedure = publicProcedure.use(async ({ ctx, path, next }) => {
  if (!ctx.userId || !ctx.session) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'You must be logged in to access this resource',
    })
  }
  guardImpersonation(ctx.session, path)

  if (!(await isTenantAdmin(ctx.userId, ctx.session))) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'You do not have permission to access this resource. Admin role required.',
    })
  }

  return next({
    ctx: {
      ...ctx,
      userId: ctx.userId,
      session: ctx.session,
    },
  })
})

/**
 * A procedure for one store permission rather than the whole admin role: owners and admins always, and any role the
 * database grants it to, such as a store manager's product.manage or shift.approve (migration 078).
 */
export const staffProcedure = (permissionKey: string) =>
  protectedProcedure.use(async ({ ctx, next }) => {
    if (!(await hasStaffPermission(ctx.userId, ctx.session, permissionKey))) {
      throw new TRPCError({ code: 'FORBIDDEN', message: `Permission denied: ${permissionKey}` })
    }
    return next()
  })

/**
 * Super admin procedure - platform operator only
 */
export const superAdminProcedure = publicProcedure.use(async ({ ctx, next }) => {
  if (!ctx.userId || !ctx.session) {
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Login required' })
  }

  // Platform surfaces stay closed while acting as a tenant. This is not redundant
  // with the role lookup below: the owner of a tenant can itself be the platform
  // superadmin, so that lookup would still return 'super_admin' for such a session.
  if (ctx.session?.impersonating) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Not available while impersonating a tenant. Exit impersonation first.',
    })
  }

  // Read role fresh from DB — not from JWT (JWT role may be stale after promotion)
  const { supabaseAdmin } = await import('@/infra/supabase/server')
  const { data } = await supabaseAdmin.from('users').select('role').eq('id', ctx.userId).single()

  if (data?.role !== 'super_admin') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Super admin only' })
  }

  return next({ ctx: { ...ctx, userId: ctx.userId, session: ctx.session } })
})

/**
 * Permission-based middleware using RBAC
 * @param permissionKey - The permission key (e.g., 'pos.transaction.void.approve')
 * @param outletIdExtractor - Optional function to extract outletId from input
 */
export const requirePermission = (permissionKey: string, outletIdExtractor?: (input: any) => string | undefined) => {
  return t.middleware(async ({ ctx, path, next, getRawInput }) => {
    if (!ctx.userId || !ctx.session) {
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'You must be logged in to access this resource',
      })
    }
    guardImpersonation(ctx.session, path)

    const tenantId = ctx.session.tenantId
    if (!tenantId) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'No tenant associated with this account',
      })
    }

    // Legacy admin bypass
    if (ctx.session.role === 'admin' || ctx.session.role === 'super_admin') {
      return next({ ctx: { ...ctx, tenantId } })
    }

    // Extract outletId from input if provided
    const rawInput = await getRawInput()
    const outletId = outletIdExtractor ? outletIdExtractor(rawInput) : undefined

    // Check permission via RBAC
    const hasPermission = await userHasPermission(ctx.userId, tenantId, permissionKey, outletId)

    if (!hasPermission) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: `Permission denied: ${permissionKey}`,
      })
    }

    return next({
      ctx: {
        ...ctx,
        tenantId,
      },
    })
  })
}

/**
 * Outlet-scoped procedure - requires user to have access to the specified outlet
 */
export const outletScopedProcedure = publicProcedure.use(async ({ ctx, path, next }) => {
  if (!ctx.userId || !ctx.session) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'You must be logged in to access this resource',
    })
  }
  guardImpersonation(ctx.session, path)

  const tenantId = ctx.session.tenantId
  if (!tenantId) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'No tenant associated with this account',
    })
  }

  return next({
    ctx: {
      ...ctx,
      tenantId,
    },
  })
})
