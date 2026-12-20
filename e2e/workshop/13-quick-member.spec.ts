import { expect, test } from '@playwright/test'
import { api, evidence, ITEMS, MEMBER_PLATE, receiptDialog, t } from './helpers'

test('quick cashier: a member picked for a sale is kept on it, and a labour line earns the stamp', async ({ page }) => {
  const a = api(page)
  const before = await a.lookup(MEMBER_PLATE)
  const member = before.owner!
  const card = before.stampCard!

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
  await picker.getByRole('textbox').fill(member.memberCode ?? member.name)
  await picker
    .getByRole('button', { name: new RegExp(member.name.replace(/[()]/g, '\\$&')) })
    .first()
    .click()
  await expect(picker).toBeHidden()
  await expect(drawer.getByTestId('sale-member')).toContainText(member.name)

  await drawer.getByRole('button', { name: /Bayar/ }).click()
  await page.getByRole('button', { name: /^Tunai/ }).click()
  await page.getByRole('button', { name: 'Uang Pas' }).click()
  await page.getByRole('button', { name: /^Konfirmasi/ }).click()
  const receipt = receiptDialog(page)
  await expect(receipt).toBeVisible()
  const number = (await receipt
    .locator('.receipt-row', { hasText: 'No. Transaksi:' })
    .locator('.receipt-value')
    .textContent())!.trim()

  // The stamp is given only to a sale that carries the customer.
  const filled = card.balance + 1 >= card.required
  await expect
    .poll(async () => (await a.lookup(MEMBER_PLATE)).stampCard!.balance)
    .toBe(filled ? card.balance + 1 - card.required : card.balance + 1)
  const after = await a.lookup(MEMBER_PLATE)
  if (filled) expect(after.vouchers.length).toBe(before.vouchers.length + 1)
  evidence('quick member sale', { number, member: member.memberCode, stamps: [card.balance, after.stampCard!.balance] })

  await receipt.getByRole('button', { name: 'Tutup', exact: true }).last().click()
})
