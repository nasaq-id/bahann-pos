/**
 * Browser-side bookkeeping for impersonation.
 *
 * The UI reads the signed-in user from `localStorage.user` (see Sidebar), which is
 * display-only data — never an authorization input. While impersonating we swap
 * that display object to the tenant identity and keep the original so exiting can
 * restore it without another round trip.
 *
 * Everything here is cosmetic. Authorization always comes from the server session
 * projection, so a user editing localStorage can change what they see but not what
 * they are allowed to do.
 */
const USER_KEY = 'user'
const ORIGIN_KEY = 'impersonation_origin'
/** Set when an impersonation ended by itself, so the platform page can say why the operator is back there. */
const ENDED_NOTICE_KEY = 'impersonation_ended_notice'

export interface DisplayUser {
  /**
   * The person the screen acts as. While impersonating it is the target user, so the offline queue keeps sales made
   * as them for them (src/lib/offline/sync-manager.ts sends only the signed-in person's sales).
   */
  id?: string
  name: string
  email: string
  role: string
}

function readUser(): DisplayUser | null {
  if (typeof window === 'undefined') return null
  const raw = localStorage.getItem(USER_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as DisplayUser
  } catch {
    return null
  }
}

function writeUser(user: DisplayUser): void {
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}

/** The display user saved for the screen, or null. */
export function displayUser(): DisplayUser | null {
  return readUser()
}

/** Whether this browser is showing an impersonation (the real identity is kept aside). */
export function hasImpersonationDisplay(): boolean {
  if (typeof window === 'undefined') return false
  return localStorage.getItem(ORIGIN_KEY) !== null
}

/**
 * Remember the real identity, then display the impersonated one. The real identity keeps the superadmin's own id,
 * so after leaving, sales made offline as the store's person are never sent as the superadmin.
 */
export function enterImpersonationDisplay(user: DisplayUser, impersonatorId?: string): void {
  if (typeof window === 'undefined') return

  // Entering again from inside (never possible through the UI) must not overwrite the real identity.
  if (!hasImpersonationDisplay()) {
    const current = readUser()
    if (current) {
      localStorage.setItem(ORIGIN_KEY, JSON.stringify(impersonatorId ? { ...current, id: impersonatorId } : current))
    }
  }
  writeUser(user)
}

/** Show another person of the same session (their role or name changed on the server mid-session). */
export function updateImpersonationDisplay(user: DisplayUser): void {
  if (typeof window === 'undefined' || !hasImpersonationDisplay()) return
  writeUser(user)
}

/** Restore the real identity and drop the stored snapshot. */
export function exitImpersonationDisplay(): void {
  if (typeof window === 'undefined') return

  const raw = localStorage.getItem(ORIGIN_KEY)
  if (raw) {
    try {
      writeUser(JSON.parse(raw) as DisplayUser)
    } catch {
      // Corrupt snapshot: fall back to dropping it so at least the banner clears.
    }
  }
  localStorage.removeItem(ORIGIN_KEY)
}

/** Remember for the next page that the impersonation ended by itself (time up, or ended elsewhere). */
export function markImpersonationEnded(): void {
  try {
    sessionStorage.setItem(ENDED_NOTICE_KEY, String(Date.now()))
  } catch {
    // storage unavailable: the page simply shows no notice
  }
}

/** Reads and clears the notice set by markImpersonationEnded. */
export function takeImpersonationEndedNotice(): boolean {
  try {
    const value = sessionStorage.getItem(ENDED_NOTICE_KEY)
    sessionStorage.removeItem(ENDED_NOTICE_KEY)
    return value !== null
  } catch {
    return false
  }
}
