import { expect, test, type Page } from '@playwright/test'
import { evidence, t } from './helpers'

interface Failure {
  page: string
  what: string
}

/** Every link the sidebar offers this account, folded sections included (they stay in the DOM). */
async function sidebarLinks(page: Page): Promise<string[]> {
  const hrefs = await page
    .locator('aside a[href^="/"]')
    .evaluateAll((links) => links.map((a) => a.getAttribute('href')!))
  return [...new Set(hrefs)].sort()
}

/** tRPC calls that failed while `path` loaded: an HTTP error, or an error entry inside a batched reply. */
function watchApi(page: Page, failures: Failure[], current: () => string) {
  page.on('response', async (res) => {
    if (!res.url().includes('/api/trpc/')) return
    const procedures = decodeURIComponent(new URL(res.url()).pathname.replace('/api/trpc/', ''))
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      /* streamed or empty */
    }
    const entries = Array.isArray(body) ? body : [body]
    const names = procedures.split(',')
    entries.forEach((entry, i) => {
      const error = (
        entry as { error?: { json?: { message?: string; data?: { code?: string; httpStatus?: number } } } } | null
      )?.error?.json
      if (error)
        failures.push({
          page: current(),
          what: `${names[i] ?? procedures}: ${error.data?.code ?? '?'} ${error.message ?? ''}`.trim(),
        })
    })
    if (res.status() >= 500 && !entries.some((e) => (e as { error?: unknown } | null)?.error)) {
      failures.push({ page: current(), what: `${procedures}: HTTP ${res.status()}` })
    }
  })
}

test('sidebar: every menu opens a live page and its API calls answer', async ({ page }) => {
  test.setTimeout(300_000)
  const failures: Failure[] = []
  let current = '/dashboard'
  page.on('pageerror', (err) => failures.push({ page: current, what: `script error: ${err.message}` }))
  watchApi(page, failures, () => current)

  await page.goto('/dashboard')
  const aside = page.locator('aside')
  await expect(aside.getByRole('link', { name: t('sidebar.pos.sales'), exact: true })).toBeAttached()

  // Cashier notices: an icon in the desk top bar, a sidebar item on phones only (the phone top bar hides it at 0).
  // It appears once the notices query answers.
  await expect(aside.locator('a[href="/notices"]')).toBeAttached()
  await expect(aside.locator('a[href="/notices"]')).toBeHidden()

  // The trimmed sidebar (audit 4 Dec 2026): no placeholder Payments page, no one-item Customers group,
  // Profile only through the name at the top, About only from the Help page.
  const links = await sidebarLinks(page)
  expect(links).not.toContain('/payments')
  expect(links).not.toContain('/about')
  await expect(aside.getByRole('button', { name: t('sidebar.group.customers'), exact: true })).toHaveCount(0)
  await expect(aside.getByRole('link', { name: t('sidebar.profile'), exact: true })).toHaveCount(0)
  expect(links).toContain('/members')
  // One Stok menu and one Laporan Penjualan menu, their pages tabs (audit U2, U3).
  for (const gone of ['/pos/history', '/pos/revenue', '/warehouse/reports', '/warehouse/stock', '/warehouse/movements'])
    expect(links).not.toContain(gone)
  expect(links).toContain('/reports/sales')

  const visited: { href: string; status: number; landed: string }[] = []
  // The sidebar's pages, then every tab those pages offer (Stok, Laporan Penjualan).
  const queue = [...links]
  for (let i = 0; i < queue.length; i++) {
    const href = queue[i]
    current = href
    const res = await page.goto(href, { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {
      /* polling pages never go idle */
    })
    const status = res?.status() ?? 0
    const landed = new URL(page.url()).pathname
    visited.push({ href, status, landed })
    if (status >= 400) failures.push({ page: href, what: `HTTP ${status}` })
    if (
      await page
        .getByText('This page could not be found')
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      failures.push({ page: href, what: 'shows a not-found page' })
    }
    if (landed === '/login') failures.push({ page: href, what: 'sent back to login' })
    const tabs = await page
      .getByTestId('page-tabs')
      .locator('a[href^="/"]')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href')!))
    for (const tab of tabs) if (!queue.includes(tab)) queue.push(tab)
  }

  // Old bookmarks land on the page that replaced them: the removed Payments page on Transaksi, the three sales
  // reports (audit U2) on their tabs of Laporan Penjualan.
  for (const [from, to] of [
    ['/payments', '/transactions'],
    ['/pos/history', '/reports/history'],
    ['/pos/revenue', '/reports/daily'],
    ['/warehouse/reports', '/reports/sales'],
  ]) {
    current = from
    await page.goto(from)
    await expect(page).toHaveURL(new RegExp(`${to}$`))
  }

  evidence('sidebar links', { count: visited.length, visited })
  expect(failures, failures.map((f) => `${f.page} → ${f.what}`).join('\n')).toEqual([])
})
