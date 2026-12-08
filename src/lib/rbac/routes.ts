import { LEGACY_ROLE_MAP } from './permissions'

/**
 * Pages a cashier works in, as Square, Moka and majoo set up a cashier by default: the counter (sales, service
 * notes, members), the sales they rang up and the requests they made, their own shift and cash out, and the product
 * list and stock levels to answer a customer. Not the dashboard, reports, stock recording, promotions or settings,
 * which show the store's money figures or change the catalogue. The server refuses those calls on its own; this
 * keeps the pages from loading into an error.
 */
const CASHIER_ROUTES = [
  '/pos/sales',
  '/pos/notes',
  '/members',
  '/transactions',
  '/approvals',
  '/eod',
  '/expenses',
  '/products',
  '/warehouse/inventory',
  '/alerts',
  '/profile',
  '/help',
  '/about',
]

/**
 * Pages a store manager (Kepala Toko) may not open: the store's settings, payment details, team, billing and
 * outlets, which stay with the owner (Square's Manager role works the same way). The audit log stays open to them.
 */
const MANAGER_BLOCKED = [
  '/settings/business',
  '/settings/payments',
  '/settings/users',
  '/settings/subscriptions',
  '/settings/workshop',
  '/settings/reset',
  '/outlets',
]

const isCashier = (role: string | null | undefined) => role === 'cashier' || LEGACY_ROLE_MAP[role ?? ''] === 'CASHIER'
const isStoreManager = (role: string | null | undefined) => LEGACY_ROLE_MAP[role ?? ''] === 'STORE_MANAGER'
const under = (routes: string[], pathname: string) =>
  routes.some((route) => pathname === route || pathname.startsWith(`${route}/`))

/** Whether someone with this role may open the page. Cashiers get the counter pages, store managers all but the store's settings. */
export function canOpenRoute(role: string | null | undefined, pathname: string): boolean {
  if (isCashier(role)) return under(CASHIER_ROUTES, pathname)
  if (isStoreManager(role)) return !under(MANAGER_BLOCKED, pathname)
  return true
}

/** Where someone lands when a page is not theirs: the cashier at the counter, everyone else on the dashboard. */
export function homeRoute(role: string | null | undefined): string {
  return isCashier(role) ? '/pos/sales' : '/dashboard'
}
