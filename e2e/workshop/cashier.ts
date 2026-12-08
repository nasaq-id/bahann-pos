import { expect, type Browser, type Page } from '@playwright/test'
import { api } from './helpers'
import { testAccount, trpcMutation, trpcQuery } from './trpc'

// Staff of the workshop test tenant, created by the owner on their first run:
// - cashier `<local>+bengkel-kasir@<domain>`, password WORKSHOP_CASHIER_PASSWORD;
// - store manager (Kepala Toko) `<local>+bengkel-kepala@<domain>`, password WORKSHOP_MANAGER_PASSWORD.
// Both passwords are in e2e/.env.workshop.
const STAFF = {
  cashier: {
    tag: 'kasir',
    name: 'Kasir Uji E2E',
    roleKey: 'CASHIER',
    legacyRole: 'user',
    env: 'WORKSHOP_CASHIER_PASSWORD',
  },
  manager: {
    tag: 'kepala',
    name: 'Kepala Toko Uji E2E',
    roleKey: 'STORE_MANAGER',
    legacyRole: 'manager',
    env: 'WORKSHOP_MANAGER_PASSWORD',
  },
} as const
type Staff = keyof typeof STAFF

export function staffAccount(kind: Staff) {
  const { email: ownerEmail } = testAccount()
  const password = process.env[STAFF[kind].env]
  const email = ownerEmail.replace('+bengkel-uji@', `+bengkel-${STAFF[kind].tag}@`)
  return { email, password }
}

export async function ensureStaff(owner: Page, kind: Staff) {
  const { email, password } = staffAccount(kind)
  const users = await trpcQuery<{ email: string }[] | { users: { email: string }[] }>(owner.request, 'users.list')
  const list = Array.isArray(users) ? users : users.users
  if (list.some((u) => u.email === email)) return
  const outletId = await api(owner).outletId()
  const { name, roleKey } = STAFF[kind]
  await trpcMutation(owner.request, 'users.create', { name, email, password, roleKey, outletId })
}

/** A browser of its own signed in as that staff member, as at the counter PC. */
export async function staffPage(browser: Browser, baseURL: string, kind: Staff) {
  const { email, password } = staffAccount(kind)
  const context = await browser.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    serviceWorkers: 'block',
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
  })
  const page = await context.newPage()
  const { user } = await trpcMutation<{ user: { name: string; email: string; role: string } }>(
    context.request,
    'auth.login',
    { email, password },
  )
  expect(user.role).toBe(STAFF[kind].legacyRole)
  await context.addInitScript((u) => localStorage.setItem('user', JSON.stringify(u)), {
    name: user.name,
    email: user.email,
    role: user.role,
  })
  const { userId } = await trpcQuery<{ userId: string }>(context.request, 'auth.me')
  return { context, page, userId }
}

export const cashierAccount = () => staffAccount('cashier')
export const ensureCashier = (owner: Page) => ensureStaff(owner, 'cashier')
export const cashierPage = (browser: Browser, baseURL: string) => staffPage(browser, baseURL, 'cashier')
