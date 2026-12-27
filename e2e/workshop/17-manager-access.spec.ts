import { expect, test, type APIRequestContext } from '@playwright/test'
import { canOpenRoute } from '../../src/lib/rbac/routes'
import { cashierPage, ensureCashier, ensureStaff, staffAccount, staffPage } from './cashier'
import { evidence, t } from './helpers'
import { trpcMutation, trpcQuery } from './trpc'

const refused = async (request: APIRequestContext, path: string, input?: unknown, mutation = false) => {
  const call = mutation ? trpcMutation(request, path, input) : trpcQuery(request, path, input)
  await expect(call, `${path} should be refused to a store manager`).rejects.toThrow(
    /Admin role required|Permission denied/,
  )
}

test('store manager: runs the store (catalogue, reports, approvals) but not its settings', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000)
  test.skip(!staffAccount('manager').password, 'Set WORKSHOP_MANAGER_PASSWORD in e2e/.env.workshop')
  await ensureStaff(page, 'manager')
  await ensureCashier(page)
  const { context, page: manager, userId } = await staffPage(browser, baseURL!, 'manager')
  const r = context.request

  // The sidebar offers the day-to-day pages and the audit log, not the store's settings.
  await manager.goto('/dashboard')
  await expect(manager).toHaveURL(/\/dashboard$/)
  await expect(
    manager.getByRole('navigation', { name: 'Menu navigasi' }).locator('a[href="/dashboard"]'),
  ).toBeAttached()
  const links = [
    ...new Set(await manager.locator('aside a[href^="/"]').evaluateAll((as) => as.map((a) => a.getAttribute('href')!))),
  ].sort()
  for (const href of links) expect(canOpenRoute('manager', href), `sidebar offers ${href}`).toBe(true)
  for (const href of [
    '/dashboard',
    '/reports/sales',
    '/products',
    '/promotions',
    '/transactions',
    '/settings/audit-logs',
  ])
    expect(links).toContain(href)
  for (const href of [
    '/settings/business',
    '/settings/payments',
    '/settings/users',
    '/settings/subscriptions',
    '/outlets',
  ])
    expect(links).not.toContain(href)
  await expect(manager.getByRole('link', { name: 'Buka pengaturan' })).toHaveCount(0)

  // The store's settings send them back to the dashboard. The app redirects on the client while the page is still
  // loading, which aborts the navigation itself (net::ERR_ABORTED): that abort is the redirect, not a failure.
  for (const href of ['/settings/business', '/settings/payments', '/settings/users', '/outlets']) {
    await manager.goto(href, { waitUntil: 'commit' }).catch((err: Error) => {
      if (!/ERR_ABORTED|NS_BINDING_ABORTED|interrupted by another navigation/i.test(err.message)) throw err
    })
    await expect(manager, `${href} sends a manager back`).toHaveURL(/\/dashboard$/)
  }

  // The server: reports, cost prices, counter requests and approvals, catalogue changes.
  await trpcQuery(r, 'dashboard.getStats', {})
  const { products } = await trpcQuery<{ products: Record<string, unknown>[] }>(r, 'products.getAll', { limit: 5 })
  expect(
    products.some((p) => 'cost_price' in p),
    'a manager sees cost prices',
  ).toBe(true)
  expect(await trpcQuery(r, 'products.myActions')).toMatchObject({ canManage: true })
  expect(await trpcQuery(r, 'transactions.myActions')).toMatchObject({
    canRequestVoid: true,
    canRequestRefund: true,
    canApproveVoid: true,
    canApproveRefund: true,
  })
  const sku = `E2E-KEPALA-${Date.now().toString(36).toUpperCase()}`
  const created = await trpcMutation<{ id: string }>(r, 'products.create', {
    sku,
    name: 'Produk uji kepala toko',
    price: 12_000,
    costPrice: 9_000,
    itemType: 'PRODUCT',
    stockBehavior: 'TRACKED',
  })
  await trpcMutation(r, 'products.update', {
    id: created.id,
    sku,
    name: 'Produk uji kepala toko',
    price: 13_000,
    priceReason: 'Uji kepala toko',
  })
  await trpcMutation(r, 'products.delete', { id: created.id })

  // ... and not the store's settings, team or outlets.
  await refused(r, 'users.list')
  await refused(r, 'businessProfile.setupGuide')
  await refused(r, 'outlets.create', { name: 'Outlet uji kepala' }, true)
  await refused(r, 'payments.updateQRIS', { enabled: false }, true)

  // A cashier's short count waits for a check; the manager marks it checked.
  const cashier = await cashierPage(browser, baseURL!)
  const cr = cashier.context.request
  for (const left of await trpcQuery<{ id: string }[]>(cr, 'shifts.myOpen'))
    await trpcMutation(cr, 'shifts.submit', { shiftId: left.id, actualCash: 0 })
  const outletId = (await trpcQuery<{ outlets: { id: string }[] }>(cr, 'outlets.getAll')).outlets[0].id
  const opened = await trpcMutation<{ id: string }>(cr, 'shifts.open', { outletId, openingCash: 10_000 })
  await trpcMutation(cr, 'shifts.submit', { shiftId: opened.id, actualCash: 9_000 })
  await cashier.context.close()
  const pending = await trpcQuery<{ shifts: { id: string }[] }>(r, 'shifts.list', {
    status: 'pending_approval',
    limit: 20,
  })
  expect(pending.shifts.map((s) => s.id)).toContain(opened.id)
  await trpcMutation(r, 'shifts.approve', { shiftId: opened.id, action: 'approve' })
  const after = await trpcQuery<{ shifts: { id: string }[] }>(r, 'shifts.list', {
    status: 'pending_approval',
    limit: 20,
  })
  expect(after.shifts.map((s) => s.id)).not.toContain(opened.id)

  // The store's one-tap opening amounts: the manager adds Rp75.000 from the shift modal, then the old ones come back.
  const before = await trpcQuery<number[]>(r, 'shifts.cashPresets')
  for (const left of await trpcQuery<{ id: string }[]>(r, 'shifts.myOpen'))
    await trpcMutation(r, 'shifts.submit', { shiftId: left.id, actualCash: 0 })
  await manager.goto('/dashboard?shift=open')
  const modal = manager.getByTestId('shift-modal')
  await modal.getByTestId('shift-presets-edit').click()
  const editor = modal.getByTestId('shift-presets-editor')
  await editor.getByRole('button', { name: t('shift.presetsAdd') }).click()
  await editor.getByRole('textbox').last().fill('75000')
  await editor.getByRole('button', { name: t('shift.presetsSave') }).click()
  await expect(
    modal.getByRole('group', { name: t('shift.presets') }).getByRole('button', { name: '75rb', exact: true }),
  ).toBeVisible()
  expect(await trpcQuery<number[]>(r, 'shifts.cashPresets')).toContain(75_000)
  await trpcMutation(r, 'shifts.setCashPresets', { presets: before })

  evidence('manager access', { userId, links, product: sku, shiftChecked: opened.id })
  await context.close()
})
