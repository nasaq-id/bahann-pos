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

const isCashier = (role: string | null | undefined) => role === 'cashier' || LEGACY_ROLE_MAP[role ?? ''] === 'CASHIER'

/** Whether someone with this role may open the page. Only cashiers are limited; other roles see every page. */
export function canOpenRoute(role: string | null | undefined, pathname: string): boolean {
  if (!isCashier(role)) return true
  return CASHIER_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`))
}

/** Where someone lands when a page is not theirs: the cashier at the counter, everyone else on the dashboard. */
export function homeRoute(role: string | null | undefined): string {
  return isCashier(role) ? '/pos/sales' : '/dashboard'
}
