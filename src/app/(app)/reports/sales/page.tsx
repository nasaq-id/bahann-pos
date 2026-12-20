'use client'

import { lazy, Suspense, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { StatCard } from '@/components/ui/StatCard'
import { FilterBar } from '@/components/ui/FilterBar'
import { UpgradeModal } from '@/components/ui/UpgradeModal'
import { trpc } from '@/lib/trpc/client'
import { ChartSkeleton } from '@/components/ui/Skeletons'
import { formatCurrency } from '@/lib/utils'
import { getLimits } from '@/lib/plans'
import { ManualDiscountReport } from '@/components/reports/ManualDiscountReport'
import ReportExporter from '@/components/reports/ReportExporter'
import { DollarSign, TrendingUp, Receipt, Package, Lock } from 'lucide-react'
import { CHART_SERIES } from '@/components/charts/palette'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { periodInput, periodLabel, type DateSpan, type ReportPeriod } from '@/lib/business/reportPeriod'

const RevenueLineChart = lazy(() => import('@/components/charts/RevenueLineChartLazy'))
const ItemsSoldBarChart = lazy(() => import('@/components/charts/ItemsSoldBarChartLazy'))
/** Short axis label, e.g. "27 Nov": full dates crowd a phone-width chart. */
const formatDate = (date: string) => new Date(date).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })

const RevenuePieChart = lazy(() => import('@/components/charts/RevenuePieChartLazy'))

const COLORS = CHART_SERIES

export default function ReportsPage() {
  const [selectedOutletId, setSelectedOutletId] = useState('')
  const [dateRange, setDateRange] = useState<1 | 7 | 14 | 30 | 0>(30)
  const [span, setSpan] = useState<DateSpan | null>(null)
  const period: ReportPeriod = span ?? dateRange
  const { t } = useLanguage()
  const [showUpgradeModal, setShowUpgradeModal] = useState(false)

  const { data: planData } = trpc.auth.getPlan.useQuery()
  const canExport = getLimits(planData?.plan ?? 'free').canExport
  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const outlets = outletsResponse?.outlets || []

  const { data: stats } = trpc.dashboard.getStats.useQuery({
    outletId: selectedOutletId || undefined,
    ...periodInput(period),
  })
  const { data: salesTrend } = trpc.dashboard.getSalesTrend.useQuery({
    outletId: selectedOutletId || undefined,
    ...periodInput(period),
  })
  // Ranked by revenue, as the card's title says (this page is for those who see revenue).
  const { data: topProducts } = trpc.dashboard.getTopProducts.useQuery({
    outletId: selectedOutletId || undefined,
    ...periodInput(period),
    sortBy: 'revenue',
  })

  const avgDailyRevenue = salesTrend?.length ? salesTrend.reduce((s, d) => s + d.revenue, 0) / salesTrend.length : 0
  const avgItemsPerDay = salesTrend?.length ? salesTrend.reduce((s, d) => s + d.itemsSold, 0) / salesTrend.length : 0
  const highestRevenue = salesTrend?.length ? Math.max(...salesTrend.map((d) => d.revenue)) : 0
  const lowestRevenue = salesTrend?.length ? Math.min(...salesTrend.map((d) => d.revenue)) : 0

  const pieData = topProducts?.map((p, i) => ({
    name: p.productName,
    value: p.totalRevenue ?? 0,
    color: COLORS[i % COLORS.length],
  }))
  const outletOptions = outlets.map((o) => ({ value: o.id, label: o.name }))

  const avgTicket = stats?.transactionCount ? stats.totalRevenue / stats.transactionCount : 0
  const empty = (text: string, height: string) => (
    <div className={`flex items-center justify-center text-sm text-muted ${height}`}>{text}</div>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('reports.sales.title')}
        subtitle={t('reports.sales.subtitle')}
        action={
          canExport ? (
            <ReportExporter
              outletId={selectedOutletId || undefined}
              outletName={outlets.find((o) => o.id === selectedOutletId)?.name}
              period={period}
            />
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowUpgradeModal(true)}
              iconLeft={<Lock className="h-4 w-4" aria-hidden />}
            >
              {t('reports.upgradeExport')}
            </Button>
          )
        }
      />

      <FilterBar
        outlets={outletOptions}
        outletValue={selectedOutletId}
        onOutletChange={setSelectedOutletId}
        outletPlaceholder={t('dashboard.allOutlets')}
        periodValue={dateRange}
        onPeriodChange={(v) => setDateRange(v as 1 | 7 | 14 | 30 | 0)}
        span={span}
        onSpanChange={setSpan}
      />

      {/* Key figures: one row, each with one line of detail */}
      <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatCard
          icon={<DollarSign />}
          label={t('reports.stat.revenue')}
          value={formatCurrency(stats?.totalRevenue || 0)}
          color="blue"
          sub={periodLabel(period, t)}
        />
        <StatCard
          icon={<TrendingUp />}
          label={t('reports.stat.avgDaily')}
          value={formatCurrency(avgDailyRevenue)}
          color="green"
          sub={
            salesTrend?.length
              ? t('reports.stat.highLow')
                  .replace('{high}', formatCurrency(highestRevenue))
                  .replace('{low}', formatCurrency(lowestRevenue))
              : undefined
          }
        />
        <StatCard
          icon={<Receipt />}
          label={t('reports.stat.transactions')}
          value={(stats?.transactionCount || 0).toLocaleString('id-ID')}
          color="yellow"
          sub={t('reports.stat.avgTicket').replace('{amount}', formatCurrency(avgTicket))}
        />
        <StatCard
          icon={<Package />}
          label={t('reports.stat.itemsSold')}
          value={(stats?.totalItemsSold || 0).toLocaleString('id-ID')}
          color="pink"
          sub={t('reports.stat.perDay').replace('{n}', Math.round(avgItemsPerDay).toLocaleString('id-ID'))}
        />
      </div>

      <SectionCard title={t('reports.chart.revenueTrend')}>
        {salesTrend && salesTrend.length > 0 ? (
          <Suspense fallback={<ChartSkeleton height={200} />}>
            <RevenueLineChart
              data={salesTrend}
              formatCurrency={formatCurrency}
              formatDate={formatDate}
              className="h-[200px] md:h-[320px]"
              hideMobileYAxis
            />
          </Suspense>
        ) : (
          empty(t('reports.chart.noRevenue'), 'h-[200px] md:h-80')
        )}
      </SectionCard>

      <SectionCard title={t('reports.chart.itemsSold')}>
        {salesTrend && salesTrend.length > 0 ? (
          <Suspense fallback={<ChartSkeleton height={160} />}>
            <ItemsSoldBarChart
              data={salesTrend}
              formatDate={formatDate}
              className="h-[160px] md:h-[320px]"
              hideMobileYAxis
            />
          </Suspense>
        ) : (
          empty(t('reports.chart.noSales'), 'h-[160px] md:h-80')
        )}
      </SectionCard>

      <div className="grid grid-cols-1 gap-3 md:gap-4 lg:grid-cols-2">
        <SectionCard title={t('reports.chart.topProducts')}>
          {topProducts && topProducts.length > 0 ? (
            <div className="space-y-3">
              {topProducts.map((p, i) => {
                const pct = stats?.totalRevenue ? ((p.totalRevenue ?? 0) / stats.totalRevenue) * 100 : 0
                return (
                  <div key={p.productId} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <div
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                          style={{ backgroundColor: COLORS[i % COLORS.length] }}
                        >
                          {i + 1}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-fg">{p.productName}</p>
                          <p className="truncate text-xs text-muted">
                            {p.totalQuantity}× · {p.productSku}
                          </p>
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-sm font-bold text-fg tabular-nums">{formatCurrency(p.totalRevenue ?? 0)}</p>
                        <p className="text-xs text-muted tabular-nums">
                          {pct.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
                        </p>
                      </div>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{ width: `${pct}%`, backgroundColor: COLORS[i % COLORS.length] }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            empty(t('reports.chart.noSales'), 'py-10')
          )}
        </SectionCard>

        <SectionCard title={t('reports.chart.share')}>
          {pieData && pieData.length > 0 ? (
            <Suspense fallback={<ChartSkeleton height={320} />}>
              <RevenuePieChart data={pieData} formatCurrency={formatCurrency} />
            </Suspense>
          ) : (
            empty(t('reports.chart.noSales'), 'h-[200px] md:h-80')
          )}
        </SectionCard>
      </div>

      <ManualDiscountReport outletId={selectedOutletId || undefined} period={period} />

      <UpgradeModal
        isOpen={showUpgradeModal}
        onClose={() => setShowUpgradeModal(false)}
        feature="export"
        currentPlan={planData?.plan ?? 'free'}
      />
    </div>
  )
}
