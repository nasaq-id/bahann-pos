'use client'

import { lazy, Suspense, useState } from 'react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { StatCard } from '@/components/ui/StatCard'
import { FilterBar } from '@/components/ui/FilterBar'
import { EmptyState } from '@/components/ui/EmptyState'
import { trpc } from '@/lib/trpc/client'
import { formatCurrency } from '@/lib/utils'
import { ChartSkeleton } from '@/components/ui/Skeletons'
import { DollarSign, TrendingUp, BarChart3, Receipt } from 'lucide-react'
import { DataTable } from '@/components/ui/DataTable'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { periodInput, periodLabel, type DateSpan, type ReportPeriod } from '@/lib/business/reportPeriod'

const RevenueAreaChart = lazy(() => import('@/components/charts/RevenueAreaChartLazy'))
const DailyRevenueBarChart = lazy(() => import('@/components/charts/DailyRevenueBarChartLazy'))

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })
}

function fmtDateTime(d: string) {
  return new Date(d).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export default function RevenueTrackingPage() {
  const [selectedOutletId, setSelectedOutletId] = useState('')
  const [dateRange, setDateRange] = useState<1 | 7 | 14 | 30 | 0>(1)
  const [span, setSpan] = useState<DateSpan | null>(null)
  const period: ReportPeriod = span ?? dateRange
  const { t } = useLanguage()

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
  const { data: recentTransactions } = trpc.dashboard.getRecentTransactions.useQuery({
    outletId: selectedOutletId || undefined,
    limit: 10,
    ...periodInput(period),
    statuses: ['completed'],
  })

  const totalRevenue = salesTrend?.reduce((s, d) => s + d.revenue, 0) || 0
  const averageDaily = salesTrend && salesTrend.length > 0 ? totalRevenue / salesTrend.length : 0

  const growthRate = (() => {
    if (!salesTrend || salesTrend.length < 2) return 0
    const half = Math.floor(salesTrend.length / 2)
    const first = salesTrend.slice(0, half).reduce((s, d) => s + d.revenue, 0)
    const second = salesTrend.slice(half).reduce((s, d) => s + d.revenue, 0)
    return first === 0 ? 0 : ((second - first) / first) * 100
  })()

  const outletOptions = outlets.map((o) => ({ value: o.id, label: o.name }))
  const avgTicket = stats?.transactionCount ? stats.totalRevenue / stats.transactionCount : 0

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('reports.daily.title')} subtitle={t('reports.daily.subtitle')} />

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

      <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatCard
          icon={<DollarSign />}
          label={t('reports.stat.revenue')}
          value={formatCurrency(totalRevenue)}
          color="blue"
          sub={periodLabel(period, t)}
        />
        <StatCard
          icon={<TrendingUp />}
          label={t('reports.stat.avgDaily')}
          value={formatCurrency(averageDaily)}
          color="green"
          sub={t('reports.stat.itemsSoldSub').replace('{n}', (stats?.totalItemsSold || 0).toLocaleString('id-ID'))}
        />
        <StatCard
          icon={<BarChart3 />}
          label={t('reports.stat.growth')}
          value={`${growthRate >= 0 ? '+' : ''}${growthRate.toFixed(1)}%`}
          color={growthRate >= 0 ? 'green' : 'red'}
          sub={t('reports.stat.growthSub')}
        />
        <StatCard
          icon={<Receipt />}
          label={t('reports.stat.transactions')}
          value={(stats?.transactionCount || 0).toLocaleString('id-ID')}
          color="yellow"
          sub={t('reports.stat.avgTicket').replace('{amount}', formatCurrency(avgTicket))}
        />
      </div>

      <SectionCard title={t('reports.chart.revenueTrend')}>
        {salesTrend && salesTrend.length > 0 ? (
          <Suspense fallback={<ChartSkeleton height={220} />}>
            <RevenueAreaChart
              data={salesTrend}
              formatCurrency={formatCurrency}
              formatDate={fmtDate}
              className="h-[220px] md:h-[384px]"
              hideMobileYAxis
            />
          </Suspense>
        ) : (
          <EmptyState
            icon={<DollarSign />}
            title={t('reports.chart.noRevenue')}
            description={t('reports.daily.emptyBody')}
          />
        )}
      </SectionCard>

      <SectionCard title={t('reports.daily.compare')}>
        {salesTrend && salesTrend.length > 0 ? (
          <Suspense fallback={<ChartSkeleton height={180} />}>
            <DailyRevenueBarChart
              data={salesTrend}
              formatCurrency={formatCurrency}
              formatDate={fmtDate}
              className="h-[180px] md:h-[320px]"
              hideMobileYAxis
            />
          </Suspense>
        ) : (
          <EmptyState
            icon={<BarChart3 />}
            title={t('reports.chart.noSales')}
            description={t('reports.daily.emptyBody')}
          />
        )}
      </SectionCard>

      <DataTable
        title={t('reports.daily.recent')}
        rows={recentTransactions ?? []}
        rowKey={(tx) => tx.id}
        loading={!recentTransactions}
        empty={
          <EmptyState
            icon={<Receipt />}
            title={t('reports.daily.noSales')}
            description={t('reports.daily.emptyBody')}
          />
        }
        columns={[
          {
            key: 'product',
            header: t('inventory.col.product'),
            cell: (tx) => <span className="font-semibold text-fg">{tx.productName}</span>,
          },
          { key: 'outlet', header: t('inventory.col.outlet'), cell: (tx) => tx.outletName },
          {
            key: 'time',
            header: t('transactions.list.col.time'),
            cell: (tx) => fmtDateTime(tx.date),
            className: 'whitespace-nowrap tabular-nums',
          },
          { key: 'qty', header: t('transactions.export.col.qty'), align: 'right', cell: (tx) => `${tx.quantity}×` },
          {
            key: 'revenue',
            header: t('history.col.revenue'),
            align: 'right',
            cell: (tx) => formatCurrency(tx.revenue),
            className: 'whitespace-nowrap font-bold text-fg',
          },
        ]}
        mobile={(tx) => (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-fg">{tx.productName}</p>
              <p className="truncate text-xs text-muted">
                {tx.outletName} · {fmtDateTime(tx.date)}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-sm font-bold text-fg tabular-nums">{formatCurrency(tx.revenue)}</p>
              <p className="text-xs text-muted">{tx.quantity}×</p>
            </div>
          </div>
        )}
      />
    </div>
  )
}
