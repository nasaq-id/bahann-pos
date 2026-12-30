import { expect, test } from '@playwright/test'
import { api, ITEMS, receiptDialog, t } from './helpers'

test('offline: two sales cannot sell the same last units twice', async ({ page, context }) => {
  const a = api(page)
  const outletId = await a.outletId()
  const productId = await a.productId(ITEMS.sparkPlug.sku)
  const have = await a.stock(ITEMS.sparkPlug.sku, outletId)
  if (have !== 2)
    await a.m('stock.record', {
      productId,
      outletId,
      stockIn: have < 2 ? 2 - have : 0,
      stockOut: have > 2 ? have - 2 : 0,
      kind: 'adjustment',
      reason: 'E2E offline stock',
    })
  await page.goto('/pos/sales')
  // Tiles are buttons in the grid view; the view a previous spec chose is kept in the browser.
  await page.getByRole('button', { name: t('pos.view.grid') }).click()
  // Searched, so the tile stays on the first page: a sold-out product moves to the end of the list, 60 a page, and a
  // test store with many products would page it out of sight.
  await page.getByPlaceholder(t('pos.search.placeholder')).fill(ITEMS.sparkPlug.name)
  const tile = page.locator('button.btn-tile', { hasText: ITEMS.sparkPlug.name }).first()
  await expect(tile).toContainText(/Sisa 2|Stok 2/)

  await context.setOffline(true)
  await tile.click()
  await tile.click()
  await page.getByRole('button', { name: /Bayar/ }).last().click()
  const pay = page.getByRole('dialog', { name: 'Bayar tunai (offline)' })
  await pay.getByRole('button', { name: 'Uang Pas' }).click()
  await pay.getByRole('button', { name: /^Konfirmasi/ }).click()
  const receipt = receiptDialog(page)
  await expect(receipt).toBeVisible()
  await receipt.getByRole('button', { name: 'Tutup', exact: true }).last().click()

  // Still offline, the unsent sale counts: the part reads sold out and cannot go in a new cart.
  await expect(tile).toContainText('Habis')
  await tile.click({ force: true }).catch(() => {})
  await expect(page.getByRole('button', { name: /Bayar/ }).last()).toBeDisabled()

  await context.setOffline(false)
  await expect.poll(() => a.stock(ITEMS.sparkPlug.sku, outletId), { timeout: 60_000, intervals: [2_000] }).toBe(0)
  await page.reload()
  await page.getByPlaceholder(t('pos.search.placeholder')).fill(ITEMS.sparkPlug.name)
  await expect(tile).toContainText('Habis')
  await a.m('stock.record', {
    productId,
    outletId,
    stockIn: Math.max(have, 2),
    stockOut: 0,
    kind: 'adjustment',
    reason: 'E2E restore',
  })
})
