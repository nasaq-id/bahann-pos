import { expect, test } from '@playwright/test'
import { cashierAccount, cashierPage, ensureCashier } from './cashier'
import { evidence, t } from './helpers'
import { trpcMutation, trpcQuery } from './trpc'

test('shift: opened and closed from the top bar, a blind count shows the difference afterwards', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000)
  test.skip(!cashierAccount().password, 'Set WORKSHOP_CASHIER_PASSWORD in e2e/.env.workshop')
  await ensureCashier(page)
  const { context, page: cashier } = await cashierPage(browser, baseURL!)

  // A shift left open by an earlier failed run is closed first, so the test starts from none.
  for (const left of await trpcQuery<{ id: string }[]>(context.request, 'shifts.myOpen')) {
    await trpcMutation(context.request, 'shifts.submit', { shiftId: left.id, actualCash: 0 })
  }

  // The old page address opens the modal on the cashier's start page.
  await cashier.goto('/eod')
  await expect(cashier).toHaveURL(/\/pos\/sales$/)
  const modal = cashier.getByTestId('shift-modal')
  await expect(modal).toBeVisible()
  await expect(cashier.getByTestId('shift-button')).toHaveAttribute('aria-label', t('shift.buttonClosed'))

  // Open with Rp50.000 in the drawer, one tap on the store's amounts; a cashier cannot change those amounts.
  await expect(modal.getByTestId('shift-presets-edit')).toHaveCount(0)
  await modal
    .getByRole('group', { name: t('shift.presets') })
    .getByRole('button', { name: '50rb', exact: true })
    .click()
  await expect(modal.getByLabel(t('shift.openingCash'))).toHaveValue('50.000')
  await modal.getByRole('button', { name: t('shift.open') }).click()
  await expect(modal.getByLabel(t('shift.counted'))).toBeVisible()
  await expect(modal).toContainText('Rp 50.000')
  await expect(cashier.getByTestId('shift-button')).toHaveAttribute('aria-label', t('shift.buttonOpen'))

  // Blind count: no expected amount before closing. Rp45.000 counted, Rp5.000 short.
  await expect(modal.getByTestId('shift-difference')).toHaveCount(0)
  await modal.getByLabel(t('shift.counted')).fill('45000')
  await modal.getByRole('button', { name: t('shift.close') }).click()
  await expect(modal.getByTestId('shift-difference')).toHaveText(/-\s?Rp\s?5\.000/)
  await expect(modal).toContainText(t('shift.pendingApproval'))
  await modal.getByRole('button', { name: t('shift.done') }).click()
  await expect(modal).toBeHidden()
  await expect(cashier.getByTestId('shift-button')).toHaveAttribute('aria-label', t('shift.buttonClosed'))

  // The owner sees it waiting for approval, with the counted and expected cash.
  const { shifts } = await trpcQuery<{
    shifts: { status: string; actual_cash: number; expected_cash: number; cashier: { email: string } }[]
  }>(page.request, 'shifts.list', { status: 'pending_approval', limit: 5 })
  const mine = shifts.find((s) => s.cashier?.email === cashierAccount().email) as
    ((typeof shifts)[number] & { id: string }) | undefined
  expect(mine).toMatchObject({ actual_cash: 45000, expected_cash: 50000 })
  evidence('shift modal', { status: mine?.status, counted: mine?.actual_cash, expected: mine?.expected_cash })

  // The cashier can open the next shift straight away (migration 076), and the owner marks the difference checked.
  await trpcMutation(context.request, 'shifts.open', {
    outletId: (await trpcQuery<{ outlets: { id: string }[] }>(context.request, 'outlets.getAll')).outlets[0].id,
    openingCash: 0,
  })
  for (const left of await trpcQuery<{ id: string }[]>(context.request, 'shifts.myOpen')) {
    await trpcMutation(context.request, 'shifts.submit', { shiftId: left.id, actualCash: 0 })
  }
  await trpcMutation(page.request, 'shifts.approve', { shiftId: mine!.id, action: 'approve' })
  const after = await trpcQuery<{ shifts: { id: string }[] }>(page.request, 'shifts.list', {
    status: 'pending_approval',
    limit: 20,
  })
  expect(after.shifts.map((s) => s.id)).not.toContain(mine!.id)
  await context.close()
})
