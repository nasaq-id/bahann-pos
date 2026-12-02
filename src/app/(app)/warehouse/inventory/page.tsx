'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { StatCard } from '@/components/ui/StatCard'
import { EmptyState } from '@/components/ui/EmptyState'
import { trpc } from '@/lib/trpc/client'
import { formatCurrency } from '@/lib/utils'
import { Package, Store, AlertTriangle, CheckCircle, Search, FileSpreadsheet } from 'lucide-react'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { businessDate } from '@/lib/business/timezone'

function StyledSelect({ label, value, onChange, options }: {
  label: string; value: string; onChange: (v: string) => void
  options: { value: string; label: string }[]
}) {
  return (
    <div>
      <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">{label}</label>
      <div className="relative">
        <select value={value} onChange={e => onChange(e.target.value)}
          className="w-full appearance-none px-3 py-2.5 pr-9 text-sm border-2 border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white font-medium focus:outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors"
        >
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-xs">▾</span>
      </div>
    </div>
  )
}

const SEVERITY_BADGE: Record<string, string> = {
  critical: 'bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300',
  warning:  'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300',
  low:      'bg-orange-100 text-orange-800 dark:bg-orange-900/50 dark:text-orange-300',
}
const severity = (stock: number) => (stock <= 5 ? 'critical' : stock <= 10 ? 'warning' : 'low')

function StockFigure({ stock }: { stock: number }) {
  const { t } = useLanguage()
  const status = stock <= 0 ? 'out' : stock <= 10 ? 'low' : 'ok'
  const color = status === 'out' ? 'text-red-700' : status === 'low' ? 'text-amber-800' : 'text-green-700'
  return (
    <>
      <span className={`block text-base font-bold tabular-nums ${color}`}>{stock.toLocaleString('id-ID')}</span>
      <span className="block text-[10px] text-gray-600">{t(`inventory.stock.${status}`)}</span>
    </>
  )
}

export default function InventoryMonitorPage() {
  const [selectedOutletId, setSelectedOutletId] = useState('')
  const [stockThreshold,   setStockThreshold]   = useState<10 | 20 | 50>(10)
  const [searchQuery, setSearchQuery] = useState('')
  const [exporting, setExporting] = useState(false)
  const { t } = useLanguage()
  const { showToast } = useToast()
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, { retry: false, staleTime: 5 * 60 * 1000 })

  const { data: outletsResponse }   = trpc.outlets.getAll.useQuery()
  const outlets                     = outletsResponse?.outlets || []
  const { data: inventoryList, isLoading: inventoryLoading } = trpc.stock.getInventoryList.useQuery({ outletId: selectedOutletId || undefined })
  const { data: stats }             = trpc.dashboard.getStats.useQuery({ outletId: selectedOutletId || undefined })
  const { data: lowStock }          = trpc.dashboard.getLowStock.useQuery({ outletId: selectedOutletId || undefined, threshold: stockThreshold })

  const products         = inventoryList || []
  const searchLower = searchQuery.toLowerCase()
  const filteredProducts = searchQuery.trim()
    ? products.filter(p =>
        p.name.toLowerCase().includes(searchLower) ||
        (p.sku && p.sku.toLowerCase().includes(searchLower))
      )
    : products
  const filteredLowStock = searchQuery.trim()
    ? (lowStock || []).filter(item =>
        item.productName.toLowerCase().includes(searchLower) ||
        (item.productSku && item.productSku.toLowerCase().includes(searchLower))
      )
    : lowStock
  const selectedOutlet   = outlets.find(o => o.id === selectedOutletId)
  const healthyCount     = (products?.length || 0) - (filteredLowStock?.length || 0)

  // Stock list for a count (stock opname): one row per product, the stock per outlet when all outlets are shown.
  const handleExport = async () => {
    setExporting(true)
    try {
      const { downloadXlsx } = await import('@/lib/exporters/sheet')
      const { exportWords } = await import('@/lib/exporters/transactions-exporter')
      type Item = (typeof filteredProducts)[number]
      const perOutlet = selectedOutletId ? [] : outlets.map(o => ({
        header: `${t('inventory.col.stock')} ${o.name}`, kind: 'number' as const,
        value: (p: Item) => p.stockByOutlet.find(s => s.outletId === o.id)?.stock ?? null,
      }))
      await downloadXlsx(`stok-${businessDate()}.xlsx`, {
        title: t('inventory.export.title'),
        store: branding?.displayName || undefined,
        lines: [
          `${t('transactions.export.filter.outlet')}: ${selectedOutlet?.name ?? t('transactions.export.allOutlets')}`,
          ...(searchQuery.trim() ? [`${t('movements.export.search')}: ${searchQuery.trim()}`] : []),
        ],
      }, [{
        name: t('inventory.export.sheet'),
        rows: filteredProducts,
        columns: [
          { header: t('inventory.col.product'), value: (p: Item) => p.name },
          { header: t('inventory.col.sku'), value: (p: Item) => p.sku },
          { header: t('inventory.col.category'), value: (p: Item) => p.category || t('inventory.general') },
          { header: selectedOutletId ? t('inventory.col.stock') : t('inventory.col.stockTotal'), kind: 'number', value: (p: Item) => p.currentStock, total: true },
          ...perOutlet,
          { header: t('inventory.col.price'), kind: 'money', value: (p: Item) => p.price },
          { header: t('inventory.col.value'), kind: 'money', value: (p: Item) => Math.max(p.currentStock, 0) * (p.price || 0), total: true },
          { header: t('inventory.col.status'), value: (p: Item) => t(`inventory.stock.${p.currentStock <= 0 ? 'out' : p.currentStock <= 10 ? 'low' : 'ok'}`) },
          { header: t('inventory.col.counted'), value: () => null },
        ],
      }], exportWords(t))
      showToast(t('inventory.export.done').replace('{count}', String(filteredProducts.length)), 'success')
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title="Monitor Inventori" subtitle="Level stok real-time di semua lokasi" action={
        <Button variant="primary" size="sm" onClick={handleExport} disabled={exporting || filteredProducts.length === 0}>
          <FileSpreadsheet className="mr-1.5 h-4 w-4" />
          {exporting ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
        </Button>
      } />

      {/* Filters */}
      <SectionCard title="Filter">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <StyledSelect
            label="Outlet"
            value={selectedOutletId}
            onChange={setSelectedOutletId}
            options={[{ value: '', label: 'Semua Outlet' }, ...outlets.map(o => ({ value: o.id, label: o.name }))]}
          />
          <StyledSelect
            label="Threshold Stok Rendah"
            value={stockThreshold.toString()}
            onChange={v => setStockThreshold(Number(v) as 10 | 20 | 50)}
            options={[
              { value: '10', label: '10 unit atau kurang' },
              { value: '20', label: '20 unit atau kurang' },
              { value: '50', label: '50 unit atau kurang' },
            ]}
          />
        </div>
        {selectedOutlet && (
          <div className="mt-3 flex items-center gap-2 p-3 bg-purple-50 dark:bg-purple-900/30 border border-purple-200 dark:border-purple-800 rounded-xl">
            <Store className="w-4 h-4 text-purple-500" />
            <div>
              <p className="text-xs font-semibold text-purple-900 dark:text-purple-200">{selectedOutlet.name}</p>
              {selectedOutlet.address && <p className="text-xs text-purple-600 dark:text-purple-400">{selectedOutlet.address}</p>}
            </div>
          </div>
        )}
      </SectionCard>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
        <StatCard icon={<Package />} label="Total Produk"     value={stats?.totalProducts || products.length || 0} color="blue"   sub="Di sistem" />
        <StatCard icon={<Store />} label="Total Outlet"     value={selectedOutletId ? 1 : stats?.totalOutlets || outlets.length || 0} color="gray"   sub="Lokasi" />
        <StatCard icon={<AlertTriangle />} label="Stok Rendah"      value={lowStock?.length || 0}  color="red"    sub={`Di bawah ${stockThreshold} unit`} />
        <StatCard icon={<CheckCircle />} label="Stok Normal"       value={healthyCount}           color="green"  sub="Produk cukup" />
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
        <Input
          placeholder="Cari produk berdasarkan nama atau SKU..."
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          className="pl-10"
          fullWidth
        />
      </div>

      {/* Low Stock Alert */}
      {filteredLowStock && filteredLowStock.length > 0 && (
        <DataTable
          rows={filteredLowStock}
          pageSize={25}
          rowKey={item => `${item.productId}-${item.outletId}`}
          title={<span className="flex items-center gap-1.5"><AlertTriangle className="h-4 w-4 text-amber-700" /> {t('inventory.urgent')}</span>}
          actions={<Pill className="bg-red-100 text-red-700">{t('inventory.itemCount').replace('{count}', String(filteredLowStock.length))}</Pill>}
          columns={[
            { key: 'name', header: t('inventory.col.product'), cell: item => <span className="font-semibold text-gray-900 dark:text-gray-100">{item.productName}</span> },
            { key: 'sku', header: t('inventory.col.sku'), cell: item => item.productSku, className: 'font-mono text-xs text-gray-600', from: 'lg' },
            { key: 'category', header: t('inventory.col.category'), cell: item => item.productCategory || '—', className: 'text-xs text-gray-600', from: 'lg' },
            { key: 'outlet', header: t('inventory.col.outlet'), cell: item => item.outletName, className: 'text-xs text-gray-600' },
            { key: 'stock', header: t('inventory.col.stock'), align: 'right', cell: item => <span className="text-base font-bold text-gray-900 dark:text-gray-100">{item.currentStock}</span> },
            { key: 'status', header: t('inventory.col.status'), align: 'center', cell: item => { const sev = severity(item.currentStock); return <Pill className={SEVERITY_BADGE[sev]}>{t(`inventory.severity.${sev}`)}</Pill> } },
          ]}
          mobile={item => {
            const sev = severity(item.currentStock)
            return (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-gray-900">{item.productName}</p>
                  <p className="text-xs text-gray-600">{item.outletName}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-base font-bold text-gray-900">{item.currentStock}</span>
                  <Pill className={SEVERITY_BADGE[sev]}>{t(`inventory.severity.${sev}`)}</Pill>
                </div>
              </div>
            )
          }}
        />
      )}

      {/* All Products */}
      {!inventoryLoading && products.length === 0 ? (
        <EmptyState icon={<Package />} title="Tidak ada produk" description="Tambahkan produk untuk mulai memantau inventori."
          action={<Button variant="primary" onClick={() => window.location.href = '/products'}>Tambah Produk</Button>} />
      ) : (
        <DataTable
          rows={filteredProducts}
          pageSize={25}
          rowKey={product => product.id}
          loading={inventoryLoading}
          empty={t('table.noMatch').replace('{query}', searchQuery)}
          title={<>{t('inventory.all')} <span className="font-normal text-gray-600">({filteredProducts.length.toLocaleString('id-ID')})</span></>}
          footer={t('inventory.footer')
            .replace('{count}', filteredProducts.length.toLocaleString('id-ID'))
            .replace('{value}', formatCurrency(filteredProducts.reduce((sum, p) => sum + Math.max(p.currentStock, 0) * (p.price || 0), 0)))}
          columns={[
            { key: 'name', header: t('inventory.col.product'), cell: product => <span className="font-semibold text-gray-900 dark:text-gray-100">{product.name}</span> },
            { key: 'sku', header: t('inventory.col.sku'), cell: product => product.sku, className: 'font-mono text-xs text-gray-600' },
            { key: 'category', header: t('inventory.col.category'), cell: product => <Pill className="bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300">{product.category || t('inventory.general')}</Pill> },
            { key: 'stock', header: t('inventory.col.stock'), align: 'right', cell: product => <StockFigure stock={product.currentStock} /> },
            { key: 'price', header: t('inventory.col.price'), align: 'right', cell: product => formatCurrency(product.price || 0), className: 'whitespace-nowrap font-semibold tabular-nums text-gray-900 dark:text-gray-100' },
          ]}
          mobile={product => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-gray-900">{product.name}</p>
                <p className="text-xs text-gray-600">{product.category || t('inventory.general')} · {formatCurrency(product.price || 0)}</p>
              </div>
              <div className="shrink-0 text-right"><StockFigure stock={product.currentStock} /></div>
            </div>
          )}
        />
      )}
    </div>
  )
}
