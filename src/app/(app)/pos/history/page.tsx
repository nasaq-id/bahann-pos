'use client'

import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { StatCard } from '@/components/ui/StatCard'
import { FilterSearch, FilterSelect, PeriodPills } from '@/components/ui/FilterBar'
import { EmptyState } from '@/components/ui/EmptyState'
import { trpc } from '@/lib/trpc/client'
import { getLimits } from '@/lib/plans'
import { formatCurrency } from '@/lib/utils'
import { DollarSign, Receipt, Package, CreditCard, History, FileText, FileSpreadsheet, Lock, Check, X, Undo2 } from 'lucide-react'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/lib/i18n/LanguageContext'

function fmtDateTime(d: string) {
  return new Date(d).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' })
}

// Sale lines listed on the page; the full list of sales is on Transaksi.
const SALES_SHOWN = 200

const STATUS_BADGE: Record<string, string> = {
  completed: 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-300',
  voided:    'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-300',
  refunded:  'bg-yellow-100 dark:bg-yellow-900/50 text-yellow-800 dark:text-yellow-300',
}
const STATUS_ICON: Record<string, ReactNode> = {
  completed: <Check className="w-3 h-3" />,
  voided:    <X className="w-3 h-3" />,
  refunded:  <Undo2 className="w-3 h-3" />,
}

export default function SalesHistoryPage() {
  const [dateRange, setDateRange]           = useState<1 | 7 | 14 | 30 | 0>(1)
  const [selectedOutletId, setSelectedOutletId] = useState('')
  const [selectedProductId, setSelectedProductId] = useState('')
  const [searchQuery, setSearchQuery]       = useState('')

  const { data: planData }       = trpc.auth.getPlan.useQuery()
  const canExport                = getLimits(planData?.plan ?? 'free').canExport
  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const outlets                  = outletsResponse?.outlets || []
  const { data: productsResponse } = trpc.products.getAll.useQuery({ all: true })
  const products                 = productsResponse?.products || []

  const { data: salesTrend }         = trpc.dashboard.getSalesTrend.useQuery({ outletId: selectedOutletId || undefined, days: dateRange })
  const { data: recentTransactions } = trpc.dashboard.getRecentTransactions.useQuery({ outletId: selectedOutletId || undefined, limit: SALES_SHOWN, days: dateRange || undefined })
  // Per-product figures come from the database for the whole period, not from the sales listed below.
  const { data: productTotals }      = trpc.dashboard.getTopProducts.useQuery({ outletId: selectedOutletId || undefined, limit: 1000, days: dateRange })
  const { data: branding }           = trpc.businessProfile.branding.useQuery(undefined, { retry: false, staleTime: 5 * 60 * 1000 })
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null)
  const { data: stats }              = trpc.dashboard.getStats.useQuery({ outletId: selectedOutletId || undefined, days: dateRange })
  const { data: inventoryList }      = trpc.stock.getInventoryList.useQuery({ outletId: selectedOutletId || undefined })

  const filteredTransactions = recentTransactions?.filter(tx => {
    if (selectedProductId && !tx.id.includes(selectedProductId)) {
      // Filter by product name since the flat tx has productName
      const prod = products.find(p => p.id === selectedProductId)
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
    const sold = new Map((productTotals ?? []).map(p => [p.productId, p]))
    const rows = products.map(p => ({
      id: p.id,
      name: p.name,
      sku: p.sku || '',
      totalQty: sold.get(p.id)?.totalQuantity ?? 0,
      totalRevenue: sold.get(p.id)?.totalRevenue ?? 0,
      // Only stock-tracked products are in the inventory list; services and other untracked items have no stock.
      currentStock: inventoryList?.find(i => i.id === p.id)?.currentStock ?? null,
    }))
    for (const p of productTotals ?? []) {
      if (!rows.some(r => r.id === p.productId)) {
        rows.push({ id: p.productId, name: p.productName, sku: p.productSku === 'N/A' ? '' : p.productSku, totalQty: p.totalQuantity, totalRevenue: p.totalRevenue, currentStock: null })
      }
    }
    const q = searchQuery.toLowerCase()
    return rows
      .filter(r => (!selectedProductId || r.id === selectedProductId) && (!q || r.name.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q)))
      .sort((x, y) => y.totalRevenue - x.totalRevenue)
  })()
  type ProductRow = (typeof productSummary)[number]
  type SaleLine = NonNullable<typeof filteredTransactions>[number]
  const sum = <R,>(rows: R[], f: (r: R) => number) => rows.reduce((n, r) => n + f(r), 0)
  const stockTone = (n: number) => n <= 0 ? 'bg-red-100 text-red-700' : n <= 5 ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-800'
  const statusPill = (status: string) => (
    <Pill className={STATUS_BADGE[status] || 'bg-gray-100 text-gray-700'}>{STATUS_ICON[status]}{t(`export.status.${status}`)}</Pill>
  )

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    setExporting(format)
    try {
      const { downloadXlsx, downloadPdf } = await import('@/lib/exporters/sheet')
      const { exportWords } = await import('@/lib/exporters/transactions-exporter')
      const { periodLine } = await import('@/lib/exporters/report-exporter')
      const header = {
        title: t('history.export.title'),
        store: branding?.displayName || undefined,
        lines: [
          periodLine(dateRange, t),
          `${t('transactions.export.filter.outlet')}: ${outlets.find(o => o.id === selectedOutletId)?.name ?? t('transactions.export.allOutlets')}`,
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
          { header: t('history.col.revenue'), kind: 'money' as const, value: (p: ProductRow) => p.totalRevenue, total: true },
          { header: t('history.col.stockNow'), kind: 'number' as const, value: (p: ProductRow) => p.currentStock },
        ],
      }
      const daily = {
        name: t('reports.export.sheet.daily'),
        rows: salesTrend ?? [],
        columns: [
          { header: t('reports.export.col.date'), kind: 'date' as const, value: (d: { date: string }) => d.date },
          { header: t('history.col.revenue'), kind: 'money' as const, value: (d: { revenue: number }) => d.revenue, total: true },
          { header: t('reports.export.col.itemsSold'), kind: 'number' as const, value: (d: { itemsSold: number }) => d.itemsSold, total: true },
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
      const stamp = new Date().toISOString().slice(0, 10)
      if (format === 'xlsx') await downloadXlsx(`riwayat-penjualan-${stamp}.xlsx`, header, [perProduct, daily, lines], exportWords(t))
      else await downloadPdf(`riwayat-penjualan-${stamp}.pdf`, header, [perProduct, daily], exportWords(t), {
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

  const outletOptions = outlets.map(o => ({ value: o.id, label: o.name }))
  const avgTx = stats?.transactionCount ? stats.totalRevenue / stats.transactionCount : 0

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title="Riwayat Penjualan" subtitle="Lihat dan analisis semua transaksi penjualan" />

      {/* Filters: search across the whole width, then outlet, product and period in one row */}
      <SectionCard title="Filter">
        <div className="space-y-2.5">
          <FilterSearch value={searchQuery} onChange={setSearchQuery} placeholder="Cari transaksi, produk, atau kasir" />
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto]">
            <FilterSelect value={selectedOutletId} onChange={setSelectedOutletId} options={outletOptions} placeholder="Semua Outlet" />
            <FilterSelect value={selectedProductId} onChange={setSelectedProductId}
              options={products.map((p) => ({ value: p.id, label: `${p.name} (${p.sku})` }))} placeholder="Semua Produk" />
            <PeriodPills value={dateRange} onChange={(v) => setDateRange(v as 1 | 7 | 14 | 30 | 0)} className="sm:col-span-2 lg:col-span-1" />
          </div>
        </div>
      </SectionCard>

      {/* Per product for the period */}
      <DataTable
        rows={productSummary}
        rowKey={p => p.id}
        loading={!productTotals}
        title={t('history.perProduct')}
        rowClassName={p => p.totalQty === 0 ? 'opacity-60' : ''}
        columns={[
          { key: 'name', header: t('inventory.col.product'), cell: p => (
            <span className="font-semibold text-gray-900 dark:text-gray-100">
              {p.name}
              {p.totalQty === 0 && <span className="ml-2 text-[10px] font-bold text-gray-600">{t('history.notSold')}</span>}
            </span>
          ) },
          { key: 'sku', header: t('inventory.col.sku'), cell: p => p.sku || '—', className: 'font-mono text-xs text-gray-600' },
          { key: 'sold', header: t('history.col.sold'), align: 'right', cell: p => <Pill className={p.totalQty ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'}>{p.totalQty.toLocaleString('id-ID')} unit</Pill> },
          { key: 'revenue', header: t('history.col.revenue'), align: 'right', cell: p => formatCurrency(p.totalRevenue), className: 'whitespace-nowrap font-bold tabular-nums text-green-700' },
          { key: 'stock', header: t('history.col.stockNow'), align: 'right', cell: p => p.currentStock === null ? <span className="text-gray-600">—</span> : <Pill className={stockTone(p.currentStock)}>{p.currentStock.toLocaleString('id-ID')} unit</Pill> },
        ]}
        totals={{
          name: t('export.total'),
          sold: `${sum(productSummary, p => p.totalQty).toLocaleString('id-ID')} unit`,
          revenue: formatCurrency(sum(productSummary, p => p.totalRevenue)),
          stock: `${sum(productSummary, p => p.currentStock ?? 0).toLocaleString('id-ID')} unit`,
        }}
        mobile={p => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-gray-900">{p.name}</p>
              <p className="text-xs text-gray-600">
                {p.sku && <span className="font-mono">{p.sku} · </span>}
                {t('history.col.sold')} <span className="font-semibold text-blue-700">{p.totalQty.toLocaleString('id-ID')}</span>{p.currentStock !== null && <> · {t('history.col.stockNow')} {p.currentStock.toLocaleString('id-ID')}</>}
              </p>
            </div>
            <p className="shrink-0 text-sm font-bold tabular-nums text-green-700">{formatCurrency(p.totalRevenue)}</p>
          </div>
        )}
        mobileTotals={
          <div className="flex items-center justify-between gap-3">
            <span>{t('export.total')} · {sum(productSummary, p => p.totalQty).toLocaleString('id-ID')} unit</span>
            <span className="tabular-nums">{formatCurrency(sum(productSummary, p => p.totalRevenue))}</span>
          </div>
        }
      />

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        <StatCard icon={<DollarSign />} label="Total Revenue"   value={formatCurrency(stats?.totalRevenue || 0)}     color="green"  sub={dateRange === 0 ? 'All time' : `${dateRange} hari`} />
        <StatCard icon={<Receipt />} label="Transaksi"       value={stats?.transactionCount || 0}                  color="blue"   sub="Total penjualan" />
        <StatCard icon={<Package />} label="Item Terjual"    value={(stats?.totalItemsSold || 0).toLocaleString()} color="purple" sub="Unit" />
        <StatCard icon={<CreditCard />} label="Avg Transaksi"   value={formatCurrency(avgTx)}                         color="gray"   sub="Per penjualan" />
      </div>

      {/* Daily breakdown */}
      {salesTrend && salesTrend.length > 0 && (
        <DataTable
          rows={salesTrend}
          rowKey={d => d.date}
          title={t('history.daily')}
          columns={[
            { key: 'date', header: t('reports.export.col.date'), cell: d => fmtDate(d.date), className: 'font-semibold text-gray-900 dark:text-gray-100' },
            { key: 'revenue', header: t('history.col.revenue'), align: 'right', cell: d => formatCurrency(d.revenue), className: 'font-semibold tabular-nums text-green-700' },
            { key: 'items', header: t('reports.export.col.itemsSold'), align: 'right', cell: d => `${d.itemsSold.toLocaleString('id-ID')} unit` },
          ]}
          totals={{
            date: t('export.total'),
            revenue: formatCurrency(sum(salesTrend, d => d.revenue)),
            items: `${sum(salesTrend, d => d.itemsSold).toLocaleString('id-ID')} unit`,
          }}
          mobileTotals={
            <div className="flex items-center justify-between gap-3">
              <span>{t('export.total')} · {sum(salesTrend, d => d.itemsSold).toLocaleString('id-ID')} unit</span>
              <span className="tabular-nums">{formatCurrency(sum(salesTrend, d => d.revenue))}</span>
            </div>
          }
        />
      )}

      {/* Sale lines */}
      {recentTransactions && !filteredTransactions?.length ? (
        <EmptyState icon={<History />} title="Tidak ada transaksi"
          description={searchQuery ? 'Coba ubah kata kunci pencarian.' : 'Belum ada penjualan yang dicatat.'}
          action={
            searchQuery
              ? <Button variant="secondary" onClick={() => setSearchQuery('')}>Reset Pencarian</Button>
              : <Button variant="primary" onClick={() => window.location.href = '/pos/sales'}>Buka POS</Button>
          } />
      ) : (
        <DataTable
          rows={filteredTransactions ?? []}
          rowKey={tx => tx.id}
          loading={!recentTransactions}
          title={<>{t('history.lines')} <span className="font-normal text-gray-600">({(filteredTransactions?.length ?? 0).toLocaleString('id-ID')})</span></>}
          footer={t('history.linesNote').replace('{count}', String(SALES_SHOWN))}
          footerActions={<a href="/transactions" className="text-xs font-semibold text-[#0F5F56] hover:underline">{t('history.allSales')}</a>}
          columns={[
            { key: 'id', header: t('transactions.export.col.id'), cell: tx => tx.transactionId || '—', className: 'font-mono text-xs text-gray-600' },
            { key: 'date', header: t('transactions.list.col.time'), cell: tx => fmtDateTime(tx.date), className: 'whitespace-nowrap text-xs text-gray-600' },
            { key: 'product', header: t('inventory.col.product'), cell: tx => (
              <>
                <span className="block font-semibold text-gray-900 dark:text-gray-100">{tx.productName}</span>
                {tx.productSku && <span className="block font-mono text-[11px] text-gray-600">{tx.productSku}</span>}
              </>
            ) },
            { key: 'outlet', header: t('inventory.col.outlet'), from: 'lg', cell: tx => (
              <>
                <span className="block">{tx.outletName}</span>
                {tx.cashierName && <span className="block text-xs text-gray-600">{t('transactions.export.col.cashier')}: {tx.cashierName}</span>}
              </>
            ) },
            { key: 'status', header: t('transactions.export.col.status'), cell: tx => statusPill(tx.status) },
            { key: 'qty', header: t('transactions.export.col.qty'), align: 'right', cell: tx => <Pill className="bg-blue-100 text-blue-700">{tx.quantity} unit</Pill> },
            { key: 'revenue', header: t('history.col.revenue'), align: 'right', cell: tx => formatCurrency(tx.revenue), className: 'whitespace-nowrap font-bold tabular-nums text-green-700' },
          ]}
          mobile={tx => (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-gray-900">{tx.productName}</p>
                  <p className="truncate font-mono text-[11px] text-gray-600">{tx.transactionId || '—'}</p>
                </div>
                <p className="shrink-0 text-sm font-bold tabular-nums text-green-700">{formatCurrency(tx.revenue)}</p>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-600">
                {statusPill(tx.status)}
                <span className="font-semibold text-blue-700">{tx.quantity} unit</span>
                <span className="tabular-nums">{fmtDateTime(tx.date)}</span>
              </div>
              <p className="mt-0.5 truncate text-xs text-gray-600">{tx.outletName}{tx.cashierName && ` · ${t('transactions.export.col.cashier')}: ${tx.cashierName}`}</p>
            </>
          )}
        />
      )}

      {/* Export */}
      <SectionCard title={t('history.export.section')}>
        {canExport ? (
          <div className="space-y-3">
            <p className="text-sm text-gray-700">{t('history.export.contents')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" onClick={() => handleExport('xlsx')} disabled={exporting !== null || !productTotals}>
                <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                {exporting === 'xlsx' ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
              </Button>
              <Button variant="outline" onClick={() => handleExport('pdf')} disabled={exporting !== null || !productTotals}>
                <FileText className="mr-1.5 h-4 w-4" />
                {exporting === 'pdf' ? t('transactions.export.exporting') : t('transactions.export.pdf')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
            <p className="text-sm font-medium text-amber-800">
              <Lock className="mr-1 inline h-4 w-4" /> {t('transactions.export.locked')}
            </p>
            <a href="/settings/subscriptions" className="mt-1 inline-block text-sm text-amber-800 underline">{t('reports.export.upgrade')}</a>
          </div>
        )}
      </SectionCard>
    </div>
  )
}
