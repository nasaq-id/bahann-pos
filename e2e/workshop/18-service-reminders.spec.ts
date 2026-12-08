import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { api, evidence, freshPlate, ITEMS, t } from './helpers'

type Result = { opId: string; status: 'done' | 'failed' | 'retry'; error?: string }

/**
 * Moves one paid note of the workshop test tenant back in time, so its motor is due for a service reminder today.
 * Through the Supabase CLI like scripts/workshop-test-tenant.mjs; only rows of that tenant, by id.
 */
function backdateNote(tenantId: string, noteId: string, days: number) {
  // SUPABASE_PROJECT_REF=local: the local stack the CI run uses (scripts/ci-e2e.sh).
  const target =
    process.env.SUPABASE_PROJECT_REF === 'local'
      ? ['--local']
      : ['--linked', '--project-ref', JSON.parse(readFileSync('supabase/.temp/linked-project.json', 'utf8')).ref]
  const sql =
    `update service_orders set closed_at = closed_at - interval '${days} days', opened_at = opened_at - interval '${days} days' ` +
    `where id = '${noteId}' and tenant_id = '${tenantId}' and status = 'paid'`
  execFileSync('supabase', ['db', 'query', ...target, sql], { stdio: 'pipe' })
}

test('service reminders: a motor due for service is listed with its WhatsApp message, then marked sent', async ({
  page,
}) => {
  test.setTimeout(180_000)
  const a = api(page)
  const { session } = await a.q<{ session: { tenantId: string } }>('auth.me')
  const outletId = await a.outletId()

  // A customer with a WhatsApp number and a motor serviced 70 days ago (the store's interval is 60 days).
  const plate = freshPlate('R')
  const customer = await a.m<{ id: string }>('workshop.customers.create', {
    name: `Pengingat ${plate}`,
    phone: '081234567890',
    enrollAsMember: false,
  })
  const snapshot = await a.q<{ shifts: { id: string; outletId: string; deviceId: string | null }[] }>(
    'workshop.offline.snapshot',
  )
  const shift = snapshot.shifts.find((s) => s.outletId === outletId)!
  const labour = await a.productId(ITEMS.lightService.sku)
  const noteId = randomUUID()
  const at = new Date().toISOString()
  const { results } = await a.m<{ results: Result[] }>('workshop.offline.push', {
    deviceId: 'e2e-reminders',
    ops: [
      {
        kind: 'note.open',
        opId: randomUUID(),
        at,
        note: { id: noteId, outletId, plate, brand: 'Honda', model: 'Beat', customerId: customer.id },
      },
      { kind: 'note.setItem', opId: randomUUID(), at, noteId, productId: labour, quantity: 1, unitPrice: null },
      {
        kind: 'note.payCash',
        opId: randomUUID(),
        at,
        noteId,
        outletId,
        shiftId: shift.id,
        deviceId: shift.deviceId,
        transactionNumber: `E2E-REM-${Date.now()}`,
        amountPaid: ITEMS.lightService.price,
        total: ITEMS.lightService.price,
        lines: [{ productId: labour, quantity: 1, unitPrice: ITEMS.lightService.price }],
      },
    ],
  })
  expect(
    results.map((r) => r.status),
    JSON.stringify(results),
  ).toEqual(['done', 'done', 'done'])
  await a.m('workshop.reminders.saveSettings', { days: 60, km: 2000, message: null })
  backdateNote(session.tenantId, noteId, 70)

  // Listed on Member → Pengingat Servis, ten days late, with the message and the cashier's WhatsApp link.
  await page.goto('/members/reminders')
  const card = page.getByTestId('reminder').filter({ hasText: plate })
  await expect(card).toBeVisible()
  await expect(card).toContainText(t('reminders.late').replace('{n}', '10'))
  await expect(card).toContainText(ITEMS.lightService.name)
  const link = card.getByRole('link', { name: t('reminders.send') })
  const href = (await link.getAttribute('href'))!
  expect(href).toMatch(/^https:\/\/wa\.me\/6281234567890\?text=/)
  const text = decodeURIComponent(href.split('?text=')[1])
  expect(text).toContain(`Halo Pengingat ${plate}`)
  expect(text).toContain(`Motor ${plate}`)

  // The top bar counts it; sending marks it, and it leaves the list.
  const count = (await a.q<{ count: number }>('workshop.reminders.count')).count
  expect(count).toBeGreaterThan(0)
  const popup = page.waitForEvent('popup').catch(() => null)
  await link.click()
  await (await popup)?.close()
  await expect(card).toHaveCount(0)
  expect((await a.q<{ count: number }>('workshop.reminders.count')).count).toBe(count - 1)

  // The customer's page can turn reminders off and on again.
  await page.goto(`/members/${customer.id}`)
  const optOut = page.getByTestId('reminder-optout')
  await optOut.getByRole('button', { name: t('reminders.member.turnOff') }).click()
  await expect(optOut).toContainText(t('reminders.member.off'))
  await optOut.getByRole('button', { name: t('reminders.member.turnOn') }).click()
  await expect(optOut).toContainText(t('reminders.member.on'))

  evidence('service reminder', { plate, noteId, count })
})
