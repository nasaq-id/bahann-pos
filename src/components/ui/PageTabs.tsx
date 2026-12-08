'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ComponentType } from 'react'

export interface PageTab {
  href: string
  label: string
  icon?: ComponentType<{ className?: string }>
}

/**
 * Pages that belong together shown as tabs above them (Laporan Penjualan, Stok), one page per tab, so each keeps its
 * own address, filters and exports. With one tab left for the role there is nothing to choose and nothing is shown.
 */
export function PageTabs({ tabs, label }: { tabs: PageTab[]; label: string }) {
  const pathname = usePathname()
  if (tabs.length < 2) return null
  // The tab whose address matches the most of the path: /members/reminders is Pengingat, not Member.
  const activeHref = tabs
    .map((tab) => tab.href)
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length)[0]

  return (
    <nav
      aria-label={label}
      data-testid="page-tabs"
      className="-mx-4 mb-4 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:mb-6 md:px-0"
    >
      <div className="inline-flex min-w-max gap-1 rounded-full bg-neutral-100 p-1">
        {tabs.map(({ href, label: text, icon: Icon }) => {
          const active = href === activeHref
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? 'page' : undefined}
              className={`flex h-10 items-center gap-2 whitespace-nowrap rounded-full px-4 text-sm font-semibold transition-colors ${
                active ? 'bg-primary text-white shadow-sm' : 'text-neutral-700 hover:text-neutral-950'
              }`}
            >
              {Icon && <Icon className="h-4 w-4" />}
              {text}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
