import { expect, test } from '@playwright/test'
import { api, evidence, t } from './helpers'

test('adding a product: a USB scan fills the barcode field wherever the cursor is, and its Enter does not save', async ({
  page,
}) => {
  const a = api(page)
  const stamp = Date.now().toString(36).toUpperCase()
  const code = `899${Date.now().toString().slice(-10)}`
  const name = `Scan Barcode ${stamp}`

  await page.goto('/products')
  await page
    .getByRole('button', { name: /^Tambah$/ })
    .first()
    .click()
  const form = page.getByRole('dialog', { name: t('products.form.titleNew') })
  await expect(form).toBeVisible()
  const nameField = form.getByLabel(t('products.form.name'))
  await nameField.fill(name)

  // The scanner types like a keyboard, a few ms per key, then Enter; the cursor is still in the name field.
  await nameField.focus()
  await page.keyboard.type(code, { delay: 5 })
  await page.keyboard.press('Enter')
  await expect(form.getByTestId('product-barcode')).toHaveValue(code)
  await expect(nameField, 'the name keeps what was typed before the scan').toHaveValue(name)
  await expect(form, 'the scanner Enter does not save the product').toBeVisible()
  await expect(form.getByText(t('products.form.barcodeScanned'))).toBeVisible()

  // Typed by hand in the barcode field, Enter stays there too.
  const barcode = form.getByTestId('product-barcode')
  await barcode.fill('')
  await barcode.pressSequentially(code, { delay: 120 })
  await barcode.press('Enter')
  await expect(form).toBeVisible()
  await expect(barcode).toHaveValue(code)

  await form.locator('#product-sku').fill(`SCAN-${stamp}`)
  await form.getByRole('button', { name: t('products.form.save') }).click()
  await expect(form).toBeHidden()
  const saved = await a.q<{ products: { id: string; sku: string; barcode: string | null }[] }>('products.getAll', {
    search: `SCAN-${stamp}`,
    limit: 5,
  })
  const row = saved.products.find((p) => p.sku === `SCAN-${stamp}`)
  expect(row?.barcode).toBe(code)
  await a.m('products.delete', { id: row!.id })
  evidence('product barcode scan', { sku: `SCAN-${stamp}`, barcode: code })
})
