import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { api, freshPlate, t } from './helpers'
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

test('API: a part already on an open service note and an offline sale made before the count are not taken twice', async ({
  page,
}) => {
  const a = api(page)
  await page.goto('/pos/notes')
  const outletId = await a.outletId()
  await clearOpenCount(page, outletId)

  // 10 on the books each. A part goes onto a motor's note (its stock is taken when the note is paid), and a unit is
  // sold offline before the count; its sale only reaches the server after the shelf was counted.
  const part = await newProduct(page, 'NOTE', 10, outletId)
  const offline = await newProduct(page, 'OFFL', 10, outletId)
  const snapshot = await a.q<{ shifts: { id: string; outletId: string; deviceId: string | null }[] }>(
    'workshop.offline.snapshot',
  )
  const shift = snapshot.shifts.find((s) => s.outletId === outletId)!
  const noteId = randomUUID()
  const push = (ops: unknown[]) =>
    a.m<{ results: { status: string; error?: string }[] }>('workshop.offline.push', { deviceId: 'e2e-opname', ops })
  const at = new Date().toISOString()
  const opened = await push([
    {
      kind: 'note.open',
      opId: randomUUID(),
      at,
      note: { id: noteId, outletId, plate: freshPlate('O'), brand: 'Honda' },
    },
    { kind: 'note.setItem', opId: randomUUID(), at, noteId, productId: part.id, quantity: 1, unitPrice: null },
  ])
  expect(opened.results.map((r) => r.status)).toEqual(['done', 'done'])
  const soldOfflineAt = new Date(Date.now() - 60_000).toISOString()

  // The shelves hold 9 of each.
  const { id } = await a.m<{ id: string }>('stockOpname.open', { outletId, note: 'E2E pending' })
  await a.m('stockOpname.setCount', { opnameId: id, productId: part.id, counted: 9 })
  await a.m('stockOpname.setCount', { opnameId: id, productId: offline.id, counted: 9 })
  // The count screen is told the part is on a note, and the line keeps it.
  const counting = await a.q<{
    onNotes: Record<string, number>
    lines: { productId: string; onNotesAtCount: number }[]
  }>('stockOpname.get', { id })
  expect(counting.onNotes[part.id]).toBe(1)
  expect(counting.lines.find((l) => l.productId === part.id)?.onNotesAtCount).toBe(1)

  // The offline sale arrives now, with the time it was made.
  await a.m('transactions.create', {
    transactionId: `E2E-OPNAME-OFF-${Date.now()}`,
    outletId,
    shiftId: shift.id,
    items: [{ productId: offline.id, quantity: 1 }],
    paymentMethod: 'cash',
    amountPaid: 10000,
    offline: { occurredAt: soldOfflineAt },
  })

  await a.m('stockOpname.post', { opnameId: id })
  // The part on the note is still owed by the note: the books keep it until the note is paid.
  expect(await a.stock(part.sku, outletId)).toBe(10)
  expect(await a.stock(offline.sku, outletId)).toBe(9)

  const paid = await push([
    {
      kind: 'note.payCash',
      opId: randomUUID(),
      at: new Date().toISOString(),
      noteId,
      outletId,
      shiftId: shift.id,
      deviceId: shift.deviceId,
      transactionNumber: `E2E-OPNAME-NOTE-${Date.now()}`,
      amountPaid: 10000,
      lines: [{ productId: part.id, quantity: 1, unitPrice: 10000 }],
      total: 10000,
    },
  ])
  expect(paid.results[0].status).toBe('done')
  // What is on the shelf, once.
  expect(await a.stock(part.sku, outletId)).toBe(9)
  expect(await a.stock(offline.sku, outletId)).toBe(9)
})

test('API: a note waiting for its transfer has taken its stock already, so the count does not add it back', async ({
  page,
}) => {
  const a = api(page)
  await page.goto('/pos/notes')
  const outletId = await a.outletId()
  await clearOpenCount(page, outletId)
  // A transfer account for the test store, so a note can be paid by transfer.
  await a.m('payments.updateBankTransfer', {
    bankName: 'BCA',
    accountNumber: '1234567890',
    accountHolder: 'E2E Uji',
    isActive: true,
  })

  const part = await newProduct(page, 'WAIT', 10, outletId)
  const snapshot = await a.q<{ shifts: { id: string; outletId: string; deviceId: string | null }[] }>(
    'workshop.offline.snapshot',
  )
  const shift = snapshot.shifts.find((s) => s.outletId === outletId)!
  const noteId = randomUUID()
  const at = new Date().toISOString()
  const opened = await a.m<{ results: { status: string }[] }>('workshop.offline.push', {
    deviceId: 'e2e-opname',
    ops: [
      {
        kind: 'note.open',
        opId: randomUUID(),
        at,
        note: { id: noteId, outletId, plate: freshPlate('W'), brand: 'Honda' },
      },
      { kind: 'note.setItem', opId: randomUUID(), at, noteId, productId: part.id, quantity: 1, unitPrice: 10000 },
    ],
  })
  expect(opened.results.map((r) => r.status)).toEqual(['done', 'done'])

  // The customer pays by transfer: the note stays open until the money is confirmed, but its stock is taken at once.
  const checkout = await a.m<{ paymentId: string }>('payments.startCheckout', {
    transactionId: `E2E-OPNAME-TRF-${Date.now()}`,
    outletId,
    shiftId: shift.id,
    method: 'bank_transfer',
    items: [{ productId: part.id, quantity: 1, unitPrice: 10000 }],
    serviceOrderId: noteId,
  })
  expect(await a.stock(part.sku, outletId)).toBe(9)

  // The shelf holds 9, and nothing more is owed by the note.
  const { id } = await a.m<{ id: string }>('stockOpname.open', { outletId, note: 'E2E transfer waiting' })
  await a.m('stockOpname.setCount', { opnameId: id, productId: part.id, counted: 9 })
  const counting = await a.q<{
    onNotes: Record<string, number>
    lines: { productId: string; onNotesAtCount: number }[]
  }>('stockOpname.get', { id })
  expect(counting.onNotes[part.id] ?? 0).toBe(0)
  expect(counting.lines.find((l) => l.productId === part.id)?.onNotesAtCount).toBe(0)
  await a.m('stockOpname.post', { opnameId: id })
  expect(await a.stock(part.sku, outletId)).toBe(9)

  // The transfer arrives: the sale is done and the stock stays what is on the shelf.
  await a.m('payments.confirmCheckout', { paymentId: checkout.paymentId })
  expect(await a.stock(part.sku, outletId)).toBe(9)
})

test('API: a transfer cancelled after the count, then paid in cash, ends at what is on the shelf', async ({ page }) => {
  const a = api(page)
  await page.goto('/pos/notes')
  const outletId = await a.outletId()
  await clearOpenCount(page, outletId)
  await a.m('payments.updateBankTransfer', {
    bankName: 'BCA',
    accountNumber: '1234567890',
    accountHolder: 'E2E Uji',
    isActive: true,
  })

  const part = await newProduct(page, 'CANC', 10, outletId)
  const snapshot = await a.q<{ shifts: { id: string; outletId: string; deviceId: string | null }[] }>(
    'workshop.offline.snapshot',
  )
  const shift = snapshot.shifts.find((s) => s.outletId === outletId)!
  const noteId = randomUUID()
  const at = new Date().toISOString()
  const opened = await a.m<{ results: { status: string }[] }>('workshop.offline.push', {
    deviceId: 'e2e-opname',
    ops: [
      {
        kind: 'note.open',
        opId: randomUUID(),
        at,
        note: { id: noteId, outletId, plate: freshPlate('C'), brand: 'Honda' },
      },
      { kind: 'note.setItem', opId: randomUUID(), at, noteId, productId: part.id, quantity: 1, unitPrice: 10000 },
    ],
  })
  expect(opened.results.map((r) => r.status)).toEqual(['done', 'done'])
  const line = [{ productId: part.id, quantity: 1, unitPrice: 10000 }]

  // Transfer started: the stock is taken (9). The shelf is counted: 9.
  const transfer = await a.m<{ paymentId: string }>('payments.startCheckout', {
    transactionId: `E2E-OPNAME-CXL-${Date.now()}`,
    outletId,
    shiftId: shift.id,
    method: 'bank_transfer',
    items: line,
    serviceOrderId: noteId,
  })
  expect(await a.stock(part.sku, outletId)).toBe(9)
  const { id } = await a.m<{ id: string }>('stockOpname.open', { outletId, note: 'E2E transfer cancelled' })
  await a.m('stockOpname.setCount', { opnameId: id, productId: part.id, counted: 9 })

  // The customer pays in cash instead: the transfer is cancelled before the count is posted, its stock comes back.
  await a.m('payments.cancelCheckout', { paymentId: transfer.paymentId, reason: 'E2E bayar tunai' })
  expect(await a.stock(part.sku, outletId)).toBe(10)
  await a.m('stockOpname.post', { opnameId: id })
  // The part is on the motor again, owed by the note: the books keep it.
  expect(await a.stock(part.sku, outletId)).toBe(10)

  await a.m('payments.startCheckout', {
    transactionId: `E2E-OPNAME-CASH-${Date.now()}`,
    outletId,
    shiftId: shift.id,
    method: 'cash',
    amountPaid: 10000,
    items: line,
    serviceOrderId: noteId,
  })
  // What is on the shelf, once.
  expect(await a.stock(part.sku, outletId)).toBe(9)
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
