'use client'

import { lazy, Suspense, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { MotionConfig, motion } from 'framer-motion'
import { ArrowDownRight, ArrowUpRight, Boxes, CheckCircle2, ChevronRight, Crown, IdCard, Receipt, ShoppingCart, TrendingUp, Wallet, Wrench } from 'lucide-react'
import { FilterBar } from '@/components/ui/FilterBar'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import { NoticeList } from '@/components/notices/NoticeList'
import { useInventoryAccess } from '@/components/layout/useInventoryAccess'
import { changeRatio, type DashboardOverview, type PeriodKpis } from '@/domain/dashboard/overview'

const charts = () => import('@/components/dashboard/DashboardCharts')
const Sparkline = lazy(() => charts().then((m) => ({ default: m.Sparkline })))
const DailySalesChart = lazy(() => charts().then((m) => ({ default: m.DailySalesChart })))
const HourlyChart = lazy(() => charts().then((m) => ({ default: m.HourlyChart })))
const ShareDonut = lazy(() => charts().then((m) => ({ default: m.ShareDonut })))

const SERIES = ['#0F5F56', '#E9A23B', '#3FB3A3', '#E3734B', '#5B8DEF', '#8B5CF6', '#D9508A']
/** Payment methods start further along the palette so they do not repeat the category colours next to them. */
const METHOD_COLORS = ['#5B8DEF', '#8B5CF6', '#D9508A', '#E3734B', '#3FB3A3', '#E9A23B']
const PERIODS = [
  { value: 1, label: 'Hari ini' },
  { value: 7, label: '7 hari' },
  { value: 30, label: '30 hari' },
  { value: 90, label: '90 hari' },
]

const pct = (share: number) => `${Math.round(share * 100)}%`

/** A glass card with a title row; every dashboard block uses it. */
const QUIET_AFTER_MS = 30 * 60 * 1000

/**
 * Cashier devices and what they last reported: sales still waiting on the device, or refused by the server.
 * Only the owner/admins can read it; for anyone else the query fails and the panel stays hidden.
 */
/** The latest notices of what cashiers did to sales, for the owner and managers (migration 070). */
function NoticesPanel() {
  const { t } = useLanguage()
  const { data: unread } = trpc.notices.unread.useQuery(undefined, { retry: false, staleTime: 60_000 })
  const { data } = trpc.notices.list.useQuery({ limit: 5 }, { enabled: !!unread?.canSee, retry: false, refetchInterval: 60_000 })
  if (!unread?.canSee || !data) return null
  return (
    <Panel
      title={t('dashboard.notices.title')}
      note={unread.count > 0 ? t('dashboard.notices.unread').replace('{n}', String(unread.count)) : undefined}
      action={<Link href="/notices" className="text-sm font-semibold text-[#0F5F56] underline-offset-2 hover:underline">{t('dashboard.viewAll')}</Link>}
    >
      {data.notices.length === 0
        ? <p className="text-sm text-[#5F675F]">{t('notices.empty')}</p>
        : <NoticeList notices={data.notices} />}
    </Panel>
  )
}

function DeviceSyncPanel() {
  const { t } = useLanguage()
  const { data: devices, dataUpdatedAt: now } = trpc.posDevices.syncStatus.useQuery(undefined, { retry: false, refetchInterval: 60_000 })
  if (!devices) return null
  // "Now" is when the list was fetched (every minute), which keeps rendering pure.
  const ago = (iso: string) => {
    const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000))
    if (minutes < 1) return t('dashboard.devices.now')
    if (minutes < 60) return t('dashboard.devices.minutes').replace('{n}', String(minutes))
    const hours = Math.round(minutes / 60)
    return hours < 48 ? t('dashboard.devices.hours').replace('{n}', String(hours)) : t('dashboard.devices.days').replace('{n}', String(Math.round(hours / 24)))
  }
  return (
    <Panel title={t('dashboard.devices.title')}>
      {devices.length === 0 ? (
        <p className="text-sm text-[#5F675F]">{t('dashboard.devices.empty')}</p>
      ) : (
        <ul className="divide-y divide-[#17201D]/[0.06]">
          {devices.slice(0, 6).map((d) => {
            const waiting = d.pendingSales + d.pendingOps
            const refused = d.failedSales + d.failedOps
            const quiet = waiting > 0 && now - new Date(d.lastSeenAt).getTime() > QUIET_AFTER_MS
            return (
              <li key={d.deviceKey} className="py-2.5 first:pt-0 last:pb-0">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="min-w-0 truncate text-sm font-medium text-[#17201D]">{d.userName ?? '—'}{d.outletName ? ` · ${d.outletName}` : ''}</p>
                  <span className="shrink-0 text-xs text-[#5F675F]">{t('dashboard.devices.lastSeen').replace('{time}', ago(d.lastSeenAt))}</span>
                </div>
                <p className={`mt-0.5 text-xs font-medium ${refused > 0 || quiet ? 'text-red-700' : waiting > 0 ? 'text-amber-700' : 'text-[#5F675F]'}`}>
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

function Panel({ title, note, action, children, className = '' }: {
  title?: string; note?: ReactNode; action?: ReactNode; children: ReactNode; className?: string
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
            {title && <h2 className="text-sm font-semibold text-[#17201D]">{title}</h2>}
            {note && <p className="mt-0.5 text-xs text-[#8A9188]">{note}</p>}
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

/** Change against the previous period, as a small coloured chip. Nothing to compare with: nothing shown. */
function DeltaChip({ now, before }: { now: number; before: number }) {
  const ratio = changeRatio(now, before)
  if (ratio === null) return null
  const up = ratio >= 0
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${up ? 'bg-[#E3F4EF] text-[#0B5049]' : 'bg-red-50 text-red-700'}`}>
      {up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
      {Math.abs(ratio * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%
    </span>
  )
}

const TONES = {
  brand: { ring: 'bg-[#0F5F56]/10 text-[#0F5F56] ring-[#0F5F56]/20', bar: '#0F5F56' },
  amber: { ring: 'bg-[#E9A23B]/15 text-[#9A5B05] ring-[#E9A23B]/30', bar: '#E9A23B' },
  teal: { ring: 'bg-[#3FB3A3]/15 text-[#0E6B60] ring-[#3FB3A3]/30', bar: '#3FB3A3' },
  coral: { ring: 'bg-[#E3734B]/15 text-[#A3401C] ring-[#E3734B]/30', bar: '#E3734B' },
} as const

/** A KPI card: label, big number, change chip, an icon in a coloured ring and the period's shape as small bars. */
function KpiCard({ label, value, icon, tone, delta, spark, footnote }: {
  label: string; value: string; icon: ReactNode; tone: keyof typeof TONES; delta: ReactNode; spark?: number[]; footnote?: ReactNode
}) {
  const t = TONES[tone]
  return (
    <Panel className="flex flex-col justify-between">
      <div>
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 text-sm font-semibold leading-snug text-[#2F3A35]">{label}</p>
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ring-4 md:h-11 md:w-11 ${t.ring} [&>svg]:h-4 [&>svg]:w-4 md:[&>svg]:h-5 md:[&>svg]:w-5 [&>svg]:stroke-[2]`}>{icon}</span>
        </div>
        <p className="mt-1 text-lg font-bold tracking-tight text-[#17201D] tabular-nums sm:text-[22px] md:text-[26px]">{value}</p>
      </div>
      <div className="mt-3 flex items-end justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="min-h-[22px]">{delta}</div>
          {footnote && <p className="line-clamp-2 text-xs text-[#5F675F]">{footnote}</p>}
        </div>
        {spark && spark.length > 1 && (
          <div className="hidden h-10 w-20 shrink-0 sm:block">
            <Suspense fallback={null}><Sparkline values={spark} color={t.bar} /></Suspense>
          </div>
        )}
      </div>
    </Panel>
  )
}

const initials = (name: string) => (name.match(/\p{L}[\p{L}\p{N}]*/gu) ?? []).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'
const AVATAR = ['bg-[#0F5F56]', 'bg-[#9A5B05]', 'bg-[#0E6B60]', 'bg-[#A3401C]', 'bg-[#3B5FB0]']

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
  const vsLabel = days === 1 ? t('dashboard.kpi.vsYesterday') : t('dashboard.kpi.vsPrevious').replace('{n}', String(days))
  const methodLabel = (m: string) => t(`dashboard.methods.${m}`) === `dashboard.methods.${m}` ? m : t(`dashboard.methods.${m}`)
  const loading = overview.isLoading
  const maxItemQty = Math.max(1, ...(o?.topItems ?? []).map((i) => i.quantity))
  const methodTotal = (o?.paymentMethods ?? []).reduce((s, m) => s + m.revenue, 0)
  const todayTotal = (o?.hourlyToday ?? []).reduce((s, h) => s + h.revenue, 0)
  const todayCount = (o?.hourlyToday ?? []).reduce((s, h) => s + h.transactions, 0)
  const categoryTotal = (o?.categories ?? []).reduce((s, c) => s + c.revenue, 0)
  const methods = (o?.paymentMethods ?? []).slice(0, 4)
  const maxMethod = Math.max(1, ...methods.map((m) => m.revenue))
  const shortTime = (iso: string) => new Date(iso).toLocaleString('id-ID', days === 1 ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const scopeName = outletId
    ? outlets.find((x) => x.id === outletId)?.name
    : outlets.length === 1 ? outlets[0].name : t('dashboard.allOutlets')
  const today = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' })
  const champion = o?.topCustomers[0]

  const quick = [
    { href: '/pos/notes', label: t('dashboard.quick.notes'), icon: <Wrench /> },
    { href: '/pos/sales', label: t('dashboard.quick.sale'), icon: <ShoppingCart /> },
    { href: '/warehouse/stock', label: t('dashboard.quick.stock'), icon: <Boxes />, guarded: true },
    { href: '/members', label: t('dashboard.quick.members'), icon: <IdCard /> },
  ]

  return (
    <MotionConfig reducedMotion="user">
      <div className="space-y-4 md:space-y-5">
        {/* Header: title with today's count, where and when; the period on the right */}
        <header className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#5F675F]">
              <span suppressHydrationWarning className="capitalize">{today}</span>
              {scopeName && <> · {scopeName}</>}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-[26px] font-bold tracking-tight text-[#17201D] md:text-3xl">{t('dashboard.heading')}</h1>
              {o && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E4E6E7] bg-white px-3 py-1 text-xs font-semibold text-[#2F3A35]">
                  <Receipt className="h-3.5 w-3.5 text-[#0F5F56]" />
                  {t('dashboard.todayChip').replace('{n}', todayCount.toLocaleString('id-ID'))}
                </span>
              )}
            </div>
          </div>
          <FilterBar
            outlets={outlets.length > 1 ? outlets.map((x) => ({ value: x.id, label: x.name })) : undefined}
            outletValue={outletId}
            onOutletChange={setOutletId}
            periodValue={days}
            periodOptions={PERIODS}
            onPeriodChange={setDays}
          />
        </header>

        {overview.error && (
          <p className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{t('dashboard.loadFailed')}</p>
        )}

        {/* KPI cards and shortcuts on the left, the best customer as a hero card on the right */}
        <div className="grid grid-cols-1 gap-3 md:gap-4 xl:grid-cols-3">
          <div className="grid grid-cols-2 gap-3 md:gap-4 xl:col-span-2">
            {loading || !cur || !prev || !o ? (
              [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[150px] rounded-xl" />)
            ) : (
              <>
                <KpiCard label={t('dashboard.kpi.revenue')} value={formatCurrency(cur.revenue)} icon={<Wallet />} tone="brand"
                  delta={<DeltaChip now={cur.revenue} before={prev.revenue} />} spark={o.daily.map((d) => d.revenue)} footnote={vsLabel} />
                <KpiCard label={t('dashboard.kpi.grossProfit')} value={formatCurrency(cur.grossProfit)} icon={<TrendingUp />} tone="amber"
                  delta={<DeltaChip now={cur.grossProfit} before={prev.grossProfit} />}
                  footnote={o.uncostedLines > 0
                    ? <span className="text-amber-800">{t('dashboard.kpi.uncosted').replace('{n}', String(o.uncostedLines))}</span>
                    : stats ? t('dashboard.kpi.operating').replace('{expenses}', formatCurrency(stats.totalExpenses || 0)).replace('{profit}', formatCurrency(stats.operatingProfit || 0)) : undefined} />
                <KpiCard label={t('dashboard.kpi.transactions')} value={cur.transactions.toLocaleString('id-ID')} icon={<Receipt />} tone="teal"
                  delta={<DeltaChip now={cur.transactions} before={prev.transactions} />} spark={o.daily.map((d) => d.transactions)}
                  footnote={t('dashboard.kpi.avgTicket').replace('{amount}', formatCurrency(cur.averageTicket))} />
                <KpiCard label={t('dashboard.kpi.serviceNotes')} value={cur.serviceNotes.toLocaleString('id-ID')} icon={<Wrench />} tone="coral"
                  delta={<DeltaChip now={cur.serviceNotes} before={prev.serviceNotes} />} spark={o.daily.map((d) => d.services)}
                  footnote={cur.transactions ? t('dashboard.kpi.serviceShare').replace('{pct}', String(Math.round((cur.serviceNotes / cur.transactions) * 100))) : undefined} />
              </>
            )}
            <Panel title={t('dashboard.quick.title')} className="col-span-2">
              <nav aria-label={t('dashboard.quick.title')} className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                {quick.map((q) => (
                  <button
                    key={q.href}
                    onClick={() => (!q.guarded || inventoryAccess.guard()) && router.push(q.href)}
                    className="group flex items-center gap-2.5 rounded-2xl border border-[#E4E6E7] bg-white px-3 py-3 text-left text-sm font-semibold text-[#17201D] transition-colors hover:border-[#0F5F56]/40 hover:bg-[#F3FAF8]"
                  >
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#0F5F56]/10 text-[#0F5F56] [&>svg]:h-[18px] [&>svg]:w-[18px]">{q.icon}</span>
                    <span className="min-w-0 flex-1 truncate">{q.label}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[#5F675F] transition-transform group-hover:translate-x-0.5 hidden sm:block xl:hidden 2xl:block" />
                  </button>
                ))}
              </nav>
            </Panel>
          </div>

          {/* Best customer of the period: a gradient hero card */}
          <motion.section initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}
            className="relative flex flex-col overflow-hidden rounded-xl bg-[#0F5F56] bg-[linear-gradient(140deg,#0B4F48_0%,#127566_45%,#B9791A_100%)] p-5 text-white shadow-[0_10px_30px_rgba(15,95,86,0.25)]">
            <span aria-hidden className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full border-[28px] border-white/[0.07]" />
            <span aria-hidden className="pointer-events-none absolute -bottom-20 -left-10 h-56 w-56 rounded-full border-[28px] border-white/[0.06]" />
            <div className="relative flex items-center justify-between">
              <h2 className="text-base font-bold">{t('dashboard.topMember.title')}</h2>
              <Link href="/members" className="text-xs font-semibold text-white underline underline-offset-2">{t('dashboard.viewAll')}</Link>
            </div>
            {loading ? <Skeleton className="mt-4 h-40 bg-white/10" /> : o && champion ? (
              <div className="relative mt-4 flex flex-1 flex-col">
                <div className="flex flex-1 flex-col justify-center">
                <div className="flex justify-center -space-x-2.5">
                  {o.topCustomers.slice(0, 5).map((c, i) => (
                    <span key={c.customerId} title={c.name}
                      className={`grid place-items-center rounded-full font-bold ring-[3px] ring-white/80 ${AVATAR[i % AVATAR.length]} ${i === 0 ? 'z-10 h-14 w-14 text-base' : 'h-11 w-11 self-center text-xs'}`}>
                      {initials(c.name)}
                    </span>
                  ))}
                </div>
                <div className="mt-4 rounded-2xl bg-black/25 px-4 py-3 text-center backdrop-blur-sm">
                  <p className="inline-flex items-center gap-1.5 text-sm font-semibold"><Crown className="h-4 w-4 text-[#F6C979]" />{champion.name}</p>
                  <p className="mt-0.5 text-2xl font-bold tabular-nums">{formatCurrency(champion.spent)}</p>
                  <p className="text-xs text-white">{champion.memberCode ? `${champion.memberCode} · ` : ''}{t('dashboard.topMember.visits').replace('{n}', String(champion.visits))}</p>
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
                    <span className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1 text-xs font-semibold text-[#17201D]">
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
              <div className="flex items-center gap-3 text-xs font-medium text-[#2F3A35]">
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#5B8DEF]" />{t('dashboard.daily.goods')}</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#5B8DEF]/45" />{t('dashboard.daily.services')}</span>
              </div>
            }
          >
            {loading || !o ? <Skeleton className="h-[260px]" /> : (
              <Suspense fallback={<Skeleton className="h-[260px]" />}>
                <DailySalesChart daily={o.daily} labels={{ goods: t('dashboard.daily.goods'), services: t('dashboard.daily.services') }} />
              </Suspense>
            )}
          </Panel>
          <Panel title={t('dashboard.hourly.title')}
            action={o && todayTotal > 0 ? <span className="rounded-full bg-[#E3F4EF] px-2.5 py-0.5 text-xs font-semibold text-[#0B5049] tabular-nums">{formatCurrency(todayTotal)}</span> : undefined}>
            {loading || !o ? <Skeleton className="h-[260px]" /> : todayTotal === 0 ? (
              <div className="grid h-32 place-items-center rounded-xl border border-dashed xl:h-[260px] border-[#17201D]/10 px-6 text-center text-sm text-[#5F675F]">{t('dashboard.hourly.empty')}</div>
            ) : (
              <Suspense fallback={<Skeleton className="h-[260px]" />}>
                <HourlyChart hours={o.hourlyToday} />
              </Suspense>
            )}
          </Panel>
        </div>

        {/* What sells by category, which items, and how people pay */}
        <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-3">
          <Panel title={t('dashboard.categories.title')}>
            {loading || !o ? <Skeleton className="h-[260px]" /> : o.categories.length === 0 ? (
              <p className="text-sm text-[#5F675F]">{t('dashboard.empty')}</p>
            ) : (
              <>
                <div className="relative mx-auto h-[180px] w-[180px]">
                  <Suspense fallback={<Skeleton className="h-full w-full rounded-full" />}>
                    <ShareDonut slices={o.categories.slice(0, 7).map((c) => ({ name: c.category, value: c.revenue }))} />
                  </Suspense>
                  <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
                    <div>
                      <p className="text-xs text-[#5F675F]">{t('dashboard.methods.total')}</p>
                      <p className="text-sm font-bold text-[#17201D] tabular-nums">{formatCurrency(categoryTotal)}</p>
                    </div>
                  </div>
                </div>
                <ul className="mt-4 space-y-2">
                  {o.categories.slice(0, 7).map((c, i) => (
                    <li key={c.category} className="flex items-center gap-2 text-sm">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: SERIES[i % SERIES.length] }} />
                      <span className="min-w-0 flex-1 truncate text-[#17201D]">{c.category}</span>
                      <span className="text-xs font-semibold text-[#2F3A35] tabular-nums">{pct(c.share)}</span>
                      <span className="w-28 text-right font-semibold text-[#17201D] tabular-nums">{formatCurrency(c.revenue)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Panel>

          <Panel title={t('dashboard.topItems.title')}>
            {loading || !o ? <Skeleton className="h-[260px]" /> : o.topItems.length === 0 ? (
              <p className="text-sm text-[#5F675F]">{t('dashboard.empty')}</p>
            ) : (
              <>
                {/* One colour per item, widest first */}
                <div className="space-y-1.5">
                  {o.topItems.slice(0, 5).map((item, i) => (
                    <motion.div key={`${item.name}-bar-${i}`} className="h-6 rounded-lg" style={{ background: SERIES[(i + 2) % SERIES.length] }}
                      initial={{ width: 0 }} animate={{ width: `${Math.max(8, (item.quantity / maxItemQty) * 100)}%` }} transition={{ duration: 0.5, ease: 'easeOut', delay: i * 0.05 }} />
                  ))}
                </div>
                <ul className="mt-4 space-y-2">
                  {o.topItems.slice(0, 5).map((item, i) => (
                    <li key={`${item.name}-${i}`} className="flex items-center gap-2 text-sm">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: SERIES[(i + 2) % SERIES.length] }} />
                      <span className="min-w-0 flex-1 truncate text-[#17201D]">
                        {item.name}
                        {item.isService && <span className="ml-1.5 text-[11px] font-semibold text-[#9A5B05]">{t('dashboard.daily.services')}</span>}
                      </span>
                      <span className="shrink-0 font-semibold text-[#17201D] tabular-nums">{item.quantity.toLocaleString('id-ID')}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Panel>

          <Panel title={t('dashboard.methods.title')}>
            {loading || !o ? <Skeleton className="h-[260px]" /> : methods.length === 0 ? (
              <p className="text-sm text-[#5F675F]">{t('dashboard.empty')}</p>
            ) : (
              <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${Math.max(methods.length, 2)}, minmax(0, 1fr))` }}>
                {methods.map((m, i) => (
                  <div key={m.method} className="flex min-w-0 flex-col items-center">
                    <div className="relative flex h-44 w-full items-end overflow-hidden rounded-2xl bg-[#17201D]/[0.05]">
                      <motion.div className="w-full rounded-2xl" style={{ background: METHOD_COLORS[i % METHOD_COLORS.length] }}
                        initial={{ height: 0 }} animate={{ height: `${Math.max(8, (m.revenue / maxMethod) * 100)}%` }} transition={{ duration: 0.6, ease: 'easeOut', delay: i * 0.06 }} />
                    </div>
                    <p className="mt-2 w-full truncate text-center text-xs font-medium text-[#2F3A35]" title={methodLabel(m.method)}>{methodLabel(m.method)}</p>
                    <span className="mt-1 rounded-full border px-2 py-0.5 text-xs font-semibold tabular-nums text-[#17201D]" style={{ borderColor: METHOD_COLORS[i % METHOD_COLORS.length] }}>{methodTotal ? pct(m.revenue / methodTotal) : '0%'}</span>
                    <p className="mt-0.5 text-[11px] text-[#5F675F] tabular-nums">{m.count}× · {formatCurrency(m.revenue)}</p>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>

        {/* Latest sales, with the owner's notices beside them */}
        <div className="grid grid-cols-1 items-start gap-3 md:gap-4 xl:grid-cols-3">
          <Panel title={t('dashboard.recent.title')} className="xl:col-span-2"
            action={<Link href="/pos/history" className="text-sm font-semibold text-[#0F5F56] underline-offset-2 hover:underline">{t('dashboard.viewAll')}</Link>}>
            {loading || !o ? <Skeleton className="h-[240px]" /> : o.recent.length === 0 ? (
              <p className="text-sm text-[#5F675F]">{t('dashboard.empty')}</p>
            ) : (
              <>
                {/* Phones: one row per sale instead of a table that scrolls sideways */}
                <ul className="-mx-4 divide-y divide-[#17201D]/[0.06] border-t border-[#17201D]/[0.06] md:hidden">
                  {o.recent.map((r, i) => (
                    <li key={r.id} className="flex items-start gap-3 px-4 py-3">
                      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-bold text-white ${AVATAR[i % AVATAR.length]}`}>{initials(r.customerName ?? t('dashboard.recent.walkIn'))}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-[#17201D]">
                          {r.customerName ?? t('dashboard.recent.walkIn')}
                          {r.serviceNote && <span className="ml-2 text-[11px] font-semibold text-[#0F5F56]">{t('dashboard.recent.serviceNote')}</span>}
                        </p>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-[#5F675F]">{r.number || '—'}</p>
                        <p className="mt-0.5 text-xs text-[#5F675F] tabular-nums">{shortTime(r.createdAt)} · {r.items} {t('dashboard.recent.items').toLowerCase()} · {methodLabel(r.paymentMethod)}</p>
                      </div>
                      <p className="shrink-0 text-sm font-bold text-[#17201D] tabular-nums">{formatCurrency(r.total)}</p>
                    </li>
                  ))}
                </ul>
                <div className="-mx-4 hidden overflow-x-auto md:-mx-5 md:block">
                  <table className="w-full min-w-[640px] text-sm">
                    <thead>
                      <tr className="border-y border-[#17201D]/[0.06] bg-[#17201D]/[0.02] text-left text-xs font-semibold text-[#2F3A35]">
                        <th className="px-4 py-2.5 md:px-5">{t('dashboard.recent.number')}</th>
                        <th className="px-3 py-2.5">{t('dashboard.recent.time')}</th>
                        <th className="px-3 py-2.5">{t('dashboard.recent.customer')}</th>
                        <th className="px-3 py-2.5 text-right">{t('dashboard.recent.items')}</th>
                        <th className="px-3 py-2.5">{t('dashboard.recent.method')}</th>
                        <th className="px-4 py-2.5 text-right md:px-5">{t('dashboard.recent.total')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#17201D]/[0.06]">
                      {o.recent.map((r, i) => (
                        <tr key={r.id} className="hover:bg-white/50">
                          <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-[#2F3A35] md:px-5">{r.number || '—'}</td>
                          <td className="whitespace-nowrap px-3 py-3 text-[#5F675F] tabular-nums">{shortTime(r.createdAt)}</td>
                          <td className="px-3 py-3">
                            <span className="inline-flex items-center gap-2">
                              <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white ${AVATAR[i % AVATAR.length]}`}>{initials(r.customerName ?? t('dashboard.recent.walkIn'))}</span>
                              <span className="font-medium text-[#17201D]">{r.customerName ?? t('dashboard.recent.walkIn')}</span>
                              {r.serviceNote && <span className="whitespace-nowrap rounded-full bg-[#E3F4EF] px-2 py-0.5 text-[11px] font-semibold text-[#0B5049]">{t('dashboard.recent.serviceNote')}</span>}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-right text-[#5F675F] tabular-nums">{r.items}</td>
                          <td className="px-3 py-3">
                            <span className="whitespace-nowrap rounded-full border border-[#E4E6E7] bg-white px-2.5 py-0.5 text-xs font-semibold text-[#2F3A35]">{methodLabel(r.paymentMethod)}</span>
                          </td>
                          <td className="px-4 py-3 text-right font-bold text-[#17201D] tabular-nums md:px-5">{formatCurrency(r.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Panel>

          <NoticesPanel />
        </div>

        {/* The workshop floor, what is running out, and the cashier devices */}
        <div className="grid grid-cols-1 items-start gap-3 md:gap-4 lg:grid-cols-3">
          <Panel title={t('dashboard.mechanics.title')}>
            {loading || !o ? <Skeleton className="h-[120px]" /> : o.mechanicsToday.length === 0 ? (
              <p className="text-sm text-[#5F675F]">{t('dashboard.mechanics.empty')}</p>
            ) : (
              <ul className="divide-y divide-[#17201D]/[0.06]">
                {o.mechanicsToday.map((m, i) => (
                  <li key={m.mechanicId} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-xs font-bold text-white ${AVATAR[(i + 2) % AVATAR.length]}`}>{initials(m.name)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-[#17201D]">{m.name}</p>
                      <p className="text-xs text-[#5F675F]">{t('dashboard.mechanics.done').replace('{n}', String(m.paidToday))}</p>
                    </div>
                    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${m.openNotes > 0 ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-[#E4E6E7] bg-white text-[#2F3A35]'}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${m.openNotes > 0 ? 'bg-amber-500' : 'bg-[#3FB3A3]'}`} />
                      {m.openNotes > 0 ? t('dashboard.mechanics.busy').replace('{n}', String(m.openNotes)) : t('dashboard.mechanics.idle')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title={t('dashboard.lowStock.title')}
            action={lowStock && lowStock.length > 0 ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 tabular-nums">{lowStock.length}</span> : undefined}>
            {!lowStock ? <Skeleton className="h-[120px]" /> : lowStock.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-[#2F3A35]"><CheckCircle2 className="h-4 w-4 text-[#0F5F56]" />{t('dashboard.lowStock.none')}</p>
            ) : (
              <>
                <ul className="divide-y divide-[#17201D]/[0.06]">
                  {lowStock.slice(0, 5).map((s) => (
                    <li key={`${s.productId}-${s.outletName}`} className="flex items-center gap-3 py-2 first:pt-0">
                      <span className="min-w-0 flex-1 truncate text-sm text-[#17201D]">{s.productName}</span>
                      <span className="shrink-0 rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 tabular-nums">{t('dashboard.lowStock.left').replace('{n}', String(s.currentStock))}</span>
                    </li>
                  ))}
                </ul>
                <button onClick={() => inventoryAccess.guard() && router.push('/warehouse/stock')}
                  className="mt-3 text-sm font-semibold text-[#0F5F56] underline-offset-2 hover:underline">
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
