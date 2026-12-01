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
import { DollarSign, Receipt, Package, CreditCard, History, BarChart3, FileText, Lock, Check, X, Undo2 } from 'lucide-react'

function fmtDateTime(d: string) {
  return new Date(d).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' })
}

const STATUS_BADGE: Record<string, string> = {
  completed: 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-300',
  voided:    'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-300',
  refunded:  'bg-yellow-100 dark:bg-yellow-900/50 text-yellow-800 dark:text-yellow-300',
}
const STATUS_LABEL: Record<string, string> = {
  completed: 'Completed',
  voided:    'Voided',
  refunded:  'Refunded',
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
  const { data: recentTransactions } = trpc.dashboard.getRecentTransactions.useQuery({ outletId: selectedOutletId || undefined, limit: 50, days: dateRange || undefined })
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

  // Per-product summary — includes ALL products (even zero sales)
  const productSummary = (() => {
    const soldMap = new Map<string, { totalQty: number; totalRevenue: number; transactionCount: number }>()
    if (filteredTransactions?.length) {
      for (const tx of filteredTransactions) {
        const existing = soldMap.get(tx.productName)
        if (existing) {
          existing.totalQty += tx.quantity
          existing.totalRevenue += tx.revenue
          existing.transactionCount += 1
        } else {
          soldMap.set(tx.productName, { totalQty: tx.quantity, totalRevenue: tx.revenue, transactionCount: 1 })
        }
      }
    }

    // Merge with all products list + stock
    const result = products.map(p => {
      const sold = soldMap.get(p.name)
      const inv = inventoryList?.find(i => i.id === p.id)
      return {
        name: p.name,
        sku: p.sku || 'N/A',
        totalQty: sold?.totalQty ?? 0,
        totalRevenue: sold?.totalRevenue ?? 0,
        transactionCount: sold?.transactionCount ?? 0,
        currentStock: inv?.currentStock ?? 0,
      }
    })

    // Include any sold products not in the products list (edge case)
    for (const [name, data] of soldMap) {
      if (!result.find(r => r.name === name)) {
        result.push({ name, sku: 'N/A', ...data, currentStock: 0 })
      }
    }

    return result.sort((a, b) => b.totalRevenue - a.totalRevenue)
  })()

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

      {/* Per-Product Summary — top report */}
      {productSummary.length > 0 && (
        <SectionCard title="Laporan Per Produk">
          {/* Phones: one block per product instead of a seven-column table */}
          <ul className="-mx-4 -my-4 divide-y divide-gray-100 md:hidden">
            {productSummary.map(p => (
              <li key={p.name} className={`px-4 py-3 ${p.totalQty === 0 ? 'opacity-60' : ''}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900">{p.name}</p>
                    <p className="font-mono text-[11px] text-gray-400">{p.sku}{p.totalQty === 0 && ' · Tidak Terjual'}</p>
                  </div>
                  <p className="shrink-0 text-sm font-bold text-green-600 tabular-nums">{formatCurrency(p.totalRevenue)}</p>
                </div>
                <p className="mt-1 text-xs text-gray-500 tabular-nums">
                  Awal {(p.currentStock + p.totalQty).toLocaleString()} · Terjual <span className="font-semibold text-blue-700">{p.totalQty.toLocaleString()}</span> ·{' '}
                  Sisa <span className={`font-semibold ${p.currentStock <= 0 ? 'text-red-600' : p.currentStock <= 5 ? 'text-yellow-700' : 'text-green-700'}`}>{p.currentStock.toLocaleString()}</span> · {p.transactionCount}x
                </p>
              </li>
            ))}
            <li className="flex items-center justify-between gap-3 bg-gray-900 px-4 py-3 text-sm font-bold text-white">
              <span>Total · {productSummary.reduce((s, p) => s + p.totalQty, 0).toLocaleString()} unit</span>
              <span className="tabular-nums">{formatCurrency(productSummary.reduce((s, p) => s + p.totalRevenue, 0))}</span>
            </li>
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-gray-800/60 border-b border-gray-100 dark:border-gray-700">
                  {['Produk', 'SKU', 'Stok Awal', 'Total Qty', 'Total Revenue', 'Jml Transaksi', 'Sisa Stok'].map(h => (
                    <th key={h} className="px-3 md:px-4 py-2.5 text-left text-[11px] font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {productSummary.map(p => (
                  <tr key={p.name} className={`hover:bg-gray-50 dark:hover:bg-gray-700/30 ${p.totalQty === 0 ? 'opacity-60' : ''}`}>
                    <td className="px-3 md:px-4 py-3 text-sm font-semibold text-gray-900 dark:text-gray-100">
                      {p.name}
                      {p.totalQty === 0 && <span className="ml-2 text-[10px] font-bold text-gray-400 dark:text-gray-500">Tidak Terjual</span>}
                    </td>
                    <td className="px-3 md:px-4 py-3 font-mono text-xs text-gray-500 dark:text-gray-400">{p.sku}</td>
                    <td className="px-3 md:px-4 py-3">
                      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300">
                        {(p.currentStock + p.totalQty).toLocaleString()} unit
                      </span>
                    </td>
                    <td className="px-3 md:px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${p.totalQty === 0 ? 'bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500' : 'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300'}`}>
                        {p.totalQty.toLocaleString()} unit
                      </span>
                    </td>
                    <td className="px-3 md:px-4 py-3 text-sm font-bold text-green-600 dark:text-green-400">{formatCurrency(p.totalRevenue)}</td>
                    <td className="px-3 md:px-4 py-3 text-xs text-gray-600 dark:text-gray-400">{p.transactionCount}x</td>
                    <td className="px-3 md:px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${p.currentStock <= 0 ? 'bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300' : p.currentStock <= 5 ? 'bg-yellow-100 dark:bg-yellow-900/50 text-yellow-700 dark:text-yellow-300' : 'bg-green-100 dark:bg-green-900/50 text-green-700 dark:text-green-300'}`}>
                        {p.currentStock.toLocaleString()} unit
                      </span>
                    </td>
                  </tr>
                ))}
                <tr className="bg-gray-900 dark:bg-gray-700 text-white font-bold">
                  <td className="px-3 md:px-4 py-3 text-sm" colSpan={2}>Total</td>
                  <td className="px-3 md:px-4 py-3 text-sm">{productSummary.reduce((s, p) => s + p.currentStock + p.totalQty, 0).toLocaleString()} unit</td>
                  <td className="px-3 md:px-4 py-3 text-sm">{productSummary.reduce((s, p) => s + p.totalQty, 0).toLocaleString()} unit</td>
                  <td className="px-3 md:px-4 py-3 text-sm">{formatCurrency(productSummary.reduce((s, p) => s + p.totalRevenue, 0))}</td>
                  <td className="px-3 md:px-4 py-3 text-sm">{productSummary.reduce((s, p) => s + p.transactionCount, 0)}x</td>
                  <td className="px-3 md:px-4 py-3 text-sm">{productSummary.reduce((s, p) => s + p.currentStock, 0).toLocaleString()} unit</td>
                </tr>
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        <StatCard icon={<DollarSign />} label="Total Revenue"   value={formatCurrency(stats?.totalRevenue || 0)}     color="green"  sub={dateRange === 0 ? 'All time' : `${dateRange} hari`} />
        <StatCard icon={<Receipt />} label="Transaksi"       value={stats?.transactionCount || 0}                  color="blue"   sub="Total penjualan" />
        <StatCard icon={<Package />} label="Item Terjual"    value={(stats?.totalItemsSold || 0).toLocaleString()} color="purple" sub="Unit" />
        <StatCard icon={<CreditCard />} label="Avg Transaksi"   value={formatCurrency(avgTx)}                         color="gray"   sub="Per penjualan" />
      </div>

      {/* Daily breakdown */}
      {salesTrend && salesTrend.length > 0 && (
        <SectionCard title="Rincian Revenue Harian">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-gray-800/60 border-b border-gray-100 dark:border-gray-700">
                  {['Tanggal', 'Revenue', 'Item Terjual'].map(h => (
                    <th key={h} className="px-3 md:px-4 py-2.5 text-left text-[11px] font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {salesTrend.map(day => (
                  <tr key={day.date} className="hover:bg-gray-50 dark:hover:bg-gray-700/30">
                    <td className="px-3 md:px-4 py-3 text-sm font-semibold text-gray-900 dark:text-gray-100">{fmtDate(day.date)}</td>
                    <td className="px-3 md:px-4 py-3 text-sm font-semibold text-green-600 dark:text-green-400">{formatCurrency(day.revenue)}</td>
                    <td className="px-3 md:px-4 py-3 text-sm text-gray-700 dark:text-gray-300">{day.itemsSold.toLocaleString()} unit</td>
                  </tr>
                ))}
                <tr className="bg-gray-900 dark:bg-gray-700 text-white font-bold">
                  <td className="px-3 md:px-4 py-3 text-sm">Total</td>
                  <td className="px-3 md:px-4 py-3 text-sm">{formatCurrency(salesTrend.reduce((s, d) => s + d.revenue, 0))}</td>
                  <td className="px-3 md:px-4 py-3 text-sm">{salesTrend.reduce((s, d) => s + d.itemsSold, 0).toLocaleString()} unit</td>
                </tr>
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* Transaction List */}
      <div className="glass-surface bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-sm overflow-hidden">
        <div className="flex items-center justify-between px-4 md:px-6 py-4 border-b border-gray-100 dark:border-gray-700">
          <p className="text-sm font-semibold text-gray-900 dark:text-white">Semua Transaksi</p>
          <span className="px-2.5 py-0.5 bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 text-[11px] font-bold rounded-full">
            {filteredTransactions?.length || 0}
          </span>
        </div>

        {!filteredTransactions || filteredTransactions.length === 0 ? (
          <EmptyState icon={<History />} title="Tidak ada transaksi"
            description={searchQuery ? 'Coba ubah kata kunci pencarian.' : 'Belum ada penjualan yang dicatat.'}
            action={
              searchQuery
                ? <Button variant="secondary" onClick={() => setSearchQuery('')}>Reset Pencarian</Button>
                : <Button variant="primary" onClick={() => window.location.href = '/pos/sales'}>Buka POS</Button>
            } />
        ) : (
          <>
          {/* Phones: one block per line instead of a seven-column table */}
          <ul className="divide-y divide-gray-100 md:hidden">
            {filteredTransactions.map(tx => (
              <li key={tx.id} className="px-4 py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900">{tx.productName}</p>
                    <p className="truncate font-mono text-[11px] text-gray-400">{tx.transactionId || 'N/A'}</p>
                  </div>
                  <p className="shrink-0 text-sm font-bold text-green-600 tabular-nums">{formatCurrency(tx.revenue)}</p>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${STATUS_BADGE[tx.status] || 'bg-gray-100 text-gray-600'}`}>
                    {STATUS_ICON[tx.status]}
                    {STATUS_LABEL[tx.status] || tx.status}
                  </span>
                  <span className="font-semibold text-blue-700">{tx.quantity} unit</span>
                  <span className="tabular-nums">{fmtDateTime(tx.date)}</span>
                </div>
                <p className="mt-0.5 truncate text-xs text-gray-400">{tx.outletName}{tx.cashierName && ` · Kasir: ${tx.cashierName}`}</p>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-gray-800/60 border-b border-gray-100 dark:border-gray-700">
                  {['ID Transaksi', 'Tanggal & Waktu', 'Produk', 'Outlet', 'Status', 'Qty', 'Revenue'].map(h => (
                    <th key={h} className="px-3 md:px-4 py-2.5 text-left text-[11px] font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {filteredTransactions.map(tx => (
                  <tr key={tx.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/30 transition-colors">
                    <td className="px-3 md:px-4 py-3 font-mono text-xs text-gray-600 dark:text-gray-400">{tx.transactionId || 'N/A'}</td>
                    <td className="px-3 md:px-4 py-3 text-xs text-gray-600 dark:text-gray-400">{fmtDateTime(tx.date)}</td>
                    <td className="px-3 md:px-4 py-3">
                      <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">{tx.productName}</p>
                      {tx.productSku && <p className="text-xs font-mono text-gray-400">SKU: {tx.productSku}</p>}
                    </td>
                    <td className="px-3 md:px-4 py-3">
                      <p className="text-sm text-gray-700 dark:text-gray-300">{tx.outletName}</p>
                      {tx.cashierName && <p className="text-xs text-gray-400">Kasir: {tx.cashierName}</p>}
                    </td>
                    <td className="px-3 md:px-4 py-3">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${STATUS_BADGE[tx.status] || 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400'}`}>
                        {STATUS_ICON[tx.status]}
                        {STATUS_LABEL[tx.status] || tx.status}
                      </span>
                    </td>
                    <td className="px-3 md:px-4 py-3">
                      <span className="px-2 py-0.5 bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300 rounded-full text-[10px] font-bold">
                        {tx.quantity} unit
                      </span>
                    </td>
                    <td className="px-3 md:px-4 py-3 text-sm font-bold text-green-600 dark:text-green-400">
                      {formatCurrency(tx.revenue)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      {/* Export */}
      <SectionCard title="Export Data">
        {canExport ? (
          <div className="flex items-center gap-3 flex-wrap">
            <Button variant="secondary" disabled><BarChart3 className="w-4 h-4 mr-1" /> Export ke CSV</Button>
            <Button variant="secondary" disabled><FileText className="w-4 h-4 mr-1" /> Export ke PDF</Button>
            <p className="text-sm text-gray-500 dark:text-gray-400">Fitur export segera hadir</p>
          </div>
        ) : (
          <div className="p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl">
            <p className="text-sm text-amber-800 dark:text-amber-200 font-medium">
              <Lock className="w-4 h-4 inline mr-1" /> Fitur export tersedia mulai plan <strong>Warung</strong> ke atas.
            </p>
            <a href="/settings/subscriptions" className="text-sm text-amber-700 dark:text-amber-300 underline mt-1 inline-block">
              Upgrade sekarang →
            </a>
          </div>
        )}
      </SectionCard>
    </div>
  )
}
