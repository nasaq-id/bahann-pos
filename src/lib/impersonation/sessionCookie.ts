import { cookies } from 'next/headers'
import { parse } from 'cookie'

/**
 * Overlay cookie that marks an active superadmin impersonation session.
 *
 * It carries only the session row id. Tenant, target user and role are resolved
 * from the database on every request, so a tampered or stale value cannot widen
 * access — the worst a forged cookie can do is point at a session the caller is
 * not allowed to use, which the request projection rejects.
 *
 * Unlike the auth cookies, this one is short-lived: the session's `expires_at`
 * plus a grace period in which the server recognises the session as over.
 */
const IMPERSONATION_COOKIE_NAME = 'impersonation_session'

/** Cookie lifetime ceiling; the authoritative expiry lives in the database. */
const MAX_COOKIE_AGE_SECONDS = 60 * 60 // 60 minutes

/**
 * The cookie outlives its session by this much on purpose. While the browser still sends it, the server knows the
 * screen belongs to an impersonation that is over and refuses store calls (IMPERSONATION_ENDED) until the browser
 * leaves it, instead of quietly serving the superadmin's own account under the store's screen. Leaving, signing out
 * or signing in deletes it.
 */
const ENDED_GRACE_SECONDS = 12 * 60 * 60

/** Set the impersonation overlay cookie (server-side only). */
export async function setImpersonationCookie(sessionId: string, expiresAt: Date): Promise<void> {
  const cookieStore = await cookies()
  const secondsLeft = Math.floor((expiresAt.getTime() - Date.now()) / 1000)

  cookieStore.set(IMPERSONATION_COOKIE_NAME, sessionId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: Math.max(0, Math.min(secondsLeft, MAX_COOKIE_AGE_SECONDS)) + ENDED_GRACE_SECONDS,
    path: '/',
  })
}

/** Read the impersonation overlay cookie (server-side only). */
export async function getImpersonationCookie(): Promise<string | null> {
  const cookieStore = await cookies()
  return cookieStore.get(IMPERSONATION_COOKIE_NAME)?.value ?? null
}

/** Clear the impersonation overlay cookie (server-side only). */
export async function deleteImpersonationCookie(): Promise<void> {
  const cookieStore = await cookies()
  cookieStore.delete(IMPERSONATION_COOKIE_NAME)
}

/** Parse the impersonation session id out of a raw Cookie header. */
export function parseImpersonationCookieFromHeader(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null
  return parse(cookieHeader)[IMPERSONATION_COOKIE_NAME] || null
}

export { IMPERSONATION_COOKIE_NAME }
