import { expect, type Browser, type Page } from '@playwright/test'
import { api } from './helpers'
import { testAccount, trpcMutation, trpcQuery } from './trpc'

// A cashier of the workshop test tenant (`<local>+bengkel-kasir@<domain>`), created by the owner on the first run.
// Its password is WORKSHOP_CASHIER_PASSWORD in e2e/.env.workshop.
export function cashierAccount() {
  const { email: ownerEmail } = testAccount()
  const password = process.env.WORKSHOP_CASHIER_PASSWORD
  const email = ownerEmail.replace('+bengkel-uji@', '+bengkel-kasir@')
  return { email, password }
}

export async function ensureCashier(owner: Page) {
  const { email, password } = cashierAccount()
  const users = await trpcQuery<{ email: string }[] | { users: { email: string }[] }>(owner.request, 'users.list')
  const list = Array.isArray(users) ? users : users.users
  if (list.some((u) => u.email === email)) return
  const outletId = await api(owner).outletId()
  await trpcMutation(owner.request, 'users.create', { name: 'Kasir Uji E2E', email, password, roleKey: 'CASHIER', outletId })
}

/** A browser of its own signed in as the test cashier, as at the counter PC. */
export async function cashierPage(browser: Browser, baseURL: string) {
  const { email, password } = cashierAccount()
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] }, serviceWorkers: 'block', locale: 'id-ID', timezoneId: 'Asia/Jakarta' })
  const page = await context.newPage()
  const { user } = await trpcMutation<{ user: { name: string; email: string; role: string } }>(context.request, 'auth.login', { email, password })
  expect(user.role).toBe('user')
  await context.addInitScript((u) => localStorage.setItem('user', JSON.stringify(u)), { name: user.name, email: user.email, role: user.role })
  const { userId } = await trpcQuery<{ userId: string }>(context.request, 'auth.me')
  return { context, page, userId }
}
