import { expect, test } from '@playwright/test'
import { api, evidence, ITEMS, receiptDialog, t } from './helpers'

test('receipt: sent by WhatsApp straight from the receipt, and the number kept on a customer who had none', async ({
  page,
}) => {
  const a = api(page)
  // A member with no WhatsApp number yet.
  const stamp = Date.now().toString(36).toUpperCase()
  const customer = await a.m<{ id: string; memberCode: string | null }>('workshop.customers.create', {
    name: `Struk WA ${stamp}`,
    phone: null,
    enrollAsMember: true,
  })

  await page.goto('/pos/sales')
  await page
    .getByRole('button', { name: new RegExp(ITEMS.lightService.name) })
    .first()
    .click()
  await page
    .getByRole('button', { name: /^Keranjang/ })
    .first()
    .click()
  const drawer = page
    .locator('div')
    .filter({ has: page.getByRole('heading', { name: /Keranjang/ }) })
    .filter({ has: page.getByRole('button', { name: /^Bayar/ }) })
    .last()
  await drawer.getByRole('button', { name: t('pos.member.pick') }).click()
  const picker = page.getByTestId('member-modal')
  await picker.getByRole('textbox').fill(customer.memberCode ?? `Struk WA ${stamp}`)
  await picker
    .getByRole('button', { name: new RegExp(`Struk WA ${stamp}`) })
    .first()
    .click()
  await drawer.getByRole('button', { name: /Bayar/ }).click()
  await page.getByRole('button', { name: /^Tunai/ }).click()
  await page.getByRole('button', { name: 'Uang Pas' }).click()
  await page.getByRole('button', { name: /^Konfirmasi/ }).click()

  // The receipt offers WhatsApp next to Print; the number is asked for and kept on the customer.
  const receipt = receiptDialog(page)
  await expect(receipt).toBeVisible()
  await receipt.getByTestId('receipt-send-wa').click()
  const send = page.getByRole('dialog', { name: t('transactions.sendReceipt.title') })
  await expect(send.getByLabel(t('transactions.sendReceipt.phone'))).toHaveValue('')
  const keep = send.getByRole('checkbox')
  await expect(keep).toBeChecked()
  await send.getByLabel(t('transactions.sendReceipt.phone')).fill('0812 3450 0019')
  // WhatsApp itself is not opened in the test: the wa.me tab gets a stand-in page.
  await page
    .context()
    .route(/https:\/\/(wa\.me|api\.whatsapp\.com)\//, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: 'WhatsApp' }),
    )
  const popup = page.waitForEvent('popup')
  await send.getByRole('button', { name: t('transactions.sendReceipt.openWa') }).click()
  const wa = await popup
  await wa.waitForURL(/wa\.me\/6281234500019\?text=/)
  expect(decodeURIComponent(wa.url())).toContain(ITEMS.lightService.name)
  await wa.close()
  await expect(send).toBeHidden()
  await expect(receipt, 'the receipt stays open for printing').toBeVisible()

  await expect
    .poll(
      async () =>
        (await a.q<{ customer: { phone: string | null } }>('workshop.customers.detail', { id: customer.id })).customer
          .phone,
    )
    .toBe('081234500019')
  evidence('receipt whatsapp', { customer: customer.id, member: customer.memberCode })
  await receipt.getByRole('button', { name: 'Tutup', exact: true }).last().click()
})
