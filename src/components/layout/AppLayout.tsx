'use client'

import { canOpenRoute } from '@/lib/rbac/routes'
import { useSavedRole } from '@/lib/rbac/useSavedRole'
import { trpc } from '@/lib/trpc/client'
import { ShiftButton } from '@/components/shift/ShiftButton'
import { ReactNode, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Bell, BellRing, CheckCircle, Inbox, Receipt, Settings, Wrench } from 'lucide-react'
import { SidebarToggleIcon } from './SidebarToggleIcon'
import { Sidebar } from './Sidebar'
import { OfflineIndicator } from '@/components/OfflineIndicator'
import { MobileScanFab } from './MobileScanFab'
import { useOpsBadges } from './useOpsBadges'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { SetupGuideProvider } from '@/components/setup/SetupGuideContext'
import { SetupGuidePanel } from '@/components/setup/SetupGuidePanel'
import { SetupTopBarButton } from '@/components/setup/SetupStatus'
import { SetupTourBanner } from '@/components/setup/SetupTourBanner'
import { useSidebarOpen, useSidebarShortcut } from '@/hooks/useSidebarOpen'

interface AppLayoutProps {
  children: ReactNode
}

// Every app page has frosted glass panels over the coloured light, except the first-run setup,
// which has its own full-screen design.
const PLAIN_ROUTES = ['/setup']

// The phone scan button only where scanning leads somewhere (it opens the cashier with the code). Not on the
// transaction list: every row there has a line of buttons the button sat on, and a scan leads away from the list.
const SCAN_ROUTES = ['/dashboard', '/products', '/warehouse', '/pos/notes', '/members']

/** Soft brand-coloured light behind the glass panels. Static, so it costs one paint.
 * It sticks to the top of the scrolling <main>, takes no room, and stays under the page content. */
function GlassBackdrop() {
  return (
    <div aria-hidden className="glass-backdrop pointer-events-none sticky top-0 h-0">
      <div className="absolute inset-x-0 top-0 h-screen overflow-hidden">
        <div className="absolute -left-24 top-24 h-[420px] w-[520px] rounded-full bg-glow-teal opacity-35 blur-[110px]" />
        <div className="absolute right-[-120px] top-[-60px] h-[460px] w-[560px] rounded-full bg-glow-mint opacity-70 blur-[120px]" />
        <div className="absolute bottom-[-160px] left-1/3 h-[420px] w-[620px] rounded-full bg-glow-gold opacity-25 blur-[120px]" />
        <div className="absolute bottom-10 right-10 h-[300px] w-[380px] rounded-full bg-primary opacity-15 blur-[110px]" />
      </div>
    </div>
  )
}

export function AppLayout({ children }: AppLayoutProps) {
  const pathname = usePathname()
  const isGlass = !PLAIN_ROUTES.some((route) => pathname.startsWith(route))
  // Not on Pasang Barcode: a scan there is meant for the item on screen, and the page has its own camera button.
  const showScanFab =
    SCAN_ROUTES.some((route) => pathname.startsWith(route)) && !pathname.startsWith('/products/barcodes')
  const [mobileOpen, setMobileOpen] = useState(false)
  const sidebar = useSidebarOpen()
  useSidebarShortcut(sidebar.toggle)
  const { t } = useLanguage()
  const {
    alertCount,
    pendingApprovalsCount,
    canApprove,
    canUseInventory,
    canUseWorkshop,
    canSeeNotices,
    unreadNotices,
  } = useOpsBadges()
  const role = useSavedRole()
  // A bengkel cashier flips between service notes and the quick cashier all day: one switch for the two (lg+).
  // Everything else is in the sidebar; the page itself carries its title.
  const counters = [
    ...(canUseWorkshop ? [{ href: '/pos/notes', label: t('sidebar.pos.notes'), icon: Wrench }] : []),
    { href: '/pos/sales', label: t('topbar.sales'), icon: Receipt },
  ].filter(({ href }) => role !== null && canOpenRoute(role, href))
  const canOpenSettings = role !== null && canOpenRoute(role, '/settings/payments')
  // Always visible, phone included: an approval keeps a cashier waiting at the counter.
  // Motors due for a service reminder the cashier sends from their own WhatsApp (migration 080).
  const { data: reminders } = trpc.workshop.reminders.count.useQuery(undefined, {
    enabled: canUseWorkshop,
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
    retry: false,
  })
  const reminderCount = reminders?.count ?? 0
  const attention = [
    ...(canSeeNotices
      ? [
          {
            href: '/notices',
            label: t('sidebar.operations.notices'),
            icon: Inbox,
            count: unreadNotices,
            tone: 'bg-red-600',
          },
        ]
      : []),
    ...(canApprove
      ? [
          {
            href: '/approvals',
            label: t('sidebar.operations.approvals'),
            icon: CheckCircle,
            count: pendingApprovalsCount,
            tone: 'bg-red-600',
          },
        ]
      : []),
    ...(canUseWorkshop && reminderCount > 0
      ? [
          {
            href: '/members/reminders',
            label: t('reminders.badge'),
            icon: BellRing,
            count: reminderCount,
            tone: 'bg-primary',
          },
        ]
      : []),
    ...(canUseInventory
      ? [
          {
            href: '/alerts',
            label: t('sidebar.operations.alerts'),
            icon: Bell,
            count: alertCount,
            tone: 'bg-amber-500',
          },
        ]
      : []),
  ]
  const attentionLinks = attention.map(({ href, label, icon: Icon, count, tone }) => (
    <Link
      key={href}
      href={href}
      title={label}
      aria-label={count > 0 ? `${label}: ${count}` : label}
      className={`relative h-10 w-10 items-center justify-center rounded-lg border transition-colors ${
        count > 0 ? 'inline-flex' : 'hidden md:inline-flex'
      } ${
        pathname.startsWith(href)
          ? 'border-primary-hover bg-primary text-white'
          : 'border-border bg-white text-muted hover:bg-surface-soft hover:text-fg'
      }`}
    >
      <Icon className="h-5 w-5" />
      {count > 0 && (
        <span
          className={`absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-bold leading-none text-white ${tone}`}
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  ))

  return (
    <SetupGuideProvider>
      <div className="flex h-screen overflow-hidden bg-white">
        <Sidebar
          mobileOpen={mobileOpen}
          setMobileOpen={setMobileOpen}
          desktopOpen={sidebar.open}
          onToggleDesktop={sidebar.toggle}
          shortcut={sidebar.shortcut}
        />

        <main className="flex-1 overflow-y-auto bg-white" role="main">
          {isGlass && <GlassBackdrop />}
          <header className="glass-bar sticky top-0 z-30 border-b border-border/90 bg-white/95 backdrop-blur-md">
            <div className="flex min-h-16 items-center justify-between gap-3 px-3 sm:px-4 lg:px-6">
              <div className="flex min-w-0 items-center gap-3">
                {/* Phones only: opens the drawer. On desktop the toggle lives in the sidebar header. */}
                <button
                  type="button"
                  onClick={() => setMobileOpen(true)}
                  className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-border bg-white text-muted transition-colors hover:bg-surface-soft hover:text-fg md:hidden"
                  aria-label={t('sidebar.openMenu')}
                >
                  <SidebarToggleIcon className="h-5 w-5" />
                </button>
                {counters.length > 1 && (
                  <nav
                    aria-label={t('topbar.switch')}
                    className="hidden h-10 items-center gap-0.5 rounded-full border border-border bg-white p-1 lg:flex"
                  >
                    {counters.map(({ href, label, icon: Icon }) => {
                      const active = pathname === href || pathname.startsWith(`${href}/`)
                      return (
                        <Link
                          key={href}
                          href={href}
                          aria-current={active ? 'page' : undefined}
                          className={`inline-flex h-full items-center gap-1.5 rounded-full px-3 text-sm font-medium transition-colors ${
                            active ? 'bg-primary text-white' : 'text-muted hover:bg-surface-soft hover:text-fg'
                          }`}
                        >
                          <Icon className="h-4 w-4" aria-hidden />
                          {label}
                        </Link>
                      )
                    })}
                  </nav>
                )}
              </div>

              <div className="flex flex-shrink-0 items-center gap-2">
                <SetupTopBarButton />
                {/* Opening and closing the shift is a modal from here, not a page (owner's request, 4 Dec 2026). */}
                {role !== null && role !== 'super_admin' && <ShiftButton />}
                {attentionLinks}
                {canOpenSettings && (
                  <Link
                    href="/settings/payments"
                    className="hidden h-10 w-10 items-center justify-center rounded-lg border border-border bg-white text-muted transition-colors hover:bg-surface-soft hover:text-fg md:inline-flex"
                    aria-label={t('topbar.settings')}
                  >
                    <Settings className="h-5 w-5" />
                  </Link>
                )}
              </div>
            </div>
          </header>

          <SetupTourBanner />
          <OfflineIndicator quiet={pathname.startsWith('/pos/notes')} />

          {/* relative without a z-index: paints over the backdrop and keeps page modals above the header */}
          {/* With the phone scan button, room below the last card so the button never covers its actions. */}
          <div
            className={`relative min-h-full px-3 pt-3 sm:px-4 sm:pt-4 lg:px-6 lg:pt-5 ${showScanFab ? 'pb-24 md:pb-4 lg:pb-6' : 'pb-3 sm:pb-4 lg:pb-6'} ${isGlass ? 'glass-scope' : ''}`}
          >
            {children}
          </div>
        </main>

        {showScanFab && <MobileScanFab />}
        <SetupGuidePanel />
      </div>
    </SetupGuideProvider>
  )
}
