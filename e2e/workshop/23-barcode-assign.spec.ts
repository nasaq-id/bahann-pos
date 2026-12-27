import { expect, test, type Page } from '@playwright/test'
import { api, evidence, freshPlate, itemRow, openNoteViaDialog, t } from './helpers'
import { ensureCashier, cashierPage } from './cashier'
import { trpcMutation } from './trpc'

/** A USB scanner: the code typed a few ms per key, then Enter. */
async function scan(page: Page, code: string, { blur = false } = {}) {
  if (blur) {
    // With no text field focused, as at a counter between customers. The keys go in one run, as a scanner's do:
    // a scanner's keys carry the time they were pressed, but keyboard.type waits for the page between keys, and on
    // a busy CI runner that wait passed the wedge's 50 ms gap and the first digits were dropped (27 Dec 2026).
    await page.evaluate((c) => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      for (const key of [...c.split(''), 'Enter'])
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }, code)
    return
  }
  await page.keyboard.type(code, { delay: 5 })
  await page.keyboard.press('Enter')
}

const codeOf = () => `899${Date.now().toString().slice(-10)}`

async function makeParts(page: Page, tag: string, names: string[]) {
  const a = api(page)
  const ids: string[] = []
  for (const name of names) {
    const p = await a.m<{ id: string }>('products.create', {
      sku: `BC-${tag}-${name}`,
      name: `Barcode ${tag} ${name}`,
      price: 5000,
      category: 'E2E Barcode',
      itemType: 'PRODUCT',
      stockBehavior: 'UNTRACKED',
      pricingModel: 'FIXED',
    })
    ids.push(p.id)
  }
  return ids
}

test('pasang barcode: one scan per item moves on to the next, the last scan can be undone, a used code is refused', async ({
  page,
}) => {
  const a = api(page)
  const tag = Date.now().toString(36).toUpperCase()
  const ids = await makeParts(page, tag, ['A', 'B', 'C'])
  try {
    await page.goto('/products')
    await page.getByRole('button', { name: t('products.barcodes.open') }).click()
    await page.waitForURL('**/products/barcodes')
    await page.getByPlaceholder(t('products.barcodes.filter.search')).fill(tag)
    const list = page.getByTestId('barcode-list')
    await expect(list.locator('li')).toHaveCount(3)
    // The first item is ready; the scan lands on it even with the cursor in the search field.
    await expect(list.locator('li').first()).toContainText(t('products.barcodes.waiting'))

    const first = codeOf()
    await scan(page, first)
    await expect(page.getByTestId(`barcode-of-BC-${tag}-A`)).toHaveText(first)
    await expect(page.getByPlaceholder(t('products.barcodes.filter.search')), 'the search keeps its text').toHaveValue(
      tag,
    )
    await expect(list.locator('li').nth(1), 'the next item is ready').toContainText(t('products.barcodes.waiting'))

    const second = `${Number(first) + 1}`
    await scan(page, second)
    await expect(page.getByTestId(`barcode-of-BC-${tag}-B`)).toHaveText(second)
    await page.screenshot({ path: 'test-results/screens/pasang-barcode.png' })

    // Undo the last scan: B has no code again and is ready once more.
    await page.getByRole('button', { name: t('products.barcodes.undo') }).click()
    await expect(page.getByTestId(`barcode-of-BC-${tag}-B`)).toHaveText(t('products.barcodes.noBarcode'))
    await expect(list.locator('li').nth(1)).toContainText(t('products.barcodes.waiting'))

    // A's code scanned for B is refused with A's name.
    await scan(page, first)
    await expect(page.getByRole('alert').filter({ hasText: `Barcode ${tag} A` })).toBeVisible()
    await expect(page.getByTestId(`barcode-of-BC-${tag}-B`)).toHaveText(t('products.barcodes.noBarcode'))

    const rows = await a.q<{ id: string; barcode: string | null }[]>('products.getForLabels', { ids })
    expect(rows.find((r) => r.id === ids[0])?.barcode).toBe(first)
    expect(rows.find((r) => r.id === ids[1])?.barcode ?? null).toBeNull()
    evidence('pasang barcode', { tag, first, undone: second })
  } finally {
    for (const id of ids) await a.m('products.delete', { id })
  }
})

test('counter: an unknown scan is put on its item and the item goes on the note; a cashier cannot replace a code', async ({
  page,
  browser,
  baseURL,
}) => {
  const a = api(page)
  const tag = Date.now().toString(36).toUpperCase()
  const ids = await makeParts(page, tag, ['Busi', 'Kampas'])
  const plate = freshPlate('BC')
  let noteId: string | null = null
  try {
    // Quick cashier: the dialog opens for an unknown code and Batal leaves the cart alone.
    await page.goto('/pos/sales')
    // Scan once the catalogue is on screen and the outlet chosen.
    await expect(page.getByText(`Barcode ${tag} Busi`).first()).toBeVisible()
    const unknown = codeOf()
    await scan(page, unknown, { blur: true })
    const quick = page.getByTestId('assign-barcode-modal')
    await expect(quick).toContainText(unknown)
    await quick.getByRole('button', { name: t('common.cancel') }).click()
    await expect(quick).toBeHidden()

    // Service note: pick the item, the code goes on it and the item on the note.
    noteId = await openNoteViaDialog(page, plate)
    await expect(page.getByPlaceholder(t('workshop.note.searchItem'))).toBeVisible()
    await scan(page, unknown, { blur: true })
    const dialog = page.getByTestId('assign-barcode-modal')
    await expect(dialog).toContainText(unknown)
    await dialog.getByPlaceholder(t('products.barcodes.assign.search')).fill(`${tag} Busi`)
    await page.screenshot({ path: 'test-results/screens/barcode-belum-dikenal.png' })
    await dialog.getByRole('button', { name: new RegExp(`Barcode ${tag} Busi`) }).click()
    await expect(dialog).toBeHidden()
    await expect(itemRow(page, `Barcode ${tag} Busi`)).toBeVisible()
    const [busi] = await a.q<{ id: string; barcode: string | null }[]>('products.getForLabels', { ids: [ids[0]] })
    expect(busi.barcode).toBe(unknown)

    // The next scan of that code just adds it.
    await scan(page, unknown, { blur: true })
    await expect(page.getByTestId('assign-barcode-modal')).toBeHidden()

    // A cashier may give an item without a code its code, but not replace one.
    await ensureCashier(page)
    const cashier = await cashierPage(browser, baseURL!)
    try {
      const kampas = `${Number(unknown) + 7}`
      await trpcMutation(cashier.context.request, 'products.assignBarcode', { productId: ids[1], barcode: kampas })
      await expect(
        trpcMutation(cashier.context.request, 'products.assignBarcode', {
          productId: ids[0],
          barcode: `${Number(unknown) + 9}`,
          replace: true,
        }),
      ).rejects.toThrow(/product.manage/)
      evidence('barcode at the counter', { tag, busi: unknown, kampasByCashier: kampas })
    } finally {
      await cashier.context.close()
    }
  } finally {
    if (noteId) await a.m('workshop.notes.cancel', { id: noteId, reason: 'E2E cleanup' }).catch(() => {})
    for (const id of ids) await a.m('products.delete', { id }).catch(() => {})
  }
})
