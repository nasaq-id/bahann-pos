'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ReactNode, useEffect, useState } from 'react'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { logger } from '@/lib/logger'
import { usePWA } from '@/lib/pwa/PWAContext'
import {
  hasPermission,
  hasAnyPermission,
  PERMISSIONS,
  LEGACY_ROLE_MAP,
  getRoleDisplayName,
} from '@/lib/rbac/permissions'
import { trpc } from '@/lib/trpc/client'
import { useOpsBadges } from './useOpsBadges'
import {
  Inbox,
  LayoutDashboard,
  Package,
  BarChart3,
  ShoppingCart,
  DollarSign,
  ArrowLeftRight,
  CreditCard,
  Ticket,
  Bell,
  Tag,
  Store,
  MapPin,
  Users,
  Shield,
  Star,
  HelpCircle,
  LogOut,
  Download,
  Settings,
  ChevronDown,
  Crown,
  Receipt,
  CheckCircle,
  Wrench,
  IdCard,
} from 'lucide-react'
import { SidebarToggleIcon } from './SidebarToggleIcon'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { SetupBrand, SetupRailButton } from '@/components/setup/SetupStatus'
import { useSetupGuide } from '@/components/setup/SetupGuideContext'
import { GUIDE_ICON } from '@/components/setup/setupSteps'

function SidebarItem({
  href,
  icon,
  label,
  badge,
  isCollapsed,
  activePrefix,
  phoneOnly,
}: {
  href: string
  icon: ReactNode
  label: string
  badge?: string
  isCollapsed: boolean
  /** Also active under this path, for an item whose page has tabs (Stok, Laporan Penjualan). */
  activePrefix?: string
  /** Listed on phones only: from md up the top bar always shows it. */
  phoneOnly?: boolean
}) {
  const pathname = usePathname()
  const isActive =
    pathname === href ||
    pathname.startsWith(href + '/') ||
    (!!activePrefix && (pathname === activePrefix || pathname.startsWith(activePrefix + '/')))

  // On the icon rail the label lives in the tooltip and the accessible name; a count becomes a dot.
  const railLabel = badge ? `${label} (${badge})` : label

  return (
    <Link
      href={href}
      title={isCollapsed ? railLabel : undefined}
      aria-label={isCollapsed ? railLabel : undefined}
      aria-current={isActive ? 'page' : undefined}
      className={`
        group relative flex items-center rounded-lg text-[14px] font-medium
        transition-colors duration-150 ${phoneOnly ? 'md:hidden' : ''}
        ${isCollapsed ? 'mx-auto h-10 w-10 justify-center' : 'gap-3 px-3 py-2.5 md:py-2'}
        ${isActive ? 'bg-primary/[0.09] text-primary-hover' : 'text-muted hover:bg-fg/[0.05] hover:text-fg'}
      `}
    >
      <span
        className={`flex-shrink-0 [&>svg]:h-[18px] [&>svg]:w-[18px] ${isActive ? 'text-primary' : 'opacity-80 group-hover:opacity-100'}`}
      >
        {icon}
      </span>
      {!isCollapsed && (
        <>
          <span className="min-w-0 flex-1 truncate whitespace-nowrap">{label}</span>
          {badge && (
            <span className="flex-shrink-0 rounded-full bg-fg px-2 py-0.5 text-xs font-bold text-white">{badge}</span>
          )}
        </>
      )}
      {isCollapsed && badge && (
        <span
          aria-hidden="true"
          className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-600 ring-2 ring-white"
        />
      )}
    </Link>
  )
}

function SidebarSection({
  sectionKey,
  title,
  children,
  isCollapsed,
  activePaths = [],
  badge = 0,
}: {
  sectionKey: string
  title: string
  children: ReactNode
  isCollapsed: boolean
  activePaths?: string[]
  /** Shown on the heading while the section is folded, so a count inside is not hidden. */
  badge?: number
}) {
  const pathname = usePathname()
  const isActiveSection = activePaths.some((p) => pathname === p || pathname.startsWith(p + '/'))
  const [isOpen, setIsOpen] = useState(isActiveSection)

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(`sidebar_section_${sectionKey}`)
      if (saved !== null) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setIsOpen(saved === 'true')
      } else if (isActiveSection) {
        setIsOpen(true)
      }
    }
  }, [sectionKey, isActiveSection])

  const toggle = () => {
    const next = !isOpen
    setIsOpen(next)
    if (typeof window !== 'undefined') {
      localStorage.setItem(`sidebar_section_${sectionKey}`, String(next))
    }
  }

  if (isCollapsed) {
    return (
      <div className="mb-1">
        <div className="mx-auto my-1.5 h-px w-6 bg-border" />
        <div className="space-y-0.5">{children}</div>
      </div>
    )
  }

  return (
    <div className="mb-1">
      <button
        onClick={toggle}
        className="w-full flex items-center justify-between px-3 py-1.5 group hover:bg-fg/[0.04] rounded-md transition-colors"
      >
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-soft transition-colors group-hover:text-muted">
          {title}
        </span>
        <span className="flex items-center gap-2">
          {!isOpen && badge > 0 && (
            <span className="rounded-full bg-fg px-2 py-0.5 text-xs font-bold text-white">{badge}</span>
          )}
          <ChevronDown
            className={`h-3.5 w-3.5 text-border-strong transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
          />
        </span>
      </button>
      <div
        className={`overflow-hidden transition-all duration-200 ${isOpen ? 'max-h-96 opacity-100' : 'max-h-0 opacity-0'}`}
      >
        <div className="space-y-0.5 pb-1">{children}</div>
      </div>
    </div>
  )
}

const PLAN_BADGE: Record<string, string> = {
  free: 'bg-gray-100 text-gray-600',
  warung: 'bg-green-100 text-green-700',
  starter: 'bg-blue-100 text-blue-700',
  professional: 'bg-purple-100 text-purple-700',
  business: 'bg-orange-100 text-orange-700',
  enterprise: 'bg-red-100 text-red-700',
  custom: 'bg-primary/10 text-primary',
}
const PLAN_LABEL: Record<string, string> = {
  free: 'Gratis',
  warung: 'Warung',
  starter: 'Starter',
  professional: 'Pro',
  business: 'Business',
  enterprise: 'Enterprise',
  custom: 'Custom',
}

interface SidebarProps {
  mobileOpen: boolean
  setMobileOpen: (open: boolean) => void
  desktopOpen?: boolean
  /** Flips the desktop sidebar between expanded and the icon rail. */
  onToggleDesktop?: () => void
  /** Keyboard shortcut shown in the toggle's tooltip, e.g. 'Ctrl+B'. */
  shortcut?: string
}

export function Sidebar({
  mobileOpen,
  setMobileOpen,
  desktopOpen = true,
  onToggleDesktop,
  shortcut = 'Ctrl+B',
}: SidebarProps) {
  const pathname = usePathname()
  const { t } = useLanguage()
  const { canInstall, isInstalled, install } = usePWA()
  const [userName, setUserName] = useState('User')
  const [userEmail, setUserEmail] = useState('')
  const [userRole, setUserRole] = useState('user')
  const isCollapsed = !desktopOpen
  const [showLogoutModal, setShowLogoutModal] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const { data: planData } = trpc.auth.getPlan.useQuery(undefined, { retry: false, staleTime: 5 * 60 * 1000 })
  const {
    alertCount,
    pendingApprovalsCount,
    canApprove,
    canUseInventory,
    canUseWorkshop,
    canSeeNotices,
    unreadNotices,
  } = useOpsBadges()
  const setupGuide = useSetupGuide()
  // The store's own name and logo when its owner set them (Pengaturan → Jenis Usaha), else Laku POS.
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const brandName = branding?.displayName || 'Laku POS'
  const brandLogo = branding?.logoUrl || '/logo.svg'

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const user = localStorage.getItem('user')
      if (user) {
        try {
          const u = JSON.parse(user)
          // eslint-disable-next-line react-hooks/set-state-in-effect
          setUserName(u.name || 'User')
          setUserEmail(u.email || '')
          setUserRole(u.role || 'user')
        } catch (error) {
          logger.error('Failed to parse user data', error)
        }
      }
    }
  }, [])

  useEffect(() => {
    setMobileOpen(false)
  }, [pathname, setMobileOpen])

  const logoutMutation = trpc.auth.logout.useMutation()

  const confirmLogout = async () => {
    try {
      await logoutMutation.mutateAsync()
    } catch {
      /* server cleanup best-effort */
    }
    localStorage.removeItem('auth_token')
    localStorage.removeItem('user')
    window.location.href = '/login'
  }

  const getRoleBadge = (roleKey: string) => {
    const displayName = getRoleDisplayName(roleKey)
    switch (roleKey) {
      case 'OWNER':
        return { label: displayName, color: 'bg-purple-100 text-purple-700' }
      case 'ADMIN_TENANT':
        return { label: displayName, color: 'bg-red-100 text-red-700' }
      case 'AREA_MANAGER':
        return { label: displayName, color: 'bg-blue-100 text-blue-700' }
      case 'STORE_MANAGER':
        return { label: displayName, color: 'bg-yellow-100 text-yellow-700' }
      case 'CASHIER':
        return { label: displayName, color: 'bg-green-100 text-green-700' }
      case 'AUDITOR':
        return { label: displayName, color: 'bg-gray-100 text-gray-600' }
      default:
        return { label: displayName, color: 'bg-gray-100 text-gray-600' }
    }
  }

  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === 'undefined') {
      return false
    }

    return window.matchMedia('(max-width: 767px)').matches
  })
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)')
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])

  const userRoleKey = LEGACY_ROLE_MAP[userRole] || userRole
  const roleBadge = getRoleBadge(userRoleKey)
  const userInitial = userName.charAt(0).toUpperCase()
  const plan = planData?.plan || 'free'
  const showCollapsed = isCollapsed && !isMobile
  const isSuperAdmin = userRoleKey === 'OWNER'

  // Superadmin is a platform role, not a selling role. Unless they are
  // impersonating a tenant, the sidebar shows only the platform surface —
  // tenant features are reached by impersonating a tenant, which is audited.
  // Read from the server session rather than localStorage so the answer cannot
  // drift from what the API would actually allow.
  const { data: impersonationState } = trpc.impersonation.current.useQuery(undefined, {
    staleTime: 15_000,
    retry: false,
  })
  const isImpersonating = impersonationState?.impersonating === true
  const isPlatformView = isSuperAdmin && !isImpersonating

  const canManageProducts = hasAnyPermission(userRole, [PERMISSIONS.PRODUCT_MANAGE, PERMISSIONS.PRODUCT_VIEW])
  const canManageOutlets = hasPermission(userRole, PERMISSIONS.SETTINGS_MANAGE)
  const canManagePromotions = hasAnyPermission(userRole, [PERMISSIONS.PRICE_MANAGE, PERMISSIONS.SETTINGS_MANAGE])
  const canManageSettings = hasAnyPermission(userRole, [PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.USER_MANAGE])
  const canViewReports = hasPermission(userRole, PERMISSIONS.REPORT_OUTLET_VIEW)
  const canViewAudit = hasPermission(userRole, PERMISSIONS.AUDIT_VIEW)
  const canManageUsers = hasPermission(userRole, PERMISSIONS.USER_MANAGE)

  return (
    <>
      {/* Mobile backdrop */}
      {mobileOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-black/40 backdrop-blur-sm"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <aside
        className={`
        w-72 ${isCollapsed ? 'md:w-[60px]' : 'md:w-64'}
        h-screen overflow-hidden bg-white border-r border-border
        flex-shrink-0 fixed md:relative z-50
        transition-[width,transform] duration-200 ease-out motion-reduce:transition-none
        ${mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0'}
      `}
      >
        {/* The column keeps the final width at once while the aside animates and clips it, so labels
            never wrap or squeeze mid-animation. Widths are 1px less than the aside's for its border. */}
        <div className={`flex h-full w-full flex-col ${isCollapsed ? 'md:w-[59px]' : 'md:w-[255px]'}`}>
          <div
            className={`group/header flex h-14 flex-shrink-0 items-center ${showCollapsed ? 'justify-center' : 'justify-between gap-2 pl-4 pr-2.5'}`}
          >
            {showCollapsed ? (
              // Icon rail: the logo shows at rest; hovering the header (or focusing the button) swaps it for the expand button.
              <div className="relative h-8 w-8">
                <img
                  src={brandLogo}
                  alt={brandName}
                  className="h-8 w-8 rounded-md object-contain p-1 transition-opacity duration-150 group-hover/header:opacity-0 group-focus-within/header:opacity-0"
                />
                <button
                  type="button"
                  onClick={onToggleDesktop}
                  aria-label={t('sidebar.expand')}
                  title={`${t('sidebar.expand')} (${shortcut})`}
                  aria-keyshortcuts="Control+B Meta+B"
                  className="absolute inset-0 flex items-center justify-center rounded-md text-muted opacity-0 transition-[opacity,background-color,color] duration-150 hover:bg-fg/[0.06] hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 group-hover/header:opacity-100"
                >
                  <SidebarToggleIcon className="h-[18px] w-[18px]" />
                </button>
              </div>
            ) : (
              <>
                <SetupBrand logo={brandLogo} name={brandName} />
                <button
                  type="button"
                  onClick={onToggleDesktop}
                  aria-label={t('sidebar.collapse')}
                  title={`${t('sidebar.collapse')} (${shortcut})`}
                  aria-keyshortcuts="Control+B Meta+B"
                  className="hidden h-8 w-8 flex-shrink-0 items-center justify-center rounded-md text-muted-soft transition-colors duration-150 hover:bg-fg/[0.06] hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 md:inline-flex"
                >
                  <SidebarToggleIcon className="h-[18px] w-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  className="md:hidden rounded-md p-2 text-muted-soft transition-colors hover:bg-fg/[0.06] hover:text-fg"
                  aria-label={t('sidebar.closeMenu')}
                >
                  <SidebarToggleIcon className="h-5 w-5" />
                </button>
              </>
            )}
          </div>

          {!showCollapsed && (
            <div className="mx-3 mt-1 rounded-lg border border-border/80 bg-white/80 p-3">
              <div className="mb-3 flex items-start justify-between gap-3">
                <Link
                  href="/profile"
                  className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg bg-primary text-lg font-bold text-white transition-opacity hover:opacity-90"
                >
                  {userInitial}
                </Link>
                <div className="min-w-0 flex-1">
                  <Link href="/profile" className="block group">
                    <p className="truncate text-[15px] font-semibold leading-tight text-fg group-hover:underline">
                      {userName}
                    </p>
                    <p className="truncate text-[13px] text-muted-soft">{userEmail}</p>
                  </Link>
                </div>
                <button
                  onClick={() => setShowLogoutModal(true)}
                  title={t('sidebar.logout')}
                  className="rounded-lg p-2 text-muted-soft transition-colors hover:bg-red-50 hover:text-red-600"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${roleBadge.color}`}>
                  {isPlatformView ? t('sidebar.superAdmin') : roleBadge.label}
                </span>
                <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${PLAN_BADGE[plan] || PLAN_BADGE.free}`}>
                  {PLAN_LABEL[plan] || 'Gratis'}
                </span>
              </div>
            </div>
          )}

          {showCollapsed && (
            <div className="flex flex-col items-center py-2">
              <Link
                href="/profile"
                className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-sm font-bold text-white transition-opacity hover:opacity-90"
                title={userName}
                aria-label={userName}
              >
                {userInitial}
              </Link>
              <SetupRailButton />
            </div>
          )}

          <nav
            className={`flex-1 overflow-y-auto overflow-x-hidden py-2 space-y-0.5 ${showCollapsed ? 'px-2 [scrollbar-width:none]' : 'px-3'}`}
            role="navigation"
            aria-label="Menu navigasi"
          >
            {/* ═══ SUPERADMIN PANEL — distinct section at top ═══ */}
            {isSuperAdmin && (
              <>
                {!showCollapsed ? (
                  <div className="mb-2 mx-1 p-3 rounded-xl bg-purple-50 border border-purple-200">
                    <div className="flex items-center gap-2 mb-2">
                      <Crown className="w-4 h-4 text-purple-600" />
                      <span className="text-xs font-bold text-purple-600 uppercase tracking-widest">Platform</span>
                    </div>
                    <div className="space-y-0.5">
                      <SidebarItem href="/admin" icon={<Crown />} label={t('sidebar.adminPanel')} isCollapsed={false} />
                      <SidebarItem
                        href="/admin/tenants"
                        icon={<Users />}
                        label={t('sidebar.adminTenants')}
                        isCollapsed={false}
                      />
                      <SidebarItem href="/admin/roles" icon={<Shield />} label="Kelola Role" isCollapsed={false} />
                      <SidebarItem
                        href="/admin/payments"
                        icon={<CreditCard />}
                        label={t('sidebar.adminPayments')}
                        isCollapsed={false}
                      />
                      <SidebarItem href="/admin/leads" icon={<Inbox />} label="Pesan Masuk" isCollapsed={false} />
                      <SidebarItem
                        href="/admin/settings"
                        icon={<Settings />}
                        label={t('sidebar.adminSettings')}
                        isCollapsed={false}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="mb-1">
                    <div className="h-px bg-purple-300 mx-3 mb-1" />
                    <SidebarItem href="/admin" icon={<Crown />} label={t('sidebar.adminPanel')} isCollapsed={true} />
                    <SidebarItem
                      href="/admin/tenants"
                      icon={<Users />}
                      label={t('sidebar.adminTenants')}
                      isCollapsed={true}
                    />
                    <SidebarItem href="/admin/roles" icon={<Shield />} label="Kelola Role" isCollapsed={true} />
                    <SidebarItem
                      href="/admin/payments"
                      icon={<CreditCard />}
                      label={t('sidebar.adminPayments')}
                      isCollapsed={true}
                    />
                    <SidebarItem href="/admin/leads" icon={<Inbox />} label="Pesan Masuk" isCollapsed={true} />
                    <SidebarItem
                      href="/admin/settings"
                      icon={<Settings />}
                      label={t('sidebar.adminSettings')}
                      isCollapsed={true}
                    />
                    <div className="h-px bg-purple-300 mx-3 mt-1" />
                  </div>
                )}
              </>
            )}

            {/* ═══ TENANT SURFACES — a platform superadmin sees only the platform
                panel; tenant features are reached by impersonating a tenant. ═══ */}
            {!isPlatformView && (
              <>
                {/* ═══ SHARED: Dashboard ═══ */}
                {/* The dashboard is the store's money at a glance; a cashier starts at the counter instead. */}
                {canViewReports && (
                  <div className={`${showCollapsed ? 'mb-1' : 'mb-2'}`}>
                    <SidebarItem
                      href="/dashboard"
                      icon={<LayoutDashboard />}
                      label={t('sidebar.dashboard')}
                      isCollapsed={showCollapsed}
                    />
                  </div>
                )}

                {/* Grouped by the job, as POS back offices are (Square, majoo, Moka). Stock alerts, approvals and the
                cashier notices live in the top bar with their counts; the sidebar lists them for someone the top bar
                does not show them to (a cashier follows a request on Persetujuan), and on phones, where the top bar
                shows them only while their count is above 0. */}

                {/* ═══ SELL ═══ */}
                <SidebarSection
                  sectionKey="sell"
                  title={t('sidebar.group.sell')}
                  isCollapsed={showCollapsed}
                  activePaths={['/pos/sales', '/pos/notes', '/members']}
                >
                  <SidebarItem
                    href="/pos/sales"
                    icon={<ShoppingCart />}
                    label={t('sidebar.pos.sales')}
                    isCollapsed={showCollapsed}
                  />
                  {canUseWorkshop && (
                    <>
                      <SidebarItem
                        href="/pos/notes"
                        icon={<Wrench />}
                        label={t('sidebar.pos.notes')}
                        isCollapsed={showCollapsed}
                      />
                      <SidebarItem
                        href="/members"
                        icon={<IdCard />}
                        label={t('sidebar.pos.members')}
                        isCollapsed={showCollapsed}
                      />
                    </>
                  )}
                </SidebarSection>

                {/* ═══ SALES — what was sold and paid, its promotions, the day's close ═══ */}
                <SidebarSection
                  sectionKey="sales"
                  title={t('sidebar.group.sales')}
                  isCollapsed={showCollapsed}
                  activePaths={['/transactions', '/promotions', '/approvals', '/notices']}
                  badge={canApprove ? 0 : pendingApprovalsCount}
                >
                  <SidebarItem
                    href="/transactions"
                    icon={<ArrowLeftRight />}
                    label={t('sidebar.operations.transactions')}
                    isCollapsed={showCollapsed}
                  />
                  {canManagePromotions && (
                    // Promotions are prices at the moment of sale (audit U6), next to the sales they apply to.
                    <SidebarItem
                      href="/promotions"
                      icon={<Ticket />}
                      label={t('sidebar.operations.promotions')}
                      isCollapsed={showCollapsed}
                    />
                  )}
                  <SidebarItem
                    href="/approvals"
                    icon={<CheckCircle />}
                    label={t('sidebar.operations.approvals')}
                    isCollapsed={showCollapsed}
                    badge={pendingApprovalsCount > 0 ? String(pendingApprovalsCount) : undefined}
                    phoneOnly={canApprove}
                  />
                  {canSeeNotices && (
                    <SidebarItem
                      href="/notices"
                      icon={<Inbox />}
                      label={t('sidebar.operations.notices')}
                      isCollapsed={showCollapsed}
                      badge={unreadNotices > 0 ? String(unreadNotices) : undefined}
                      phoneOnly
                    />
                  )}
                </SidebarSection>

                {/* ═══ ITEMS — the catalogue and its stock ═══ */}
                <SidebarSection
                  sectionKey="goods"
                  title={t('sidebar.group.goods')}
                  isCollapsed={showCollapsed}
                  activePaths={['/products', '/warehouse', '/alerts']}
                  badge={canUseInventory ? 0 : alertCount}
                >
                  {canManageProducts && (
                    <SidebarItem
                      href="/products"
                      icon={<Tag />}
                      label={t('sidebar.masterData.products')}
                      isCollapsed={showCollapsed}
                    />
                  )}
                  {canUseInventory && (
                    // Levels, recording goods in and out, and the history are tabs of one page (audit U3).
                    <SidebarItem
                      href="/warehouse/inventory"
                      icon={<Package />}
                      label={t('sidebar.goods.stock')}
                      isCollapsed={showCollapsed}
                      activePrefix="/warehouse"
                    />
                  )}
                  <SidebarItem
                    href="/alerts"
                    icon={<Bell />}
                    label={t('sidebar.operations.alerts')}
                    isCollapsed={showCollapsed}
                    badge={alertCount > 0 ? String(alertCount) : undefined}
                    phoneOnly={canUseInventory}
                  />
                </SidebarSection>

                {/* ═══ REPORTS ═══ */}
                <SidebarSection
                  sectionKey="reports"
                  title={t('sidebar.reports')}
                  isCollapsed={showCollapsed}
                  activePaths={['/reports', '/expenses']}
                >
                  {canViewReports && (
                    // Summary, day by day and every sale are tabs of one page (audit U2).
                    <SidebarItem
                      href="/reports/sales"
                      icon={<BarChart3 />}
                      label={t('sidebar.reports.sales')}
                      isCollapsed={showCollapsed}
                      activePrefix="/reports"
                    />
                  )}
                  <SidebarItem
                    href="/expenses"
                    icon={<Receipt />}
                    label={t('sidebar.operations.expenses')}
                    isCollapsed={showCollapsed}
                  />
                </SidebarSection>
              </>
            )}
          </nav>

          {/* ── Settings & Support (X-style collapsible) ── */}
          {!showCollapsed && (
            <div className="border-t border-border flex-shrink-0">
              <button
                onClick={() => setSettingsOpen(!settingsOpen)}
                className="w-full flex items-center justify-between whitespace-nowrap px-4 py-3 text-[14px] font-medium text-muted hover:bg-fg/[0.04] transition-colors"
              >
                <span>{t('sidebar.settingsHelp')}</span>
                <ChevronDown
                  className={`w-5 h-5 text-muted-soft transition-transform duration-200 ${settingsOpen ? 'rotate-180' : ''}`}
                />
              </button>
              <div
                className={`overflow-hidden transition-all duration-200 ${settingsOpen ? 'max-h-[800px] opacity-100' : 'max-h-0 opacity-0'}`}
              >
                {/* One fold, no folds inside it: the store's settings, then help. Profile is the name at the top.
                    Capped and scrolled on its own so the menu above keeps most of the height. */}
                <div className="max-h-[30vh] space-y-0.5 overflow-y-auto px-2 pb-2 [scrollbar-width:thin]">
                  {(canManageSettings || canManageOutlets || canViewAudit) && !isPlatformView && (
                    <>
                      <p className="px-3 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-muted-soft">
                        {t('sidebar.settings')}
                      </p>
                      {canManageOutlets && (
                        <SidebarItem
                          href="/outlets"
                          icon={<MapPin />}
                          label={t('sidebar.masterData.outlets')}
                          isCollapsed={false}
                        />
                      )}
                      {canManageSettings && (
                        <>
                          <SidebarItem
                            href="/settings/business"
                            icon={<Store />}
                            label={t('settings.business.title')}
                            isCollapsed={false}
                          />
                          <SidebarItem
                            href="/settings/payments"
                            icon={<DollarSign />}
                            label={t('sidebar.settings.payment')}
                            isCollapsed={false}
                          />
                          {canUseWorkshop && (
                            <SidebarItem
                              href="/settings/workshop"
                              icon={<Wrench />}
                              label={t('sidebar.settings.workshop')}
                              isCollapsed={false}
                            />
                          )}
                        </>
                      )}
                      {canManageUsers && (
                        <SidebarItem
                          href="/settings/users"
                          icon={<Users />}
                          label={t('sidebar.settings.users')}
                          isCollapsed={false}
                        />
                      )}
                      {canViewAudit && (
                        <SidebarItem
                          href="/settings/audit-logs"
                          icon={<Shield />}
                          label={t('sidebar.settings.auditLogs')}
                          isCollapsed={false}
                        />
                      )}
                      {canManageSettings && (
                        <SidebarItem
                          href="/settings/subscriptions"
                          icon={<Star />}
                          label={t('sidebar.settings.subscriptions')}
                          isCollapsed={false}
                        />
                      )}
                      <p className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-muted-soft">
                        {t('sidebar.helpSection')}
                      </p>
                    </>
                  )}
                  <SidebarItem href="/help" icon={<HelpCircle />} label={t('sidebar.help')} isCollapsed={false} />
                  {setupGuide?.guide && (
                    // Reopens the setup guide, also after the owner hid it once the store was ready.
                    <button
                      type="button"
                      onClick={() => setupGuide.setOpen(true)}
                      className="w-full flex items-center gap-3 px-3 py-2.5 md:py-2 rounded-lg text-[14px] font-medium text-muted transition-colors duration-150 hover:bg-fg/[0.05] hover:text-fg"
                    >
                      <GUIDE_ICON className="h-[18px] w-[18px] flex-shrink-0 opacity-80" />
                      <span>{t('setupGuide.menu')}</span>
                    </button>
                  )}
                  {canInstall && !isInstalled && (
                    <button
                      onClick={install}
                      className="w-full flex items-center gap-3.5 px-3 py-2.5 rounded-lg text-[15px] font-medium text-primary hover:bg-primary-soft transition-colors"
                    >
                      <Download className="w-5 h-5 opacity-80" />
                      <span>{t('sidebar.installApp')}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Collapsed: settings + support icons */}
          {showCollapsed && (
            <div className="border-t border-border p-2 flex-shrink-0 space-y-1">
              {!isPlatformView && (
                <>
                  {canManageOutlets && (
                    <SidebarItem
                      href="/outlets"
                      icon={<MapPin />}
                      label={t('sidebar.masterData.outlets')}
                      isCollapsed={true}
                    />
                  )}
                  {canManageSettings && (
                    <>
                      <SidebarItem
                        href="/settings/business"
                        icon={<Store />}
                        label={t('settings.business.title')}
                        isCollapsed={true}
                      />
                      <SidebarItem
                        href="/settings/payments"
                        icon={<Settings />}
                        label={t('sidebar.settings.payment')}
                        isCollapsed={true}
                      />
                    </>
                  )}
                </>
              )}
              <SidebarItem href="/help" icon={<HelpCircle />} label={t('sidebar.help')} isCollapsed={true} />
              {canInstall && !isInstalled && (
                <button
                  onClick={install}
                  title={t('sidebar.installApp')}
                  aria-label={t('sidebar.installApp')}
                  className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg text-primary hover:bg-primary/[0.09] transition-colors"
                >
                  <Download className="w-[18px] h-[18px]" />
                </button>
              )}
              <button
                onClick={() => setShowLogoutModal(true)}
                title={t('sidebar.logout')}
                aria-label={t('sidebar.logout')}
                className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg text-muted-soft hover:bg-red-50 hover:text-red-600 transition-colors"
              >
                <LogOut className="w-[18px] h-[18px]" />
              </button>
            </div>
          )}
          {/* The language switch and its footer strip are hidden for now (owner's request);
              the language stays whatever LanguageContext has saved. */}
        </div>
      </aside>

      {/* ── Logout Modal ── */}
      <ConfirmModal
        isOpen={showLogoutModal}
        onClose={() => setShowLogoutModal(false)}
        onConfirm={confirmLogout}
        title={t('sidebar.logoutModal.title')}
        message={t('sidebar.logoutModal.description')}
        confirmLabel={t('sidebar.logoutModal.confirm')}
        cancelLabel={t('sidebar.logoutModal.cancel')}
        loading={logoutMutation.isPending}
        danger
      />
    </>
  )
}
