// Laku POS's own hosts. Any other host that reaches the app is a store's own domain (attached to the Vercel project
// and set as tenants.custom_domain on its store, from the superadmin tenant page): its root opens the login page,
// sign-up is not offered, and the login page shows the store's name and logo.
const PLATFORM_HOSTS = ['lakupos.vercel.app', 'agdspos.vercel.app', 'localhost', '127.0.0.1']
const PLATFORM_SUFFIXES = ['.vercel.app', '.localhost']

function appHost(): string | null {
  try {
    return process.env.NEXT_PUBLIC_APP_URL ? new URL(process.env.NEXT_PUBLIC_APP_URL).hostname : null
  } catch {
    return null
  }
}

/** A domain as stored in tenants.custom_domain: lower case, no port, no "www.". */
export function normalizeDomain(host: string | null | undefined): string {
  return (host ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/^www\./, '')
    .replace(/\.$/, '')
}

/** The store domain a host name belongs to, or null for Laku POS's own hosts. */
export function storeDomain(host: string | null | undefined): string | null {
  const raw = (host ?? '').split(':')[0].toLowerCase()
  if (!raw || PLATFORM_HOSTS.includes(raw) || raw === appHost() || PLATFORM_SUFFIXES.some((s) => raw.endsWith(s)))
    return null
  return normalizeDomain(raw)
}
