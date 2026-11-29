// Domains that belong to one store rather than to Laku POS. Each is attached to the Vercel project and set as
// tenants.custom_domain (migration 072) on its store. On these hosts the root opens the login page, sign-up is not
// offered, and the login page shows the store's name and logo.
export const STORE_DOMAINS = ['mrbengkel.com'] as const

/** The store domain a host name belongs to ("www." ignored), or null for Laku POS's own hosts. */
export function storeDomain(host: string | null | undefined): string | null {
  const name = (host ?? '').split(':')[0].toLowerCase().replace(/^www\./, '')
  return (STORE_DOMAINS as readonly string[]).includes(name) ? name : null
}
