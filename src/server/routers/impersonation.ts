import { z } from 'zod'
import { router, protectedProcedure, superAdminProcedure } from '../trpc'
import { container } from '@/infra/container'
import { createAuditLog, extractRequestMetadata } from '@/lib/audit'
import { setImpersonationCookie, deleteImpersonationCookie } from '@/lib/impersonation/sessionCookie'
import { impersonationRoleOf } from '@/domain/repositories/ImpersonationRepository'

/**
 * Superadmin impersonation ("masuk sebagai tenant").
 *
 * The superadmin's own access token is never replaced — it stays the immutable
 * root identity — and an impersonation session is applied as a reversible
 * overlay. Removing the cookie returns the operator to their own account, so a
 * session can always be left and the token refresh flow needs no special case.
 */
export const impersonationRouter = router({
  /**
   * The store's users a superadmin can view it as: owner and admins, store managers and cashiers (active only),
   * owner first. The start dialog offers these.
   */
  candidates: superAdminProcedure
    .input(z.object({ tenantId: z.string().uuid() }))
    .query(({ input }) => container.impersonationRepo().listCandidates(input.tenantId)),

  /**
   * Enter one tenant's context as its owner or admin, or, with targetUserId, as one of its store managers or
   * cashiers: the session then has exactly that person's role, permissions and outlets.
   *
   * Only a platform superadmin can reach this, and never while already
   * impersonating — superAdminProcedure refuses impersonated sessions, which
   * also makes nested impersonation impossible.
   */
  start: superAdminProcedure
    .input(
      z.object({
        tenantId: z.string().uuid(),
        targetUserId: z.string().uuid().optional(),
        reason: z.string().trim().min(3).max(500),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const requestMeta = extractRequestMetadata(ctx.req.headers)

      const { session, target, superseded } = await container.startImpersonationUseCase().execute({
        impersonatorId: ctx.userId,
        tenantId: input.tenantId,
        targetUserId: input.targetUserId,
        reason: input.reason,
        ipAddress: requestMeta.ipAddress,
        userAgent: requestMeta.userAgent,
      })

      await setImpersonationCookie(session.id, new Date(session.expiresAt))
      const targetRole = impersonationRoleOf(target.userRole)

      await createAuditLog({
        userId: ctx.userId,
        userEmail: ctx.session.email,
        actorUserId: ctx.userId,
        impersonationId: session.id,
        // Filed under the target tenant so the tenant's own audit view shows that
        // platform support entered its data.
        tenantId: target.tenantId,
        action: 'IMPERSONATE_START',
        entityType: 'impersonation',
        entityId: session.id,
        metadata: {
          tenantId: target.tenantId,
          tenantName: target.tenantName,
          targetUserId: target.userId,
          targetEmail: target.userEmail,
          targetRole,
          reason: input.reason,
          expiresAt: session.expiresAt,
        },
        ...requestMeta,
      })

      return {
        success: true,
        tenantName: target.tenantName,
        impersonatorId: ctx.userId,
        targetUserId: target.userId,
        targetName: target.userName,
        targetEmail: target.userEmail,
        targetRole,
        expiresAt: session.expiresAt,
        superseded,
      }
    }),

  /**
   * Current impersonation state, used by the persistent banner. Reads the session
   * projection only — no extra query.
   */
  current: protectedProcedure.query(({ ctx }) => {
    const { impersonating, impersonationId, impersonationReason, impersonationExpiresAt, impersonationTenantName } =
      ctx.session

    if (!impersonating || !impersonationId) {
      // ended: this browser still carries a session that is over, so its screen shows a store the server no longer
      // acts for; the browser leaves it (src/components/layout/ImpersonationGuard.tsx).
      return { impersonating: false as const, ended: ctx.session.impersonationEnded === true }
    }

    return {
      impersonating: true as const,
      ended: false as const,
      sessionId: impersonationId,
      tenantName: impersonationTenantName ?? 'Unknown',
      targetUserId: ctx.userId,
      targetName: ctx.session.name,
      targetEmail: ctx.session.email,
      targetRole: ctx.session.impersonationRole ?? 'admin',
      reason: impersonationReason ?? '',
      expiresAt: impersonationExpiresAt ?? null,
    }
  }),

  /**
   * Leave the impersonated tenant and return to the superadmin identity.
   *
   * Deliberately a protectedProcedure: superAdminProcedure is closed while
   * impersonating. The session id is taken from the already-validated session
   * projection, so a caller can only end a session the projection confirmed is
   * their own — the cookie value is never trusted directly.
   */
  end: protectedProcedure.mutation(async ({ ctx }) => {
    const { impersonationId, impersonatorId, impersonatorEmail, tenantId } = ctx.session
    const requestMeta = extractRequestMetadata(ctx.req.headers)

    if (!impersonationId || !impersonatorId) {
      // Not impersonating, or the session already expired: clear any leftover
      // cookie and succeed so the exit control always works.
      await deleteImpersonationCookie()
      return { success: true, impersonated: false }
    }

    await container.endImpersonationUseCase().execute({
      sessionId: impersonationId,
      endedBy: impersonatorId,
      endReason: 'exited_by_user',
    })

    await deleteImpersonationCookie()

    await createAuditLog({
      userId: impersonatorId,
      userEmail: impersonatorEmail ?? 'unknown',
      actorUserId: impersonatorId,
      impersonationId,
      tenantId: tenantId ?? null,
      action: 'IMPERSONATE_END',
      entityType: 'impersonation',
      entityId: impersonationId,
      metadata: {
        tenantId,
        targetUserId: ctx.userId,
        endReason: 'exited_by_user',
      },
      ...requestMeta,
    })

    return { success: true, impersonated: true }
  }),

  /**
   * Impersonation history for the platform view: who entered which tenant, why,
   * when, for how long, and how many actions they performed.
   */
  history: superAdminProcedure
    .input(
      z
        .object({
          tenantId: z.string().uuid().optional(),
          limit: z.number().min(1).max(100).default(20),
          offset: z.number().min(0).default(0),
        })
        .optional(),
    )
    .query(async ({ input }) => {
      return container.listImpersonationHistoryUseCase().execute({
        tenantId: input?.tenantId,
        limit: input?.limit ?? 20,
        offset: input?.offset ?? 0,
      })
    }),
})
