'use client'

import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { StatCard } from '@/components/ui/StatCard'
import { FilterRow, FilterSearch, FilterSelect, PeriodPills } from '@/components/ui/FilterBar'
import { EmptyState } from '@/components/ui/EmptyState'
import { trpc } from '@/lib/trpc/client'
import { getLimits } from '@/lib/plans'
import { formatCurrency } from '@/lib/utils'
import {
  DollarSign,
  Receipt,
  Package,
  CreditCard,
  History,
  FileText,
  FileSpreadsheet,
  Lock,
  Check,
  X,
  Undo2,
} from 'lucide-react'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { businessDate } from '@/lib/business/timezone'
import { periodInput, periodLabel, type DateSpan, type ReportPeriod } from '@/lib/business/reportPeriod'

function fmtDateTime(d: string) {
  return new Date(d).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' })
}

// Sale lines listed on the page; the full list of sales is on Transaksi.
const SALES_SHOWN = 200

const STATUS_BADGE: Record<string, string> = {
  completed: 'bg-success-bg text-success',
  voided: 'bg-danger-bg text-danger',
  refunded: 'bg-warning-bg text-warning',
}
const STATUS_ICON: Record<string, ReactNode> = {
  completed: <Check className="w-3 h-3" />,
  voided: <X className="w-3 h-3" />,
  refunded: <Undo2 className="w-3 h-3" />,
}

export default function SalesHistoryPage() {
  const [dateRange, setDateRange] = useState<1 | 7 | 14 | 30 | 0>(1)
  const [span, setSpan] = useState<DateSpan | null>(null)
  const period: ReportPeriod = span ?? dateRange
  const [selectedOutletId, setSelectedOutletId] = useState('')
  const [selectedProductId, setSelectedProductId] = useState('')
  const [searchQuery, setSearchQuery] = useState('')

  const { data: planData } = trpc.auth.getPlan.useQuery()
  const canExport = getLimits(planData?.plan ?? 'free').canExport
  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const outlets = outletsResponse?.outlets || []
  const { data: productsResponse } = trpc.products.getAll.useQuery({ all: true })
  const products = productsResponse?.products || []

  const { data: salesTrend } = trpc.dashboard.getSalesTrend.useQuery({
    outletId: selectedOutletId || undefined,
    ...periodInput(period),
  })
  const { data: recentTransactions } = trpc.dashboard.getRecentTransactions.useQuery({
    outletId: selectedOutletId || undefined,
    limit: SALES_SHOWN,
    ...periodInput(period),
  })
  // Per-product figures come from the database for the whole period, not from the sales listed below.
  const { data: productTotals } = trpc.dashboard.getTopProducts.useQuery({
    outletId: selectedOutletId || undefined,
    limit: 1000,
    ...periodInput(period),
  })
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null)
  const { data: stats } = trpc.dashboard.getStats.useQuery({
    outletId: selectedOutletId || undefined,
    ...periodInput(period),
  })
  const { data: inventoryList } = trpc.stock.getInventoryList.useQuery({ outletId: selectedOutletId || undefined })

  const filteredTransactions = recentTransactions?.filter((tx) => {
    if (selectedProductId && !tx.id.includes(selectedProductId)) {
      // Filter by product name since the flat tx has productName
      const prod = products.find((p) => p.id === selectedProductId)
      if (prod && tx.productName !== prod.name) return false
    }
    if (!searchQuery) return true
    const q = searchQuery.toLowerCase()
    return (
      tx.productName.toLowerCase().includes(q) ||
      tx.outletName.toLowerCase().includes(q) ||
      tx.productSku?.toLowerCase().includes(q) ||
      tx.transactionId?.toLowerCase().includes(q) ||
      tx.cashierName?.toLowerCase().includes(q)
    )
  })

  // Per product for the period, every product (also the unsold ones), with its stock now.
  const productSummary = (() => {
    const sold = new Map((productTotals ?? []).map((p) => [p.productId, p]))
    const rows = products.map((p) => ({
      id: p.id,
      name: p.name,
      sku: p.sku || '',
      totalQty: sold.get(p.id)?.totalQuantity ?? 0,
      totalRevenue: sold.get(p.id)?.totalRevenue ?? 0,
      // Only stock-tracked products are in the inventory list; services and other untracked items have no stock.
      currentStock: inventoryList?.find((i) => i.id === p.id)?.currentStock ?? null,
    }))
    for (const p of productTotals ?? []) {
      if (!rows.some((r) => r.id === p.productId)) {
        rows.push({
          id: p.productId,
          name: p.productName,
          sku: p.productSku === 'N/A' ? '' : p.productSku,
          totalQty: p.totalQuantity,
          totalRevenue: p.totalRevenue ?? 0,
          currentStock: null,
        })
      }
    }
    const q = searchQuery.toLowerCase()
    return rows
      .filter(
        (r) =>
          (!selectedProductId || r.id === selectedProductId) &&
          (!q || r.name.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q)),
      )
      .sort((x, y) => y.totalRevenue - x.totalRevenue)
  })()
  type ProductRow = (typeof productSummary)[number]
  type SaleLine = NonNullable<typeof filteredTransactions>[number]
  const sum = <R,>(rows: R[], f: (r: R) => number) => rows.reduce((n, r) => n + f(r), 0)
  const stockTone = (n: number) =>
    n <= 0 ? 'bg-danger-bg text-danger' : n <= 5 ? 'bg-warning-bg text-warning' : 'bg-success-bg text-success'
  const statusPill = (status: string) => (
    <Pill className={STATUS_BADGE[status] || 'bg-surface-soft text-muted'}>
      {STATUS_ICON[status]}
      {t(`export.status.${status}`)}
    </Pill>
  )

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    setExporting(format)
    try {
      const { downloadXlsx, downloadPdf } = await import('@/lib/exporters/sheet')
      const { exportWords } = await import('@/lib/exporters/transactions-exporter')
      const { periodLine } = await import('@/lib/exporters/report-exporter')
      const header = {
        title: t('history.export.title'),
        store: branding?.storeName || undefined,
        logoUrl: branding?.logoUrl,
        lines: [
          periodLine(period, t),
          `${t('transactions.export.filter.outlet')}: ${outlets.find((o) => o.id === selectedOutletId)?.name ?? t('transactions.export.allOutlets')}`,
          ...(searchQuery ? [`${t('movements.export.search')}: ${searchQuery}`] : []),
        ],
      }
      const perProduct = {
        name: t('history.perProduct'),
        rows: productSummary,
        columns: [
          { header: t('inventory.col.product'), value: (p: ProductRow) => p.name },
          { header: t('inventory.col.sku'), value: (p: ProductRow) => p.sku || null },
          { header: t('history.col.sold'), kind: 'number' as const, value: (p: ProductRow) => p.totalQty, total: true },
          {
            header: t('history.col.revenue'),
            kind: 'money' as const,
            value: (p: ProductRow) => p.totalRevenue,
            total: true,
          },
          { header: t('history.col.stockNow'), kind: 'number' as const, value: (p: ProductRow) => p.currentStock },
        ],
      }
      const daily = {
        name: t('reports.export.sheet.daily'),
        rows: salesTrend ?? [],
        columns: [
          { header: t('reports.export.col.date'), kind: 'date' as const, value: (d: { date: string }) => d.date },
          {
            header: t('history.col.revenue'),
            kind: 'money' as const,
            value: (d: { revenue: number }) => d.revenue,
            total: true,
          },
          {
            header: t('reports.export.col.itemsSold'),
            kind: 'number' as const,
            value: (d: { itemsSold: number }) => d.itemsSold,
            total: true,
          },
        ],
      }
      const lines = {
        name: t('history.lines'),
        rows: filteredTransactions ?? [],
        columns: [
          { header: t('transactions.export.col.id'), value: (l: SaleLine) => l.transactionId },
          { header: t('transactions.export.col.date'), kind: 'datetime' as const, value: (l: SaleLine) => l.date },
          { header: t('inventory.col.product'), value: (l: SaleLine) => l.productName },
          { header: t('inventory.col.sku'), value: (l: SaleLine) => l.productSku },
          { header: t('inventory.col.outlet'), value: (l: SaleLine) => l.outletName },
          { header: t('transactions.export.col.cashier'), value: (l: SaleLine) => l.cashierName },
          { header: t('transactions.export.col.status'), value: (l: SaleLine) => t(`export.status.${l.status}`) },
          { header: t('transactions.export.col.qty'), kind: 'number' as const, value: (l: SaleLine) => l.quantity },
          { header: t('history.col.revenue'), kind: 'money' as const, value: (l: SaleLine) => l.revenue },
        ],
      }
      const stamp = businessDate()
      if (format === 'xlsx')
        await downloadXlsx(`riwayat-penjualan-${stamp}.xlsx`, header, [perProduct, daily, lines], exportWords(t))
      else
        await downloadPdf(`riwayat-penjualan-${stamp}.pdf`, header, [perProduct, daily], exportWords(t), {
          orientation: 'portrait',
          summary: [
            [t('reports.export.summary.revenue'), formatCurrency(stats?.totalRevenue || 0)],
            [t('reports.export.summary.transactions'), String(stats?.transactionCount || 0)],
            [t('reports.export.summary.items'), (stats?.totalItemsSold || 0).toLocaleString('id-ID')],
          ],
        })
      showToast(t('reports.export.done'), 'success')
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(null)
    }
  }

  const outletOptions = outlets.map((o) => ({ value: o.id, label: o.name }))
  const avgTx = stats?.transactionCount ? stats.totalRevenue / stats.transactionCount : 0

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('reports.history.title')}
        subtitle={t('reports.history.subtitle')}
        action={
          canExport ? (
            <div className="flex flex-wrap items-center gap-2" title={t('history.export.contents')}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleExport('xlsx')}
                disabled={exporting !== null || !productTotals}
                loading={exporting === 'xlsx'}
                iconLeft={<FileSpreadsheet className="h-4 w-4" aria-hidden />}
              >
                {exporting === 'xlsx' ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleExport('pdf')}
                disabled={exporting !== null || !productTotals}
                loading={exporting === 'pdf'}
                iconLeft={<FileText className="h-4 w-4" aria-hidden />}
              >
                {exporting === 'pdf' ? t('transactions.export.exporting') : t('transactions.export.pdf')}
              </Button>
            </div>
          ) : (
            <a
              href="/settings/subscriptions"
              className="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-warning hover:underline"
            >
              <Lock className="h-4 w-4" aria-hidden /> {t('transactions.export.locked')}
            </a>
          )
        }
      />

      {/* Filters: outlet and period where the other report tabs have them, then search and product. */}
      <div className="space-y-2">
        <FilterRow>
          <FilterSelect
            value={selectedOutletId}
            onChange={setSelectedOutletId}
            options={outletOptions}
            placeholder={t('dashboard.allOutlets')}
            className="md:w-52"
          />
          <PeriodPills
            value={dateRange}
            onChange={(v) => setDateRange(v as 1 | 7 | 14 | 30 | 0)}
            span={span}
            onSpanChange={setSpan}
          />
        </FilterRow>
        <FilterRow>
          <FilterSearch
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder={t('reports.history.search')}
            className="md:flex-1"
          />
          <FilterSelect
            value={selectedProductId}
            onChange={setSelectedProductId}
            options={products.map((p) => ({ value: p.id, label: `${p.name} (${p.sku})` }))}
            placeholder={t('reports.history.allProducts')}
            className="md:w-72"
          />
        </FilterRow>
      </div>

      {/* Key figures for the period */}
      <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatCard
          icon={<DollarSign />}
          label={t('reports.stat.revenue')}
          value={formatCurrency(stats?.totalRevenue || 0)}
          color="blue"
          sub={periodLabel(period, t)}
        />
        <StatCard
          icon={<Receipt />}
          label={t('reports.stat.transactions')}
          value={(stats?.transactionCount || 0).toLocaleString('id-ID')}
          color="yellow"
          sub={t('reports.stat.completed')}
        />
        <StatCard
          icon={<Package />}
          label={t('reports.stat.itemsSold')}
          value={(stats?.totalItemsSold || 0).toLocaleString('id-ID')}
          color="pink"
          sub={t('reports.stat.units')}
        />
        <StatCard
          icon={<CreditCard />}
          label={t('reports.stat.avgTicketLabel')}
          value={formatCurrency(avgTx)}
          color="green"
          sub={t('reports.stat.perSale')}
        />
      </div>

      {/* Per product for the period */}
      <DataTable
        rows={productSummary}
        pageSize={25}
        rowKey={(p) => p.id}
        loading={!productTotals}
        title={t('history.perProduct')}
        rowClassName={(p) => (p.totalQty === 0 ? 'opacity-60' : '')}
        columns={[
          {
            key: 'name',
            header: t('inventory.col.product'),
            cell: (p) => (
              <span className="font-semibold text-fg">
                {p.name}
                {p.totalQty === 0 && (
                  <span className="ml-2 text-xs font-semibold text-muted">{t('history.notSold')}</span>
                )}
              </span>
            ),
          },
          {
            key: 'sku',
            header: t('inventory.col.sku'),
            cell: (p) => p.sku || '—',
            className: 'font-mono text-xs text-muted',
          },
          {
            key: 'sold',
            header: t('history.col.sold'),
            align: 'right',
            cell: (p) => (
              <Pill className={p.totalQty ? 'bg-primary-soft text-primary-hover' : 'bg-surface-soft text-muted'}>
                {p.totalQty.toLocaleString('id-ID')} unit
              </Pill>
            ),
          },
          {
            key: 'revenue',
            header: t('history.col.revenue'),
            align: 'right',
            cell: (p) => formatCurrency(p.totalRevenue),
            className: 'whitespace-nowrap font-bold tabular-nums text-fg',
          },
          {
            key: 'stock',
            header: t('history.col.stockNow'),
            align: 'right',
            cell: (p) =>
              p.currentStock === null ? (
                <span className="text-muted">—</span>
              ) : (
                <Pill className={stockTone(p.currentStock)}>{p.currentStock.toLocaleString('id-ID')} unit</Pill>
              ),
          },
        ]}
        totals={{
          name: t('export.total'),
          sold: `${sum(productSummary, (p) => p.totalQty).toLocaleString('id-ID')} unit`,
          revenue: formatCurrency(sum(productSummary, (p) => p.totalRevenue)),
          stock: `${sum(productSummary, (p) => p.currentStock ?? 0).toLocaleString('id-ID')} unit`,
        }}
        mobile={(p) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-fg">{p.name}</p>
              <p className="text-xs text-muted">
                {p.sku && <span className="font-mono">{p.sku} · </span>}
                {t('history.col.sold')}{' '}
                <span className="font-semibold text-primary">{p.totalQty.toLocaleString('id-ID')}</span>
                {p.currentStock !== null && (
                  <>
                    {' '}
                    · {t('history.col.stockNow')} {p.currentStock.toLocaleString('id-ID')}
                  </>
                )}
              </p>
            </div>
            <p className="shrink-0 text-sm font-bold tabular-nums text-fg">{formatCurrency(p.totalRevenue)}</p>
          </div>
        )}
        mobileTotals={
          <div className="flex items-center justify-between gap-3">
            <span>
              {t('export.total')} · {sum(productSummary, (p) => p.totalQty).toLocaleString('id-ID')} unit
            </span>
            <span className="tabular-nums">{formatCurrency(sum(productSummary, (p) => p.totalRevenue))}</span>
          </div>
        }
      />

      {/* Daily breakdown */}
      {salesTrend && salesTrend.length > 0 && (
        <DataTable
          rows={salesTrend}
          pageSize={25}
          rowKey={(d) => d.date}
          title={t('history.daily')}
          columns={[
            {
              key: 'date',
              header: t('reports.export.col.date'),
              cell: (d) => fmtDate(d.date),
              className: 'font-semibold text-fg',
            },
            {
              key: 'revenue',
              header: t('history.col.revenue'),
              align: 'right',
              cell: (d) => formatCurrency(d.revenue),
              className: 'font-semibold tabular-nums text-fg',
            },
            {
              key: 'items',
              header: t('reports.export.col.itemsSold'),
              align: 'right',
              cell: (d) => `${d.itemsSold.toLocaleString('id-ID')} unit`,
            },
          ]}
          totals={{
            date: t('export.total'),
            revenue: formatCurrency(sum(salesTrend, (d) => d.revenue)),
            items: `${sum(salesTrend, (d) => d.itemsSold).toLocaleString('id-ID')} unit`,
          }}
          mobileTotals={
            <div className="flex items-center justify-between gap-3">
              <span>
                {t('export.total')} · {sum(salesTrend, (d) => d.itemsSold).toLocaleString('id-ID')} unit
              </span>
              <span className="tabular-nums">{formatCurrency(sum(salesTrend, (d) => d.revenue))}</span>
            </div>
          }
        />
      )}

      {/* Sale lines */}
      {recentTransactions && !filteredTransactions?.length ? (
        <EmptyState
          icon={<History />}
          variant={searchQuery ? 'filtered' : 'empty'}
          title={searchQuery ? t('reports.history.emptyFiltered') : t('reports.history.empty')}
          description={searchQuery ? t('reports.history.emptyFilteredBody') : t('reports.history.emptyBody')}
          action={
            searchQuery ? (
              <Button variant="outline" onClick={() => setSearchQuery('')}>
                {t('reports.history.clearSearch')}
              </Button>
            ) : (
              <Button variant="primary" onClick={() => (window.location.href = '/pos/sales')}>
                {t('reports.history.openPos')}
              </Button>
            )
          }
        />
      ) : (
        <DataTable
          rows={filteredTransactions ?? []}
          pageSize={25}
          rowKey={(tx) => tx.id}
          loading={!recentTransactions}
          title={
            <>
              {t('history.lines')}{' '}
              <span className="font-normal text-muted">
                ({(filteredTransactions?.length ?? 0).toLocaleString('id-ID')})
              </span>
            </>
          }
          footer={t('history.linesNote').replace('{count}', String(SALES_SHOWN))}
          footerActions={
            <a href="/transactions" className="text-xs font-semibold text-primary hover:underline">
              {t('history.allSales')}
            </a>
          }
          columns={[
            {
              key: 'id',
              header: t('transactions.export.col.id'),
              cell: (tx) => tx.transactionId || '—',
              className: 'font-mono text-xs text-muted',
            },
            {
              key: 'date',
              header: t('transactions.list.col.time'),
              cell: (tx) => fmtDateTime(tx.date),
              className: 'whitespace-nowrap text-xs text-muted',
            },
            {
              key: 'product',
              header: t('inventory.col.product'),
              cell: (tx) => (
                <>
                  <span className="block font-semibold text-fg">{tx.productName}</span>
                  {tx.productSku && <span className="block font-mono text-xs text-muted">{tx.productSku}</span>}
                </>
              ),
            },
            {
              key: 'outlet',
              header: t('inventory.col.outlet'),
              from: 'lg',
              cell: (tx) => (
                <>
                  <span className="block">{tx.outletName}</span>
                  {tx.cashierName && (
                    <span className="block text-xs text-muted">
                      {t('transactions.export.col.cashier')}: {tx.cashierName}
                    </span>
                  )}
                </>
              ),
            },
            { key: 'status', header: t('transactions.export.col.status'), cell: (tx) => statusPill(tx.status) },
            {
              key: 'qty',
              header: t('transactions.export.col.qty'),
              align: 'right',
              cell: (tx) => <Pill className="bg-primary-soft text-primary-hover">{tx.quantity} unit</Pill>,
            },
            {
              key: 'revenue',
              header: t('history.col.revenue'),
              align: 'right',
              cell: (tx) => formatCurrency(tx.revenue),
              className: 'whitespace-nowrap font-bold tabular-nums text-fg',
            },
          ]}
          mobile={(tx) => (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-fg">{tx.productName}</p>
                  <p className="truncate font-mono text-xs text-muted">{tx.transactionId || '—'}</p>
                </div>
                <p className="shrink-0 text-sm font-bold tabular-nums text-fg">{formatCurrency(tx.revenue)}</p>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                {statusPill(tx.status)}
                <span className="font-semibold text-primary">{tx.quantity} unit</span>
                <span className="tabular-nums">{fmtDateTime(tx.date)}</span>
              </div>
              <p className="mt-0.5 truncate text-xs text-muted">
                {tx.outletName}
                {tx.cashierName && ` · ${t('transactions.export.col.cashier')}: ${tx.cashierName}`}
              </p>
            </>
          )}
        />
      )}
    </div>
  )
}
