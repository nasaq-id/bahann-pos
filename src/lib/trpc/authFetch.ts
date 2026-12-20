/**
 * fetch for the tRPC links that keeps the session alive.
 *
 * Access tokens live 15 minutes and nothing else renews them, so without this
 * every request after 15 minutes failed with UNAUTHORIZED until the user logged
 * in again. On an UNAUTHORIZED response this refreshes the session once (using
 * the httpOnly refresh cookie) and replays the request; if the refresh fails,
 * the session is really over and the user is sent to the login page.
 *
 * Refresh tokens rotate on use, so concurrent refreshes race. All callers in the tab share one in-flight refresh,
 * and tabs of one browser take turns through a Web Lock: a tab whose request failed before another tab renewed the
 * session (shared cookies, time kept in localStorage) replays with the new cookie instead of refreshing again. The
 * server also accepts a token rotated moments ago (REFRESH_REUSE_GRACE_MS in src/lib/refreshToken.ts), for browsers
 * without Web Locks and for two devices sharing nothing.
 */

const REFRESH_PATH = '/api/trpc/auth.refresh'
const AUTH_PATHS = ['auth.refresh', 'auth.login', 'auth.register', 'auth.logout']
const REFRESH_LOCK = 'lakupos-session-refresh'
const REFRESHED_AT_KEY = 'lakupos:session-refreshed-at'

let refreshInFlight: Promise<boolean> | null = null

function lastRefreshAt(): number {
  try {
    return Number(localStorage.getItem(REFRESHED_AT_KEY)) || 0
  } catch {
    return 0
  }
}

function markRefreshed() {
  try {
    localStorage.setItem(REFRESHED_AT_KEY, String(Date.now()))
  } catch {
    // storage may be unavailable; the server's grace window still covers a second refresh
  }
}

async function postRefresh(): Promise<boolean> {
  const res = await fetch(REFRESH_PATH, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ json: null }),
  })
  if (!res.ok) return false
  const body = await res.json().catch(() => null)
  return !body?.error
}

/** @param requestStartedAt when the refused request was sent: a renewal by another tab after it makes ours needless. */
function refreshSession(requestStartedAt: number): Promise<boolean> {
  if (!refreshInFlight) {
    const run = async (): Promise<boolean> => {
      if (lastRefreshAt() > requestStartedAt) return true
      const ok = await postRefresh()
      if (ok) markRefreshed()
      return ok
    }
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
    // request() resolves with what run resolves to; then() flattens the nested promise type.
    const pending: Promise<boolean> = locks ? locks.request(REFRESH_LOCK, run).then((ok) => ok) : run()
    refreshInFlight = pending
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null
      })
  }
  return refreshInFlight as Promise<boolean>
}

async function isUnauthorized(res: Response): Promise<boolean> {
  if (res.status === 401) return true
  // A batch mixing calls answers 207; look inside for an UNAUTHORIZED result.
  if (res.status !== 207) return false
  const text = await res
    .clone()
    .text()
    .catch(() => '')
  return text.includes('"UNAUTHORIZED"')
}

function redirectToLogin() {
  if (typeof window === 'undefined') return
  const { pathname, search } = window.location
  if (pathname.startsWith('/login')) return
  try {
    localStorage.removeItem('user')
  } catch {
    // storage may be unavailable; the redirect still ends the session
  }
  window.location.href = `/login?redirect=${encodeURIComponent(pathname + search)}`
}

export async function authFetch(url: RequestInfo | URL, options?: RequestInit): Promise<Response> {
  const init: RequestInit = { ...options, credentials: 'include' }
  const startedAt = Date.now()
  const res = await fetch(url, init)

  const target = String(url)
  if (AUTH_PATHS.some((p) => target.includes(p)) || !(await isUnauthorized(res))) {
    return res
  }

  if (!(await refreshSession(startedAt))) {
    redirectToLogin()
    return res
  }

  return fetch(url, init)
}
