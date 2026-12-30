import { expect, test, type Page } from '@playwright/test'
import { api, evidence, freshPlate, openNoteViaDialog, payCash, receiptDialog, rupiah, t } from './helpers'

// A tracked product with no stock, or never counted at the outlet, is still listed but sold only after its stock
// is filled in: by any cashier, from the quick cashier or the service note, online or offline (migration 086).
// Every fill is a counter_fill stock movement and a line in the owner's notices. The products made here stay on
// the test tenant (a product with sales cannot be deleted); their SKUs start with E2E-FILL-.

type Fill = { previousStock: number; newStock: number }

async function newProduct(page: Page, tag: string, over: Record<string, unknown> = {}) {
  const sku = `E2E-FILL-${tag}-${Date.now().toString(36).toUpperCase()}`
  const name = `E2E Isi ${tag} ${Date.now().toString(36).toUpperCase()}`
  const p = await api(page).m<{ id: string }>('products.create', {
    sku,
    name,
    price: 10000,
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

async function searchAndPick(page: Page, name: string, price?: RegExp) {
  await page.getByPlaceholder(t('pos.search.placeholder')).fill(name)
  const row = page.getByRole('button', { name: new RegExp(name) }).first()
  // The list may first come from the cache; wait for the server's copy when the price matters.
  if (price) await expect(row).toContainText(price)
  await row.click()
}

test('API: a never-counted product is refused until filled in; fills are bounded, once per id, and reported', async ({
  page,
}) => {
  const a = api(page)
  const outletId = await a.outletId()
  const shift = await a.q<{ id: string } | null>('shifts.getActive', { outletId })
  const product = await newProduct(page, 'API')
  const sell = (quantity: number) =>
    refusal(
      a.m('transactions.create', {
        transactionId: `E2E-FILL-${Date.now()}`,
        outletId,
        shiftId: shift?.id,
        items: [{ productId: product.id, quantity }],
        paymentMethod: 'cash',
        amountPaid: quantity * 10000,
      }),
    )

  // Never counted: refused like any shortage (it used to go through without moving stock).
  expect(await sell(1)).toMatch(/0 available, 1 requested|Stok|stock/i)

  const first = await a.m<Fill>('stock.fillAtCounter', { productId: product.id, outletId, quantity: 2, note: 'E2E' })
  expect(first).toMatchObject({ previousStock: 0, newStock: 2 })
  // Not a second goods-in screen: refused once the product has stock.
  expect(await refusal(a.m('stock.fillAtCounter', { productId: product.id, outletId, quantity: 1 }))).toMatch(
    /COUNTER_FILL_NOT_EMPTY/,
  )
  expect(await refusal(a.m('stock.fillAtCounter', { productId: product.id, outletId, quantity: 1000 }))).not.toBe(
    'accepted',
  )
  expect(await sell(2)).toBe('accepted')
  expect(await a.stock(product.sku, outletId)).toBe(0)

  // An offline fill sent twice (lost answer) brings the goods in once.
  const offline = { fillId: crypto.randomUUID(), occurredAt: new Date(Date.now() - 60_000).toISOString() }
  const sent = await a.m<Fill>('stock.fillAtCounter', { productId: product.id, outletId, quantity: 3, offline })
  const resent = await a.m<Fill & { replayed?: boolean }>('stock.fillAtCounter', {
    productId: product.id,
    outletId,
    quantity: 3,
    offline,
  })
  expect(sent.newStock).toBe(3)
  expect(resent).toMatchObject({ newStock: 3, replayed: true })
  expect(await a.stock(product.sku, outletId)).toBe(3)

  // The history names it, and the owner's notices list both fills.
  const history = await a.q<{ movements: { reference_type: string | null; quantity: number }[] }>(
    'stock.getMovements',
    { productId: product.id, outletId, limit: 20 },
  )
  expect(history.movements.filter((m) => m.reference_type === 'counter_fill').map((m) => m.quantity)).toEqual([3, 2])
  const notices = await a.q<{ notices: { kind: string; details: { productName?: string; quantity?: number } }[] }>(
    'notices.list',
    { limit: 50 },
  )
  const fills = notices.notices.filter((n) => n.kind === 'stock_fill' && n.details.productName === product.name)
  expect(fills.map((n) => n.details.quantity)).toEqual([3, 2])
  evidence('counter fill API', { product: product.sku, first, sent, resent })
})

test('quick cashier: an empty product opens "fill in stock first", online and offline', async ({ page, context }) => {
  const a = api(page)
  const outletId = await a.outletId()
  const online = await newProduct(page, 'ON')
  const offline = await newProduct(page, 'OFF')
  await page.goto('/pos/sales')

  // Online: still found by the search; picking it asks for the stock, then it is in the cart.
  await searchAndPick(page, online.name)
  const modal = page.getByTestId('stock-fill-modal')
  await expect(modal).toContainText(t('pos.stockFill.title'))
  await expect(modal).toContainText(online.name)
  await modal.getByTestId('stock-fill-quantity').fill('4')
  await modal.getByTestId('stock-fill-note').fill('E2E rak depan')
  await modal.getByTestId('stock-fill-submit').click()
  await expect(modal).toBeHidden()
  await expect(page.getByText(t('pos.stockFill.done').replace('{name}', online.name).replace('{n}', '4'))).toBeVisible()
  expect(await a.stock(online.sku, outletId)).toBe(4)

  // Offline: kept on the device, counts at once, and sent before the sale when back online.
  await page.evaluate(() => localStorage.removeItem('lakupos-cart'))
  await page.reload()
  // The reload resolves before the app has its store profile; cut the connection only once the counter is drawn,
  // or the layout waits for the profile forever (CI run 52783062243 went offline 1.8 s after the reload).
  await expect(page.getByPlaceholder(t('pos.search.placeholder'))).toBeVisible()
  await context.setOffline(true)
  await searchAndPick(page, offline.name)
  await expect(modal).toContainText(t('pos.stockFill.recordedOffline').slice(0, 30))
  await modal.getByTestId('stock-fill-quantity').fill('2')
  await modal.getByTestId('stock-fill-submit').click()
  await expect(modal).toBeHidden()
  await page.getByRole('button', { name: /Bayar/ }).last().click()
  const pay = page.getByRole('dialog', { name: 'Bayar tunai (offline)' })
  await pay.getByRole('button', { name: 'Uang Pas' }).click()
  await pay.getByRole('button', { name: /^Konfirmasi/ }).click()
  const receipt = receiptDialog(page)
  await expect(receipt).toBeVisible()
  await receipt.getByRole('button', { name: 'Tutup', exact: true }).last().click()
  await context.setOffline(false)
  // 0 → filled 2 → sold 1: only possible if the fill reached the server before the sale.
  await expect.poll(() => a.stock(offline.sku, outletId), { timeout: 90_000, intervals: [3_000] }).toBe(1)
  evidence('counter fill quick cashier', { online: online.sku, offline: offline.sku })
})

test('a service without a price is not sold; with its price it is', async ({ page }) => {
  const a = api(page)
  const service = await newProduct(page, 'JASA', {
    price: undefined,
    itemType: 'SERVICE',
    stockBehavior: 'UNTRACKED',
  })
  await page.goto('/pos/sales')
  await searchAndPick(page, service.name)
  await expect(page.getByText(t('pos.cart.noPrice').replace('{name}', service.name)).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /Bayar/ }).last()).toBeDisabled()

  await a.m('products.update', { id: service.id, sku: service.sku, name: service.name, price: 35000 })
  await page.reload()
  await searchAndPick(page, service.name, rupiah(35000))
  await page.getByRole('button', { name: /Bayar/ }).last().click()
  await page.getByRole('button', { name: /^Tunai/ }).click()
  await page.getByRole('button', { name: 'Uang Pas' }).click()
  await page.getByRole('button', { name: /^Konfirmasi/ }).click()
  await expect(receiptDialog(page)).toContainText(service.name)
  await expect(receiptDialog(page)).toContainText('35.000')
  evidence('priced service sold', { service: service.sku })
})

test('service note: an empty part is filled in on the station and paid', async ({ page }) => {
  const a = api(page)
  const outletId = await a.outletId()
  const part = await newProduct(page, 'NOTA')
  const plate = freshPlate('SF')
  const noteId = await openNoteViaDialog(page, plate, { brand: 'Honda', model: 'Beat' })

  await page.getByPlaceholder(t('workshop.note.searchItem')).fill(part.sku)
  await page
    .getByRole('button', { name: new RegExp(part.name) })
    .first()
    .click()
  const modal = page.getByTestId('stock-fill-modal')
  await expect(modal).toContainText(part.name)
  await modal.getByTestId('stock-fill-quantity').fill('3')
  await modal.getByTestId('stock-fill-submit').click()
  await expect(modal).toBeHidden()
  await expect(page.getByText(part.name, { exact: true }).first()).toBeVisible()

  await payCash(page)
  await expect.poll(() => a.noteStatus(noteId), { timeout: 60_000, intervals: [2_000] }).toBe('paid')
  // Filled 3, the note took 1.
  expect(await a.stock(part.sku, outletId)).toBe(2)
  evidence('counter fill service note', { part: part.sku, plate, noteId })
})

test('service note offline: the fill waits in the outbox and reaches the server before the payment', async ({
  page,
  context,
}) => {
  const a = api(page)
  const outletId = await a.outletId()
  // Made before the station downloads its data, so the part is in its offline copy.
  const part = await newProduct(page, 'OFFNOTA')
  await page.goto('/pos/notes')
  await expect(page.getByText(t('workshop.offline.allSent'))).toBeVisible()
  await expect(page.getByText(/Data barang & member per \d/)).toBeVisible()

  await context.setOffline(true)
  await expect(page.getByRole('status')).toContainText(t('workshop.offline.offline'))
  const plate = freshPlate('SO')
  const noteId = await openNoteViaDialog(page, plate, { brand: 'Yamaha', model: 'Mio' })
  await page.getByPlaceholder(t('workshop.note.searchItem')).fill(part.sku)
  await page
    .getByRole('button', { name: new RegExp(part.name) })
    .first()
    .click()
  const modal = page.getByTestId('stock-fill-modal')
  await expect(modal).toContainText(t('pos.stockFill.recordedOffline').slice(0, 30))
  await modal.getByTestId('stock-fill-quantity').fill('3')
  await modal.getByTestId('stock-fill-submit').click()
  await expect(modal).toBeHidden()
  await expect(page.getByText(part.name, { exact: true }).first()).toBeVisible()

  await page.getByRole('button', { name: t('workshop.note.pay'), exact: true }).click()
  const cash = page.getByRole('dialog', { name: t('workshop.offline.payTitle') })
  await cash.getByPlaceholder('0', { exact: true }).fill('10000')
  await cash.getByRole('button', { name: /^Konfirmasi/ }).click()
  await expect(receiptDialog(page)).toBeVisible()
  await receiptDialog(page).getByRole('button', { name: 'Tutup', exact: true }).last().click()
  expect(await a.stock(part.sku, outletId).catch(() => 0)).toBe(0)

  await context.setOffline(false)
  await expect(page.getByRole('status')).toContainText(t('workshop.offline.allSent'), { timeout: 60_000 })
  await expect.poll(() => a.noteStatus(noteId), { timeout: 30_000 }).toBe('paid')
  // Filled 3 offline, the note took 1: the fill went first, or the payment would have been refused.
  expect(await a.stock(part.sku, outletId)).toBe(2)
  evidence('counter fill service note offline', { part: part.sku, plate, noteId })
})
