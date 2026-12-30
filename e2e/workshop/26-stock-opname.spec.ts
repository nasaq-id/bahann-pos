import { expect, test, type Page } from '@playwright/test'
import { api, t } from './helpers'
import { ensureStaff, staffAccount, staffPage } from './cashier'

// Stock opname (migration 089): a count per outlet, saved product by product while the store keeps selling, posted
// at once. Posting sets each counted product to what was found plus whatever moved after it was counted, so a sale
// made after the shelf was counted is not undone; products not counted keep their stock; a count is posted once.
// The products made here stay on the test tenant; their SKUs start with E2E-OPNAME-.

type Opname = { id: string; status: string; outletId: string }
type Summary = { linesCount: number; linesChanged: number; unitsIn: number; unitsOut: number }

async function newProduct(page: Page, tag: string, stock: number, outletId: string) {
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase()
  const sku = `E2E-OPNAME-${tag}-${stamp}`
  const a = api(page)
  const p = await a.m<{ id: string }>('products.create', {
    sku,
    name: `E2E Opname ${tag} ${stamp}`,
    price: 10000,
    category: 'E2E',
    itemType: 'PRODUCT',
    stockBehavior: 'TRACKED',
    pricingModel: 'FIXED',
  })
  if (stock > 0)
    await a.m('stock.record', {
      productId: p.id,
      outletId,
      stockIn: stock,
      stockOut: 0,
      kind: 'receive',
      reason: 'E2E',
    })
  return { id: p.id, sku }
}

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => 'accepted',
    (e: Error) => e.message,
  )

/** Cancels a count an interrupted run left open at the outlet. */
async function clearOpenCount(page: Page, outletId: string) {
  const a = api(page)
  const open = (await a.q<Opname[]>('stockOpname.list', { outletId })).filter((o) => o.status === 'counting')
  for (const o of open) await a.m('stockOpname.cancel', { opnameId: o.id })
}

test('API: a count is posted once, keeps sales made after counting, and leaves uncounted products alone', async ({
  page,
}) => {
  const a = api(page)
  const outletId = await a.outletId()
  await clearOpenCount(page, outletId)

  const less = await newProduct(page, 'LESS', 10, outletId)
  const sold = await newProduct(page, 'SOLD', 4, outletId)
  const fresh = await newProduct(page, 'NEW', 0, outletId)
  const skipped = await newProduct(page, 'SKIP', 5, outletId)

  const { id } = await a.m<{ id: string }>('stockOpname.open', { outletId, note: 'E2E' })
  expect(await refusal(a.m('stockOpname.open', { outletId }))).toMatch(/OPNAME_ALREADY_OPEN/)
  expect(await refusal(a.m('stockOpname.post', { opnameId: id }))).toMatch(/OPNAME_EMPTY/)

  await a.m('stockOpname.setCount', { opnameId: id, productId: less.id, counted: 8 })
  await a.m('stockOpname.setCount', { opnameId: id, productId: sold.id, counted: 4 })
  await a.m('stockOpname.setCount', { opnameId: id, productId: fresh.id, counted: 6 })
  // Counted by mistake, then taken out of the count again.
  await a.m('stockOpname.setCount', { opnameId: id, productId: skipped.id, counted: 1 })
  await a.m('stockOpname.setCount', { opnameId: id, productId: skipped.id, counted: null })

  // Sold after its shelf was counted: the sale stays.
  const shift = await a.q<{ id: string } | null>('shifts.getActive', { outletId })
  await a.m('transactions.create', {
    transactionId: `E2E-OPNAME-${Date.now()}`,
    outletId,
    shiftId: shift?.id,
    items: [{ productId: sold.id, quantity: 1 }],
    paymentMethod: 'cash',
    amountPaid: 10000,
  })

  const summary = await a.m<Summary>('stockOpname.post', { opnameId: id })
  expect(summary).toEqual({ linesCount: 3, linesChanged: 2, unitsIn: 6, unitsOut: 2 })
  expect(await a.stock(less.sku, outletId)).toBe(8)
  expect(await a.stock(sold.sku, outletId)).toBe(3)
  expect(await a.stock(fresh.sku, outletId)).toBe(6)
  expect(await a.stock(skipped.sku, outletId)).toBe(5)

  // Posted once; its lines are frozen.
  expect(await refusal(a.m('stockOpname.post', { opnameId: id }))).toMatch(/OPNAME_NOT_OPEN/)
  expect(await refusal(a.m('stockOpname.setCount', { opnameId: id, productId: less.id, counted: 1 }))).toMatch(
    /OPNAME_NOT_OPEN/,
  )
  expect(await refusal(a.m('stockOpname.cancel', { opnameId: id }))).toMatch(/OPNAME_NOT_OPEN/)
  expect(await a.stock(less.sku, outletId)).toBe(8)

  const detail = await a.q<{
    lines: { productId: string; previousStock: number | null; newStock: number; difference: number }[]
  }>('stockOpname.get', { id })
  const line = (pid: string) => detail.lines.find((l) => l.productId === pid)!
  expect(line(less.id)).toMatchObject({ previousStock: 10, newStock: 8, difference: -2 })
  expect(line(sold.id)).toMatchObject({ previousStock: 3, newStock: 3, difference: 0 })
  expect(line(fresh.id)).toMatchObject({ previousStock: null, newStock: 6, difference: 6 })

  // In the stock history as a warehouse change.
  const { movements } = await a.q<{ movements: { reference_type: string | null; quantity: number }[] }>(
    'stock.getMovements',
    { outletId, productId: less.id, source: 'warehouse', limit: 5 },
  )
  expect(movements[0]).toMatchObject({ reference_type: 'opname', quantity: 2 })
})

test('store manager counts by barcode on the screen and posts; a cashier is kept out', async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(!staffAccount('manager').password, 'Set WORKSHOP_MANAGER_PASSWORD in e2e/.env.workshop')
  const a = api(page)
  const outletId = await a.outletId()
  await clearOpenCount(page, outletId)
  const product = await newProduct(page, 'UI', 2, outletId)

  await ensureStaff(page, 'manager')
  const { context, page: manager } = await staffPage(browser, baseURL!, 'manager')
  try {
    await manager.goto('/warehouse/opname')
    // The count screen's product list answers 2 s late.
    await manager.route('**/api/trpc/**stock.getInventoryList**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      await route.continue()
    })
    await manager.getByRole('button', { name: t('opname.start') }).click()
    await manager
      .getByRole('dialog')
      .getByRole('button', { name: t('opname.start') })
      .click()
    await expect(manager.getByRole('heading', { level: 1 })).toContainText(t('opname.title'))

    // A scanner types the code and Enter: the count field of that product takes the focus, even when the scan comes
    // while the product list is still loading (held back above so the scan always comes first, as it did in CI).
    const search = manager.getByPlaceholder(t('opname.searchPlaceholder'))
    await search.fill(product.sku)
    await search.press('Enter')
    // The table and the phone cards both draw the field; the one on screen is the one in use.
    const field = manager
      .getByLabel(t('opname.countLabel').replace('{name}', 'E2E Opname UI'), { exact: false })
      .filter({ visible: true })
    await expect(field).toBeFocused()
    await field.fill('5')
    await field.press('Enter')
    await expect(manager.getByText('+3').filter({ visible: true })).toBeVisible()

    await manager.getByRole('button', { name: t('opname.finish') }).click()
    await manager
      .getByRole('dialog')
      .getByRole('button', { name: t('opname.finish') })
      .click()
    // Posted: the count turns into its result, which can be exported.
    await expect(manager.getByRole('button', { name: t('transactions.export.xlsx') })).toBeVisible()
    expect(await a.stock(product.sku, outletId)).toBe(5)
  } finally {
    await context.close()
  }

  if (staffAccount('cashier').password) {
    await ensureStaff(page, 'cashier')
    const cashier = await staffPage(browser, baseURL!, 'cashier')
    try {
      expect(await refusal(api(cashier.page).q('stockOpname.list', {}))).toMatch(/inventory\.opname/)
      await cashier.page.goto('/warehouse/opname')
      await expect(cashier.page).toHaveURL(/\/pos\/sales$/)
    } finally {
      await cashier.context.close()
    }
  }
})
