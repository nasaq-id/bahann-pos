import { expect, test, type Page } from '@playwright/test'
import { api, evidence, t } from './helpers'

// Every change of a selling price or cost is kept in product_price_history by a trigger in the same transaction
// (migration 087): who, why, from where, old and new. Changing an amount already set needs a reason on the product
// form; an Excel import records each product's change under one batch, shown to the owner as one notice. The
// products made here stay on the test tenant; their SKUs start with E2E-PRICE-.

type Notice = {
  kind: string
  reason: string | null
  details: {
    productName?: string
    productCount?: number
    oldPrice?: number | null
    newPrice?: number | null
    oldCost?: number | null
    newCost?: number | null
    source?: string
  }
}

const stamp = () => Date.now().toString(36).toUpperCase()

async function newProduct(page: Page, over: Record<string, unknown> = {}) {
  const tag = stamp()
  const sku = `E2E-PRICE-${tag}`
  const name = `E2E Harga ${tag}`
  const p = await api(page).m<{ id: string }>('products.create', {
    sku,
    name,
    category: 'E2E',
    itemType: 'PRODUCT',
    stockBehavior: 'TRACKED',
    pricingModel: 'FIXED',
    ...over,
  })
  return { id: p.id, sku, name }
}

const refusal = (p: Promise<unknown>) =>
  p.then(
    () => 'accepted',
    (e: Error) => e.message,
  )

const priceNotices = async (page: Page) =>
  (await api(page).q<{ notices: Notice[] }>('notices.list', { limit: 50 })).notices.filter(
    (n) => n.kind === 'price_change',
  )

test('API: a changed price or cost needs a reason and reaches the owner; a first price does not', async ({ page }) => {
  const a = api(page)
  const product = await newProduct(page, { price: 50000, costPrice: 40000 })
  const base = { id: product.id, sku: product.sku, name: product.name, category: 'E2E' }

  // Lowering a set price without a reason is refused, and nothing changes.
  expect(await refusal(a.m('products.update', { ...base, price: 45000, costPrice: 40000 }))).toContain(
    'PRICE_REASON_REQUIRED',
  )
  // Same for the cost alone.
  expect(await refusal(a.m('products.update', { ...base, price: 50000, costPrice: 30000 }))).toContain(
    'PRICE_REASON_REQUIRED',
  )
  // Saving the product unchanged needs no reason.
  expect(await refusal(a.m('products.update', { ...base, price: 50000, costPrice: 40000 }))).toBe('accepted')

  expect(
    await refusal(
      a.m('products.update', { ...base, price: 45000, costPrice: 38000, priceReason: 'Promo akhir tahun' }),
    ),
  ).toBe('accepted')

  const mine = (await priceNotices(page)).filter((n) => n.details.productName === product.name)
  expect(mine).toHaveLength(1)
  expect(mine[0]).toMatchObject({
    reason: 'Promo akhir tahun',
    details: { oldPrice: 50000, newPrice: 45000, oldCost: 40000, newCost: 38000, source: 'product_form' },
  })

  // A service waiting for its price gets one without a reason; it is still in the history.
  const service = await newProduct(page, { itemType: 'SERVICE', stockBehavior: 'UNTRACKED' })
  expect(
    await refusal(
      a.m('products.update', {
        id: service.id,
        sku: service.sku,
        name: service.name,
        category: 'E2E',
        price: 35000,
      }),
    ),
  ).toBe('accepted')
  const first = (await priceNotices(page)).find((n) => n.details.productName === service.name)
  expect(first?.details).toMatchObject({ oldPrice: null, newPrice: 35000 })
  evidence('price-history-api', { product: product.sku, notice: mine[0], service: service.sku })
})

test('Excel import: each changed price is kept, and the owner sees the import as one notice', async ({ page }) => {
  const a = api(page)
  const one = await newProduct(page, { price: 10000, costPrice: 8000 })
  const two = await newProduct(page, { price: 20000, costPrice: 15000 })
  const row = (n: number, p: { sku: string; name: string }, price: number) => ({
    row: n,
    sku: p.sku,
    name: p.name,
    kind: 'PRODUCT',
    category: 'E2E',
    price,
  })
  const res = await a.m<{ updated: unknown[]; failed: unknown[] }>('products.importCatalog', {
    existing: 'update',
    importId: crypto.randomUUID(),
    rows: [row(2, one, 12000), row(3, two, 20000)],
  })
  expect(res.failed).toHaveLength(0)
  expect(res.updated).toHaveLength(2)

  // Only the product whose price changed counts.
  const imports = (await priceNotices(page)).filter((n) => n.details.source === 'catalog_import')
  expect(imports[0]).toMatchObject({ reason: 'Import Excel', details: { productCount: 1 } })
  evidence('price-history-import', { notice: imports[0] })
})

test('product form: a changed price asks for a reason, and is saved with it', async ({ page }) => {
  const product = await newProduct(page, { price: 30000, costPrice: 25000 })
  await page.goto('/products')
  await page.getByPlaceholder(t('products.filter.search')).fill(product.sku)
  await page
    .getByRole('button', { name: t('common.edit') })
    .first()
    .click()
  const form = page.getByRole('dialog', { name: t('products.form.titleEdit') })
  await expect(form.getByLabel(t('products.form.name'))).toHaveValue(product.name)

  // Unchanged: no reason field.
  await expect(form.getByTestId('product-price-reason')).toBeHidden()
  await form.getByLabel(t('products.form.price')).fill('27500')
  const reason = form.getByTestId('product-price-reason')
  await expect(reason).toBeVisible()

  // The field is required: an empty one keeps the dialog open.
  await form.getByRole('button', { name: t('products.form.update') }).click()
  await expect(form.getByText(t('products.form.priceReasonRequired'))).toBeVisible()
  await expect(reason).toBeFocused()

  await reason.fill('Harga pesaing turun')
  await page.screenshot({ path: 'test-results/screens/alasan-ubah-harga.png' })
  await form.getByRole('button', { name: t('products.form.update') }).click()
  await expect(form).toBeHidden()

  const notice = (await priceNotices(page)).find((n) => n.details.productName === product.name)
  expect(notice).toMatchObject({ reason: 'Harga pesaing turun', details: { oldPrice: 30000, newPrice: 27500 } })

  // The owner's notices page shows it.
  await page.goto('/notices')
  // Once: the first page used to be shown again as the older one.
  await expect(page.getByText(new RegExp(`Harga ${product.name} diubah`))).toHaveCount(1)
  await expect(
    page.getByRole('listitem').filter({ hasText: product.name }).getByText('Harga pesaing turun'),
  ).toBeVisible()
})
