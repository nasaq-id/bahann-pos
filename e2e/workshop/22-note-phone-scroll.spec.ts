import { expect, test } from '@playwright/test'
import { api, freshPlate, ITEMS, itemRow, openNoteViaDialog, t } from './helpers'

test.use({ viewport: { width: 390, height: 844 } })

test('phone: each line added to a note scrolls clear of the total bar', async ({ page }) => {
  const plate = freshPlate('SC')
  const noteId = await openNoteViaDialog(page, plate, {
    brand: 'Honda',
    model: 'Beat',
    odometer: '15420',
    complaint: 'Servis rutin, rem belakang bunyi, lampu sein kiri mati',
  })
  for (const item of [ITEMS.lightService, ITEMS.oilChange, ITEMS.oil, ITEMS.sparkPlug]) {
    // A short search, as a cashier types it: several matches, and the list closes once one is picked.
    await page.getByPlaceholder(t('workshop.note.searchItem')).fill(item.name.slice(0, 2))
    await page
      .getByRole('button', { name: new RegExp(item.name) })
      .first()
      .click()
    await expect(itemRow(page, item.name)).toBeVisible()
    // Where the cashier sees it once the scroll has settled, without scrolling by hand.
    await page.waitForTimeout(1_200)
    expect(
      await page.evaluate((sku) => {
        const rows = [...document.querySelectorAll<HTMLElement>('[data-note-line]')]
        const row = rows.find((r) => r.textContent?.includes(sku)) ?? rows[rows.length - 1]
        const bar = [
          ...document.querySelectorAll<HTMLElement>('[data-note-total-bar], .glass-bar.sticky.bottom-0'),
        ].pop()
        if (!row || !bar) return -1
        return bar.getBoundingClientRect().top - row.getBoundingClientRect().bottom
      }, item.name),
      `line ${item.name} below the total bar`,
    ).toBeGreaterThanOrEqual(0)
    // The search stays on screen for the next item.
    const box = await page.getByPlaceholder(t('workshop.note.searchItem')).boundingBox()
    expect(box && box.y >= 0 && box.y + box.height <= 844, 'search box on screen').toBe(true)
  }
  // Stuck at the very top of the scrolling area: no strip above it where lines show through.
  const gap = await page.evaluate(() => {
    const search = document.querySelector<HTMLElement>('[data-note-search]')
    let box = search?.parentElement ?? null
    while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    if (!search || !box) return -1
    return search.getBoundingClientRect().top - box.getBoundingClientRect().top
  })
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThanOrEqual(1)
  await api(page).m('workshop.notes.cancel', { id: noteId, reason: 'E2E phone scroll' })
})
