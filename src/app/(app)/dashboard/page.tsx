'use client'

import { lazy, Suspense, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { MotionConfig, motion } from 'framer-motion'
import {
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  CheckCircle2,
  ChevronRight,
  Crown,
  IdCard,
  Receipt,
  ShoppingCart,
  TrendingUp,
  Wallet,
  Wrench,
} from 'lucide-react'
import { FilterBar } from '@/components/ui/FilterBar'
import { PageHeader } from '@/components/ui/PageHeader'
import { StatCard } from '@/components/ui/StatCard'
import { Banner } from '@/components/ui/Banner'
import { Button } from '@/components/ui/Button'
import { DataTable, type DataColumn } from '@/components/ui/DataTable'
import { CHART_PALETTE, CHART_SERIES } from '@/components/charts/palette'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import { NoticeList } from '@/components/notices/NoticeList'
import { useInventoryAccess } from '@/components/layout/useInventoryAccess'
import { changeRatio, type DashboardOverview, type PeriodKpis } from '@/domain/dashboard/overview'

const charts = () => import('@/components/dashboard/DashboardCharts')
const DailySalesChart = lazy(() => charts().then((m) => ({ default: m.DailySalesChart })))
const HourlyChart = lazy(() => charts().then((m) => ({ default: m.HourlyChart })))
const ShareDonut = lazy(() => charts().then((m) => ({ default: m.ShareDonut })))

const SERIES = CHART_SERIES
/** Payment methods start further along the palette so they do not repeat the category colours next to them. */
const METHOD_COLORS = [
  CHART_PALETTE.slate,
  CHART_PALETTE.coral,
  CHART_PALETTE.teal,
  CHART_PALETTE.amber,
  '#9A5B05',
  CHART_PALETTE.primary,
]

const pct = (share: number) => `${Math.round(share * 100)}%`

const QUIET_AFTER_MS = 30 * 60 * 1000

/** The latest notices of what cashiers did to sales, for the owner and managers (migration 070). */
function NoticesPanel() {
  const { t } = useLanguage()
  const { data: unread } = trpc.notices.unread.useQuery(undefined, { retry: false, staleTime: 60_000 })
  const { data } = trpc.notices.list.useQuery(
    { limit: 5 },
    { enabled: !!unread?.canSee, retry: false, refetchInterval: 60_000 },
  )
  if (!unread?.canSee || !data) return null
  return (
    <Panel
      title={t('dashboard.notices.title')}
      note={unread.count > 0 ? t('dashboard.notices.unread').replace('{n}', String(unread.count)) : undefined}
      action={
        <Link href="/notices" className="text-sm font-semibold text-primary underline-offset-2 hover:underline">
          {t('dashboard.viewAll')}
        </Link>
      }
    >
      {data.notices.length === 0 ? (
        <p className="text-sm text-muted">{t('notices.empty')}</p>
      ) : (
        <NoticeList notices={data.notices} />
      )}
    </Panel>
  )
}

/**
 * Cashier devices and what they last reported: sales still waiting on the device, or refused by the server.
 * Only the owner/admins can read it; for anyone else the query fails and the panel stays hidden.
 */
function DeviceSyncPanel() {
  const { t } = useLanguage()
  const { data: devices, dataUpdatedAt: now } = trpc.posDevices.syncStatus.useQuery(undefined, {
    retry: false,
    refetchInterval: 60_000,
  })
  if (!devices) return null
  // "Now" is when the list was fetched (every minute), which keeps rendering pure.
  const ago = (iso: string) => {
    const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000))
    if (minutes < 1) return t('dashboard.devices.now')
    if (minutes < 60) return t('dashboard.devices.minutes').replace('{n}', String(minutes))
    const hours = Math.round(minutes / 60)
    return hours < 48
      ? t('dashboard.devices.hours').replace('{n}', String(hours))
      : t('dashboard.devices.days').replace('{n}', String(Math.round(hours / 24)))
  }
  return (
    <Panel title={t('dashboard.devices.title')}>
      {devices.length === 0 ? (
        <p className="text-sm text-muted">{t('dashboard.devices.empty')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {devices.slice(0, 6).map((d) => {
            const waiting = d.pendingSales + d.pendingOps
            const refused = d.failedSales + d.failedOps
            const quiet = waiting > 0 && now - new Date(d.lastSeenAt).getTime() > QUIET_AFTER_MS
            return (
              <li key={d.deviceKey} className="py-2.5 first:pt-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="min-w-0 truncate text-sm font-medium text-fg">
                    {d.userName ?? '—'}
                    {d.outletName ? ` · ${d.outletName}` : ''}
                  </p>
                  <span className="shrink-0 text-xs text-muted">
                    {t('dashboard.devices.lastSeen').replace('{time}', ago(d.lastSeenAt))}
                  </span>
                </div>
                <p
                  className={`mt-0.5 text-xs font-medium ${refused > 0 || quiet ? 'text-danger' : waiting > 0 ? 'text-warning' : 'text-muted'}`}
                >
                  {refused > 0 && `${t('dashboard.devices.failed').replace('{count}', String(refused))}`}
                  {refused > 0 && waiting > 0 && ' · '}
                  {waiting > 0 && t('dashboard.devices.pending').replace('{count}', String(waiting))}
                  {refused === 0 && waiting === 0 && t('dashboard.devices.ok')}
                  {quiet && ` · ${t('dashboard.devices.quiet')}`}
                </p>
              </li>
            )
          })}
        </ul>
      )}
    </Panel>
  )
}

/** A glass card with a title row; every dashboard block uses it. */
function Panel({
  title,
  note,
  action,
  children,
  className = '',
}: {
  title?: string
  note?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
      className={`glass-panel rounded-xl p-4 md:p-5 ${className}`}
    >
      {(title || action) && (
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold text-fg">{title}</h2>}
            {note && <p className="mt-0.5 text-xs text-muted-soft">{note}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </motion.section>
  )
}

function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-white/60 ${className}`} />
}

/** Change against the previous period, as a small coloured chip before a stat's note. Nothing to compare with: nothing shown. */
function DeltaChip({ now, before }: { now: number; before: number }) {
  const ratio = changeRatio(now, before)
  if (ratio === null) return null
  const up = ratio >= 0
  return (
    <span
      className={`mr-1.5 inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-xs font-semibold tabular-nums ${up ? 'bg-primary-soft text-primary-hover' : 'bg-danger-bg text-danger'}`}
    >
      {up ? (
        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
      ) : (
        <ArrowDownRight className="h-3.5 w-3.5" aria-hidden />
      )}
      {Math.abs(ratio * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%
    </span>
  )
}

const initials = (name: string) =>
  (name.match(/\p{L}[\p{L}\p{N}]*/gu) ?? [])
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?'
const AVATAR = ['bg-primary', 'bg-cat-gold-fg', 'bg-cat-teal-fg', 'bg-cat-coral-fg', 'bg-cat-slate']

export default function DashboardPage() {
  const router = useRouter()
  const inventoryAccess = useInventoryAccess()
  const { t } = useLanguage()
  const [outletId, setOutletId] = useState('')
  const [days, setDays] = useState(7)

  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const outlets = outletsResponse?.outlets ?? []
  const scope = { outletId: outletId || undefined }
  const overview = trpc.dashboard.getOverview.useQuery({ ...scope, days })
  const { data: stats } = trpc.dashboard.getStats.useQuery({ ...scope, days })
  const { data: lowStock } = trpc.dashboard.getLowStock.useQuery({ ...scope, threshold: 10 })

  const o: DashboardOverview | undefined = overview.data
  const cur: PeriodKpis | undefined = o?.current
  const prev = o?.previous
  const vsLabel =
    days === 1 ? t('dashboard.kpi.vsYesterday') : t('dashboard.kpi.vsPrevious').replace('{n}', String(days))
  const methodLabel = (m: string) =>
    t(`dashboard.methods.${m}`) === `dashboard.methods.${m}` ? m : t(`dashboard.methods.${m}`)
  const loading = overview.isLoading
  const maxItemQty = Math.max(1, ...(o?.topItems ?? []).map((i) => i.quantity))
  const methodTotal = (o?.paymentMethods ?? []).reduce((s, m) => s + m.revenue, 0)
  const todayTotal = (o?.hourlyToday ?? []).reduce((s, h) => s + h.revenue, 0)
  const categoryTotal = (o?.categories ?? []).reduce((s, c) => s + c.revenue, 0)
  const methods = (o?.paymentMethods ?? []).slice(0, 4)
  const maxMethod = Math.max(1, ...methods.map((m) => m.revenue))
  const shortTime = (iso: string) =>
    new Date(iso).toLocaleString(
      'id-ID',
      days === 1
        ? { hour: '2-digit', minute: '2-digit' }
        : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
    )
  const champion = o?.topCustomers[0]

  const periods = [
    { value: 1, label: t('period.today') },
    { value: 7, label: t('period.days').replace('{n}', '7') },
    { value: 30, label: t('period.days').replace('{n}', '30') },
    { value: 90, label: t('period.days').replace('{n}', '90') },
  ]

  const quick = [
    { href: '/pos/notes', label: t('dashboard.quick.notes'), icon: <Wrench /> },
    { href: '/pos/sales', label: t('dashboard.quick.sale'), icon: <ShoppingCart /> },
    { href: '/warehouse/stock', label: t('dashboard.quick.stock'), icon: <Boxes />, guarded: true },
    { href: '/members', label: t('dashboard.quick.members'), icon: <IdCard /> },
  ]

  const recentColumns: DataColumn<DashboardOverview['recent'][number]>[] = [
    {
      key: 'number',
      header: t('dashboard.recent.number'),
      cell: (r) => r.number || '—',
      className: 'whitespace-nowrap font-mono text-xs font-semibold',
    },
    {
      key: 'time',
      header: t('dashboard.recent.time'),
      cell: (r) => shortTime(r.createdAt),
      className: 'whitespace-nowrap tabular-nums',
    },
    {
      key: 'customer',
      header: t('dashboard.recent.customer'),
      cell: (r, i) => (
        <span className="inline-flex items-center gap-2">
          <span
            className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-bold text-white ${AVATAR[i % AVATAR.length]}`}
          >
            {initials(r.customerName ?? t('dashboard.recent.walkIn'))}
          </span>
          <span className="font-medium text-fg">{r.customerName ?? t('dashboard.recent.walkIn')}</span>
          {r.serviceNote && (
            <span className="whitespace-nowrap rounded-full bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary-hover">
              {t('dashboard.recent.serviceNote')}
            </span>
          )}
        </span>
      ),
    },
    { key: 'items', header: t('dashboard.recent.items'), cell: (r) => r.items, align: 'right' },
    {
      key: 'method',
      header: t('dashboard.recent.method'),
      cell: (r) => (
        <span className="whitespace-nowrap rounded-full border border-border bg-white px-2.5 py-0.5 text-xs font-semibold text-muted">
          {methodLabel(r.paymentMethod)}
        </span>
      ),
    },
    {
      key: 'total',
      header: t('dashboard.recent.total'),
      cell: (r) => formatCurrency(r.total),
      align: 'right',
      className: 'font-bold text-fg',
    },
  ]

  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-4 md:space-y-5">
        <PageHeader
          title={t('dashboard.heading')}
          action={
            <FilterBar
              outlets={outlets.length > 1 ? outlets.map((x) => ({ value: x.id, label: x.name })) : undefined}
              outletValue={outletId}
              onOutletChange={setOutletId}
              outletPlaceholder={t('dashboard.allOutlets')}
              periodValue={days}
              periodOptions={periods}
              onPeriodChange={setDays}
            />
          }
        />

        {overview.error && (
          <Banner
            tone="danger"
            action={
              <Button variant="outline" size="sm" onClick={() => overview.refetch()}>
                {t('common.retry')}
              </Button>
            }
          >
            {t('dashboard.loadFailed')}
          </Banner>
        )}

        {/* KPI cards (and the shortcuts on a phone) on the left, the best customer as a hero card on the right */}
        <div className="grid grid-cols-1 gap-3 md:gap-4 xl:grid-cols-3">
          <div className="grid grid-cols-2 content-start gap-3 md:gap-4 xl:col-span-2">
            {loading || !cur || !prev || !o ? (
              [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[120px] rounded-xl" />)
            ) : (
              <>
                <StatCard
                  label={t('dashboard.kpi.revenue')}
                  value={formatCurrency(cur.revenue)}
                  icon={<Wallet />}
                  color="blue"
                  sub={
                    <>
                      <DeltaChip now={cur.revenue} before={prev.revenue} />
                      {vsLabel}
                    </>
                  }
                />
                <StatCard
                  label={t('dashboard.kpi.grossProfit')}
                  value={formatCurrency(cur.grossProfit)}
                  icon={<TrendingUp />}
                  color="yellow"
                  sub={
                    <>
                      <DeltaChip now={cur.grossProfit} before={prev.grossProfit} />
                      {o.uncostedLines > 0 ? (
                        <span className="text-warning">
                          {t('dashboard.kpi.uncosted').replace('{n}', String(o.uncostedLines))}
                        </span>
                      ) : stats ? (
                        t('dashboard.kpi.operating')
                          .replace('{expenses}', formatCurrency(stats.totalExpenses || 0))
                          .replace('{profit}', formatCurrency(stats.operatingProfit || 0))
                      ) : null}
                    </>
                  }
                />
                <StatCard
                  label={t('dashboard.kpi.transactions')}
                  value={cur.transactions.toLocaleString('id-ID')}
                  icon={<Receipt />}
                  color="green"
                  sub={
                    <>
                      <DeltaChip now={cur.transactions} before={prev.transactions} />
                      {t('dashboard.kpi.avgTicket').replace('{amount}', formatCurrency(cur.averageTicket))}
                    </>
                  }
                />
                <StatCard
                  label={t('dashboard.kpi.serviceNotes')}
                  value={cur.serviceNotes.toLocaleString('id-ID')}
                  icon={<Wrench />}
                  color="pink"
                  sub={
                    <>
                      <DeltaChip now={cur.serviceNotes} before={prev.serviceNotes} />
                      {cur.transactions
                        ? t('dashboard.kpi.serviceShare').replace(
                            '{pct}',
                            String(Math.round((cur.serviceNotes / cur.transactions) * 100)),
                          )
                        : null}
                    </>
                  }
                />
              </>
            )}
            {/* Shortcuts for the owner's phone; from md up the sidebar has the same links */}
            <Panel title={t('dashboard.quick.title')} className="col-span-2 md:hidden">
              <nav aria-label={t('dashboard.quick.title')} className="grid grid-cols-2 gap-2.5">
                {quick.map((q) => (
                  <button
                    key={q.href}
                    type="button"
                    onClick={() => (!q.guarded || inventoryAccess.guard()) && router.push(q.href)}
                    className="group flex min-h-12 items-center gap-2.5 rounded-xl border border-border bg-white px-3 py-2.5 text-left text-sm font-semibold text-fg transition-colors hover:border-primary/40 hover:bg-primary-soft"
                  >
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/10 text-primary [&>svg]:h-[18px] [&>svg]:w-[18px]">
                      {q.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{q.label}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                  </button>
                ))}
              </nav>
            </Panel>
          </div>

          {/* Best customer of the period: a gradient hero card */}
          <motion.section
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="relative flex flex-col overflow-hidden rounded-xl bg-primary bg-[linear-gradient(140deg,#0B4F48_0%,#127566_45%,#B9791A_100%)] p-5 text-white shadow-[0_10px_30px_rgba(15,95,86,0.25)]"
          >
            <span
              aria-hidden
              className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full border-[28px] border-white/[0.07]"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute -bottom-20 -left-10 h-56 w-56 rounded-full border-[28px] border-white/[0.06]"
            />
            <div className="relative flex items-center justify-between">
              <h2 className="text-base font-bold">{t('dashboard.topMember.title')}</h2>
              <Link href="/members" className="text-xs font-semibold text-white underline underline-offset-2">
                {t('dashboard.viewAll')}
              </Link>
            </div>
            {loading ? (
              <Skeleton className="mt-4 h-40 bg-white/10" />
            ) : o && champion ? (
              <div className="relative mt-4 flex flex-1 flex-col">
                <div className="flex flex-1 flex-col justify-center">
                  <div className="flex justify-center -space-x-2.5">
                    {o.topCustomers.slice(0, 5).map((c, i) => (
                      <span
                        key={c.customerId}
                        title={c.name}
                        className={`grid place-items-center rounded-full font-bold ring-[3px] ring-white/80 ${AVATAR[i % AVATAR.length]} ${i === 0 ? 'z-10 h-14 w-14 text-base' : 'h-11 w-11 self-center text-xs'}`}
                      >
                        {initials(c.name)}
                      </span>
                    ))}
                  </div>
                  <div className="mt-4 rounded-2xl bg-black/25 px-4 py-3 text-center backdrop-blur-sm">
                    <p className="inline-flex items-center gap-1.5 text-sm font-semibold">
                      <Crown className="h-4 w-4 text-glow-gold" />
                      {champion.name}
                    </p>
                    <p className="mt-0.5 text-2xl font-bold tabular-nums">{formatCurrency(champion.spent)}</p>
                    <p className="text-xs text-white">
                      {champion.memberCode ? `${champion.memberCode} · ` : ''}
                      {t('dashboard.topMember.visits').replace('{n}', String(champion.visits))}
                    </p>
                  </div>
                  {o.topCustomers.length > 1 && (
                    <ol className="mt-3 space-y-1.5 rounded-2xl bg-black/20 px-4 py-2.5 text-sm">
                      {o.topCustomers.slice(1, 3).map((c, i) => (
                        <li key={c.customerId} className="flex items-baseline gap-2">
                          <span className="w-5 shrink-0 font-mono text-xs">{String(i + 2).padStart(2, '0')}</span>
                          <span className="min-w-0 flex-1 truncate">{c.name}</span>
                          <span className="shrink-0 font-semibold tabular-nums">{formatCurrency(c.spent)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
                {cur && cur.revenue > 0 && (
                  <p className="pt-4 text-center">
                    <span className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1 text-xs font-semibold text-fg">
                      {t('dashboard.topMember.share').replace('{pct}', pct(champion.spent / cur.revenue))}
                    </span>
                  </p>
                )}
              </div>
            ) : (
              <p className="relative mt-4 text-sm text-white">{t('dashboard.topMember.empty')}</p>
            )}
          </motion.section>
        </div>

        {/* Daily sales next to today's revenue by hour */}
        <div className="grid grid-cols-1 gap-3 md:gap-4 xl:grid-cols-3">
          <Panel
            title={t('dashboard.daily.title')}
            className="xl:col-span-2"
            action={
              <div className="flex items-center gap-3 text-xs font-medium text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-primary" />
                  {t('dashboard.daily.goods')}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: CHART_PALETTE.amber }} />
                  {t('dashboard.daily.services')}
                </span>
              </div>
            }
          >
            {loading || !o ? (
              <Skeleton className="h-[260px]" />
            ) : (
              <Suspense fallback={<Skeleton className="h-[260px]" />}>
                <DailySalesChart
                  daily={o.daily}
                  labels={{ goods: t('dashboard.daily.goods'), services: t('dashboard.daily.services') }}
                />
              </Suspense>
            )}
          </Panel>
          <Panel
            title={t('dashboard.hourly.title')}
            action={
              o && todayTotal > 0 ? (
                <span className="rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-semibold text-primary-hover tabular-nums">
                  {formatCurrency(todayTotal)}
                </span>
              ) : undefined
            }
          >
            {loading || !o ? (
              <Skeleton className="h-[260px]" />
            ) : todayTotal === 0 ? (
              <div className="grid h-32 place-items-center rounded-xl border border-dashed xl:h-[260px] border-border px-6 text-center text-sm text-muted">
                {t('dashboard.hourly.empty')}
              </div>
            ) : (
              <Suspense fallback={<Skeleton className="h-[260px]" />}>
                <HourlyChart
                  hours={o.hourlyToday}
                  labels={{
                    revenue: t('dashboard.kpi.revenue'),
                    transactions: t('dashboard.kpi.transactions').toLowerCase(),
                  }}
                />
              </Suspense>
            )}
          </Panel>
        </div>

        {/* What sells by category, which items, and how people pay */}
        <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-3">
          <Panel title={t('dashboard.categories.title')}>
            {loading || !o ? (
              <Skeleton className="h-[260px]" />
            ) : o.categories.length === 0 ? (
              <p className="text-sm text-muted">{t('dashboard.empty')}</p>
            ) : (
              <>
                <div className="relative mx-auto h-[180px] w-[180px]">
                  <Suspense fallback={<Skeleton className="h-full w-full rounded-full" />}>
                    <ShareDonut
                      slices={o.categories.slice(0, 7).map((c) => ({ name: c.category, value: c.revenue }))}
                    />
                  </Suspense>
                  <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
                    <div>
                      <p className="text-xs text-muted">{t('dashboard.methods.total')}</p>
                      <p className="text-sm font-bold text-fg tabular-nums">{formatCurrency(categoryTotal)}</p>
                    </div>
                  </div>
                </div>
                <ul className="mt-4 space-y-2">
                  {o.categories.slice(0, 7).map((c, i) => (
                    <li key={c.category} className="flex items-center gap-2 text-sm">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: SERIES[i % SERIES.length] }}
                      />
                      <span className="min-w-0 flex-1 truncate text-fg">{c.category}</span>
                      <span className="text-xs font-semibold text-muted tabular-nums">{pct(c.share)}</span>
                      <span className="w-28 text-right font-semibold text-fg tabular-nums">
                        {formatCurrency(c.revenue)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Panel>

          <Panel title={t('dashboard.topItems.title')}>
            {loading || !o ? (
              <Skeleton className="h-[260px]" />
            ) : o.topItems.length === 0 ? (
              <p className="text-sm text-muted">{t('dashboard.empty')}</p>
            ) : (
              <>
                {/* One colour per item, widest first */}
                <div className="space-y-1.5">
                  {o.topItems.slice(0, 5).map((item, i) => (
                    <motion.div
                      key={`${item.name}-bar-${i}`}
                      className="h-6 rounded-lg"
                      style={{ background: SERIES[(i + 2) % SERIES.length] }}
                      initial={{ width: 0 }}
                      animate={{ width: `${Math.max(8, (item.quantity / maxItemQty) * 100)}%` }}
                      transition={{ duration: 0.5, ease: 'easeOut', delay: i * 0.05 }}
                    />
                  ))}
                </div>
                <ul className="mt-4 space-y-2">
                  {o.topItems.slice(0, 5).map((item, i) => (
                    <li key={`${item.name}-${i}`} className="flex items-center gap-2 text-sm">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: SERIES[(i + 2) % SERIES.length] }}
                      />
                      <span className="min-w-0 flex-1 truncate text-fg">
                        {item.name}
                        {item.isService && (
                          <span className="ml-1.5 text-xs font-semibold text-warning">
                            {t('dashboard.daily.services')}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 font-semibold text-fg tabular-nums">
                        {item.quantity.toLocaleString('id-ID')}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Panel>

          <Panel title={t('dashboard.methods.title')}>
            {loading || !o ? (
              <Skeleton className="h-[260px]" />
            ) : methods.length === 0 ? (
              <p className="text-sm text-muted">{t('dashboard.empty')}</p>
            ) : (
              <div
                className="grid gap-2.5"
                style={{ gridTemplateColumns: `repeat(${Math.max(methods.length, 2)}, minmax(0, 1fr))` }}
              >
                {methods.map((m, i) => (
                  <div key={m.method} className="flex min-w-0 flex-col items-center">
                    <div className="relative flex h-44 w-full items-end overflow-hidden rounded-2xl bg-surface-soft">
                      <motion.div
                        className="w-full rounded-2xl"
                        style={{ background: METHOD_COLORS[i % METHOD_COLORS.length] }}
                        initial={{ height: 0 }}
                        animate={{ height: `${Math.max(8, (m.revenue / maxMethod) * 100)}%` }}
                        transition={{ duration: 0.6, ease: 'easeOut', delay: i * 0.06 }}
                      />
                    </div>
                    <p
                      className="mt-2 w-full truncate text-center text-xs font-medium text-muted"
                      title={methodLabel(m.method)}
                    >
                      {methodLabel(m.method)}
                    </p>
                    <span
                      className="mt-1 rounded-full border px-2 py-0.5 text-xs font-semibold tabular-nums text-fg"
                      style={{ borderColor: METHOD_COLORS[i % METHOD_COLORS.length] }}
                    >
                      {methodTotal ? pct(m.revenue / methodTotal) : '0%'}
                    </span>
                    <p className="mt-0.5 text-xs text-muted tabular-nums">
                      {m.count}× · {formatCurrency(m.revenue)}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>

        {/* Latest sales, with the owner's notices beside them */}
        <div className="grid grid-cols-1 items-start gap-3 md:gap-4 xl:grid-cols-3">
          <div className="xl:col-span-2">
            <DataTable
              title={t('dashboard.recent.title')}
              actions={
                <Link
                  href="/reports/history"
                  className="text-sm font-semibold text-primary underline-offset-2 hover:underline"
                >
                  {t('dashboard.viewAll')}
                </Link>
              }
              rows={o?.recent ?? []}
              rowKey={(r) => r.id}
              columns={recentColumns}
              loading={loading || !o}
              empty={t('dashboard.empty')}
              mobile={(r, i) => (
                <div className="flex items-start gap-3">
                  <span
                    className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-bold text-white ${AVATAR[i % AVATAR.length]}`}
                  >
                    {initials(r.customerName ?? t('dashboard.recent.walkIn'))}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-fg">
                      {r.customerName ?? t('dashboard.recent.walkIn')}
                      {r.serviceNote && (
                        <span className="ml-2 text-xs font-semibold text-primary">
                          {t('dashboard.recent.serviceNote')}
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 truncate font-mono text-xs text-muted">{r.number || '—'}</p>
                    <p className="mt-0.5 text-xs text-muted tabular-nums">
                      {shortTime(r.createdAt)} · {r.items} {t('dashboard.recent.items').toLowerCase()} ·{' '}
                      {methodLabel(r.paymentMethod)}
                    </p>
                  </div>
                  <p className="shrink-0 text-sm font-bold text-fg tabular-nums">{formatCurrency(r.total)}</p>
                </div>
              )}
            />
          </div>

          <NoticesPanel />
        </div>

        {/* The workshop floor, what is running out, and the cashier devices */}
        <div className="grid grid-cols-1 items-start gap-3 md:gap-4 lg:grid-cols-3">
          <Panel title={t('dashboard.mechanics.title')}>
            {loading || !o ? (
              <Skeleton className="h-[120px]" />
            ) : o.mechanicsToday.length === 0 ? (
              <p className="text-sm text-muted">{t('dashboard.mechanics.empty')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {o.mechanicsToday.map((m, i) => (
                  <li key={m.mechanicId} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                    <span
                      className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-bold text-white ${AVATAR[(i + 2) % AVATAR.length]}`}
                    >
                      {initials(m.name)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-fg">{m.name}</p>
                      <p className="text-xs text-muted">
                        {t('dashboard.mechanics.done').replace('{n}', String(m.paidToday))}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${m.openNotes > 0 ? 'border-warning/30 bg-warning-bg text-warning' : 'border-border bg-white text-muted'}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${m.openNotes > 0 ? 'bg-warning' : 'bg-primary'}`} />
                      {m.openNotes > 0
                        ? t('dashboard.mechanics.busy').replace('{n}', String(m.openNotes))
                        : t('dashboard.mechanics.idle')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel
            title={t('dashboard.lowStock.title')}
            action={
              lowStock && lowStock.length > 0 ? (
                <span className="rounded-full bg-danger-bg px-2 py-0.5 text-xs font-semibold text-danger tabular-nums">
                  {lowStock.length}
                </span>
              ) : undefined
            }
          >
            {!lowStock ? (
              <Skeleton className="h-[120px]" />
            ) : lowStock.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted">
                <CheckCircle2 className="h-4 w-4 text-primary" />
                {t('dashboard.lowStock.none')}
              </p>
            ) : (
              <>
                <ul className="divide-y divide-border">
                  {lowStock.slice(0, 5).map((s) => (
                    <li key={`${s.productId}-${s.outletName}`} className="flex items-center gap-3 py-2 first:pt-0">
                      <span className="min-w-0 flex-1 truncate text-sm text-fg">{s.productName}</span>
                      <span className="shrink-0 rounded-full bg-danger-bg px-2 py-0.5 text-xs font-semibold text-danger tabular-nums">
                        {t('dashboard.lowStock.left').replace('{n}', String(s.currentStock))}
                      </span>
                    </li>
                  ))}
                </ul>
                <button
                  onClick={() => inventoryAccess.guard() && router.push('/warehouse/stock')}
                  className="mt-3 text-sm font-semibold text-primary underline-offset-2 hover:underline"
                >
                  {t('dashboard.lowStock.record')} →
                </button>
              </>
            )}
          </Panel>
          <DeviceSyncPanel />
        </div>

        {inventoryAccess.modal}
      </div>
    </MotionConfig>
  )
}
