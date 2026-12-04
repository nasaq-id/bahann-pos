import { expect, test, type Page } from '@playwright/test'
import { evidence, t } from './helpers'

interface Failure { page: string; what: string }

/** Every link the sidebar offers this account, folded sections included (they stay in the DOM). */
async function sidebarLinks(page: Page): Promise<string[]> {
  const hrefs = await page.locator('aside a[href^="/"]').evaluateAll((links) => links.map((a) => a.getAttribute('href')!))
  return [...new Set(hrefs)].sort()
}

/** tRPC calls that failed while `path` loaded: an HTTP error, or an error entry inside a batched reply. */
function watchApi(page: Page, failures: Failure[], current: () => string) {
  page.on('response', async (res) => {
    if (!res.url().includes('/api/trpc/')) return
    const procedures = decodeURIComponent(new URL(res.url()).pathname.replace('/api/trpc/', ''))
    let body: unknown = null
    try { body = await res.json() } catch { /* streamed or empty */ }
    const entries = Array.isArray(body) ? body : [body]
    const names = procedures.split(',')
    entries.forEach((entry, i) => {
      const error = (entry as { error?: { json?: { message?: string; data?: { code?: string; httpStatus?: number } } } } | null)?.error?.json
      if (error) failures.push({ page: current(), what: `${names[i] ?? procedures}: ${error.data?.code ?? '?'} ${error.message ?? ''}`.trim() })
    })
    if (res.status() >= 500 && !entries.some((e) => (e as { error?: unknown } | null)?.error)) {
      failures.push({ page: current(), what: `${procedures}: HTTP ${res.status()}` })
    }
  })
}

test('sidebar: every menu opens a live page and its API calls answer', async ({ page }) => {
  const failures: Failure[] = []
  let current = '/dashboard'
  page.on('pageerror', (err) => failures.push({ page: current, what: `script error: ${err.message}` }))
  watchApi(page, failures, () => current)

  await page.goto('/dashboard')
  const aside = page.locator('aside')
  await expect(aside.getByRole('link', { name: t('sidebar.pos.sales'), exact: true })).toBeAttached()

  // The trimmed sidebar (audit 4 Dec 2026): no placeholder Payments page, no one-item Customers group,
  // Profile only through the name at the top, About only from the Help page.
  const links = await sidebarLinks(page)
  expect(links).not.toContain('/payments')
  expect(links).not.toContain('/about')
  await expect(aside.getByRole('button', { name: t('sidebar.group.customers'), exact: true })).toHaveCount(0)
  await expect(aside.getByRole('link', { name: t('sidebar.profile'), exact: true })).toHaveCount(0)
  expect(links).toContain('/members')

  const visited: { href: string; status: number; landed: string }[] = []
  for (const href of links) {
    current = href
    const res = await page.goto(href, { waitUntil: 'domcontentloaded' })
    await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => { /* polling pages never go idle */ })
    const status = res?.status() ?? 0
    const landed = new URL(page.url()).pathname
    visited.push({ href, status, landed })
    if (status >= 400) failures.push({ page: href, what: `HTTP ${status}` })
    if (await page.getByText('This page could not be found').first().isVisible().catch(() => false)) {
      failures.push({ page: href, what: 'shows a not-found page' })
    }
    if (landed === '/login') failures.push({ page: href, what: 'sent back to login' })
  }

  // Old bookmarks of the removed Payments page land on Transaksi.
  current = '/payments'
  await page.goto('/payments')
  await expect(page).toHaveURL(/\/transactions$/)

  evidence('sidebar links', { count: visited.length, visited })
  expect(failures, failures.map((f) => `${f.page} → ${f.what}`).join('\n')).toEqual([])
})
