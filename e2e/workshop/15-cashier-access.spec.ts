import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { canOpenRoute } from '../../src/lib/rbac/routes'
import { api, evidence } from './helpers'
import { testAccount, trpcMutation, trpcQuery } from './trpc'

// A cashier of the workshop test tenant (`<local>+bengkel-kasir@<domain>`), created by the owner on the first run.
// Its password is WORKSHOP_CASHIER_PASSWORD in e2e/.env.workshop.
function cashierAccount() {
  const { email: ownerEmail } = testAccount()
  const password = process.env.WORKSHOP_CASHIER_PASSWORD
  const email = ownerEmail.replace('+bengkel-uji@', '+bengkel-kasir@')
  return { email, password }
}

async function ensureCashier(owner: Page) {
  const { email, password } = cashierAccount()
  const users = await trpcQuery<{ email: string }[] | { users: { email: string }[] }>(owner.request, 'users.list')
  const list = Array.isArray(users) ? users : users.users
  if (list.some((u) => u.email === email)) return
  const outletId = await api(owner).outletId()
  await trpcMutation(owner.request, 'users.create', { name: 'Kasir Uji E2E', email, password, roleKey: 'CASHIER', outletId })
}

/** tRPC error codes the page's own calls got back, as `procedure: CODE`. */
function watchApiErrors(page: Page, errors: string[], current: () => string) {
  page.on('response', async (res) => {
    if (!res.url().includes('/api/trpc/')) return
    const names = decodeURIComponent(new URL(res.url()).pathname.replace('/api/trpc/', '')).split(',')
    const body = await res.json().catch(() => null)
    ;(Array.isArray(body) ? body : [body]).forEach((entry, i) => {
      const error = (entry as { error?: { json?: { data?: { code?: string } } } } | null)?.error?.json
      if (error) errors.push(`${current()} → ${names[i]}: ${error.data?.code ?? '?'}`)
    })
  })
}

const refused = async (request: APIRequestContext, path: string, input?: unknown, mutation = false) => {
  const call = mutation ? trpcMutation(request, path, input) : trpcQuery(request, path, input)
  await expect(call, `${path} should be refused to a cashier`).rejects.toThrow()
}

test('cashier: only the counter pages, and the store figures stay closed', async ({ page, browser, baseURL }) => {
  test.setTimeout(300_000)
  const { email, password } = cashierAccount()
  test.skip(!password, 'Set WORKSHOP_CASHIER_PASSWORD in e2e/.env.workshop')
  await ensureCashier(page)

  // Its own browser, signed in as the cashier, as at the counter PC.
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] }, serviceWorkers: 'block', locale: 'id-ID', timezoneId: 'Asia/Jakarta' })
  const cashier = await context.newPage()
  const { user } = await trpcMutation<{ user: { name: string; email: string; role: string } }>(context.request, 'auth.login', { email, password })
  expect(user.role).toBe('user')
  await context.addInitScript((u) => localStorage.setItem('user', JSON.stringify(u)), { name: user.name, email: user.email, role: user.role })
  const me = await trpcQuery<{ userId: string }>(context.request, 'auth.me')

  const errors: string[] = []
  let current = '/pos/sales'
  cashier.on('pageerror', (err) => errors.push(`${current} → script error: ${err.message}`))
  watchApiErrors(cashier, errors, () => current)

  // Lands at the counter; the sidebar and top bar offer only the cashier's pages.
  await cashier.goto('/pos/sales')
  await expect(cashier.getByRole('navigation', { name: 'Menu navigasi' }).locator('a[href="/pos/sales"]')).toBeAttached()
  const links = [...new Set(await cashier.locator('aside a[href^="/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!)))].sort()
  for (const href of links) expect(canOpenRoute('user', href), `sidebar offers ${href}`).toBe(true)
  for (const href of ['/dashboard', '/reports/sales', '/promotions', '/outlets', '/settings/payments']) expect(links).not.toContain(href)
  for (const href of ['/pos/sales', '/transactions', '/eod', '/members']) expect(links).toContain(href)
  await expect(cashier.getByRole('link', { name: 'Buka pengaturan' })).toHaveCount(0)
  await expect(cashier.locator('header a[href="/dashboard"]')).toHaveCount(0)

  // Every page it is offered opens without a refused call.
  for (const href of links) {
    current = href
    await cashier.goto(href, { waitUntil: 'domcontentloaded' })
    await cashier.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => { /* polling pages */ })
    expect(new URL(cashier.url()).pathname, `${href} stays open`).toBe(href)
  }

  // A page that is not the cashier's sends them back to the counter.
  const sentBack: string[] = []
  for (const href of ['/dashboard', '/reports/sales', '/reports/daily', '/reports/history', '/promotions', '/outlets', '/settings/payments', '/settings/users', '/warehouse/stock', '/warehouse/movements']) {
    current = href
    await cashier.goto(href)
    await expect(cashier, `${href} sends a cashier back`).toHaveURL(/\/pos\/sales$/)
    sentBack.push(href)
  }

  // The server refuses the store's figures and settings on its own.
  const r = context.request
  await refused(r, 'dashboard.getStats', {})
  await refused(r, 'dashboard.getOverview', { days: 7 })
  await refused(r, 'dashboard.getSalesTrend', {})
  await refused(r, 'dashboard.exportReport', { days: 30 })
  await refused(r, 'transactions.getSummary', { dateFrom: '2026-12-01', dateTo: '2026-12-31' })
  const { products } = await trpcQuery<{ products: Record<string, unknown>[] }>(r, 'products.getAll', { limit: 20 })
  expect(products.length).toBeGreaterThan(0)
  expect(products.some((p) => 'cost_price' in p), 'no cost prices for a cashier').toBe(false)
  await refused(r, 'stockAlerts.updateReorderSettings', { productId: String(products[0].id), reorderPoint: 1 }, true)
  await refused(r, 'paymentRequests.myRequests')
  const top = await trpcQuery<unknown[]>(r, 'dashboard.getTopProducts', { limit: 50, days: 90 })
  expect(top.length).toBeLessThanOrEqual(10)
  const { shifts } = await trpcQuery<{ shifts: { cashier_user_id: string }[] }>(r, 'shifts.list', { limit: 50 })
  expect(shifts.every((s) => s.cashier_user_id === me.userId), 'only the cashier\'s own shifts').toBe(true)
  const { outlets } = await trpcQuery<{ outlets: { id: string }[] }>(r, 'outlets.getAll')
  const levels = await trpcQuery<{ stockByOutlet: { outletId: string }[] }[]>(r, 'stock.getInventoryList', {})
  const own = new Set(outlets.map((o) => o.id))
  expect(levels.every((p) => p.stockByOutlet.every((l) => own.has(l.outletId))), 'stock of the cashier\'s outlets only').toBe(true)

  evidence('cashier access', { links, sentBack, shifts: shifts.length, products: products.length })
  expect(errors, errors.join('\n')).toEqual([])
  await context.close()
})
