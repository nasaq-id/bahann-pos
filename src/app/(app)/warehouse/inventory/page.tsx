'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { FilterRow, FilterSearch, FilterSelect } from '@/components/ui/FilterBar'
import { PageHeader } from '@/components/ui/PageHeader'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { trpc } from '@/lib/trpc/client'
import { formatCurrency } from '@/lib/utils'
import { Package, AlertTriangle, FileSpreadsheet } from 'lucide-react'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { businessDate } from '@/lib/business/timezone'

const SEVERITY_BADGE: Record<string, string> = {
  critical: 'bg-danger-bg text-danger',
  warning: 'bg-warning-bg text-warning',
  low: 'bg-surface-muted text-fg',
}
const severity = (stock: number) => (stock <= 5 ? 'critical' : stock <= 10 ? 'warning' : 'low')

function StockFigure({ stock }: { stock: number }) {
  const { t } = useLanguage()
  const status = stock <= 0 ? 'out' : stock <= 10 ? 'low' : 'ok'
  const color = status === 'out' ? 'text-danger' : status === 'low' ? 'text-warning' : 'text-success'
  return (
    <>
      <span className={`block text-base font-bold tabular-nums ${color}`}>{stock.toLocaleString('id-ID')}</span>
      <span className="block text-xs text-muted">{t(`inventory.stock.${status}`)}</span>
    </>
  )
}

export default function InventoryMonitorPage() {
  const [selectedOutletId, setSelectedOutletId] = useState('')
  const [stockThreshold, setStockThreshold] = useState<10 | 20 | 50>(10)
  const [searchQuery, setSearchQuery] = useState('')
  const [exporting, setExporting] = useState(false)
  const { t } = useLanguage()
  const router = useRouter()
  const { showToast } = useToast()
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })

  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const outlets = outletsResponse?.outlets || []
  const {
    data: inventoryList,
    isLoading: inventoryLoading,
    error: inventoryError,
    refetch: refetchInventory,
  } = trpc.stock.getInventoryList.useQuery({ outletId: selectedOutletId || undefined })
  const { data: lowStock } = trpc.dashboard.getLowStock.useQuery({
    outletId: selectedOutletId || undefined,
    threshold: stockThreshold,
  })

  const products = inventoryList || []
  const searchLower = searchQuery.toLowerCase()
  const filteredProducts = searchQuery.trim()
    ? products.filter(
        (p) => p.name.toLowerCase().includes(searchLower) || (p.sku && p.sku.toLowerCase().includes(searchLower)),
      )
    : products
  const filteredLowStock = searchQuery.trim()
    ? (lowStock || []).filter(
        (item) =>
          item.productName.toLowerCase().includes(searchLower) ||
          (item.productSku && item.productSku.toLowerCase().includes(searchLower)),
      )
    : lowStock
  const selectedOutlet = outlets.find((o) => o.id === selectedOutletId)

  // Stock list for a count (stock opname): one row per product, the stock per outlet when all outlets are shown.
  const handleExport = async () => {
    setExporting(true)
    try {
      const { downloadXlsx } = await import('@/lib/exporters/sheet')
      const { exportWords } = await import('@/lib/exporters/transactions-exporter')
      type Item = (typeof filteredProducts)[number]
      const perOutlet = selectedOutletId
        ? []
        : outlets.map((o) => ({
            header: `${t('inventory.col.stock')} ${o.name}`,
            kind: 'number' as const,
            value: (p: Item) => p.stockByOutlet.find((s) => s.outletId === o.id)?.stock ?? null,
          }))
      await downloadXlsx(
        `stok-${businessDate()}.xlsx`,
        {
          title: t('inventory.export.title'),
          store: branding?.storeName || undefined,
          logoUrl: branding?.logoUrl,
          lines: [
            `${t('transactions.export.filter.outlet')}: ${selectedOutlet?.name ?? t('transactions.export.allOutlets')}`,
            ...(searchQuery.trim() ? [`${t('movements.export.search')}: ${searchQuery.trim()}`] : []),
          ],
        },
        [
          {
            name: t('inventory.export.sheet'),
            rows: filteredProducts,
            columns: [
              { header: t('inventory.col.product'), value: (p: Item) => p.name },
              { header: t('inventory.col.sku'), value: (p: Item) => p.sku },
              { header: t('inventory.col.category'), value: (p: Item) => p.category || t('inventory.general') },
              {
                header: selectedOutletId ? t('inventory.col.stock') : t('inventory.col.stockTotal'),
                kind: 'number',
                value: (p: Item) => p.currentStock,
                total: true,
              },
              ...perOutlet,
              { header: t('inventory.col.price'), kind: 'money', value: (p: Item) => p.price },
              {
                header: t('inventory.col.value'),
                kind: 'money',
                value: (p: Item) => Math.max(p.currentStock, 0) * (p.price || 0),
                total: true,
              },
              {
                header: t('inventory.col.status'),
                value: (p: Item) =>
                  t(`inventory.stock.${p.currentStock <= 0 ? 'out' : p.currentStock <= 10 ? 'low' : 'ok'}`),
              },
              { header: t('inventory.col.counted'), value: () => null },
            ],
          },
        ],
        exportWords(t),
      )
      showToast(t('inventory.export.done').replace('{count}', String(filteredProducts.length)), 'success')
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('stock.tabs.levels')}
        action={
          <Button
            variant="outline"
            onClick={handleExport}
            disabled={filteredProducts.length === 0}
            loading={exporting}
            iconLeft={<FileSpreadsheet className="h-4 w-4" aria-hidden />}
          >
            {exporting ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
          </Button>
        }
      />

      {/* Filters: search, outlet and the low-stock line in one row, as on every page's top. */}
      <FilterRow>
        <FilterSearch
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder={t('inventory.searchPlaceholder')}
          className="md:flex-1"
        />
        <FilterSelect
          value={selectedOutletId}
          onChange={setSelectedOutletId}
          placeholder={t('transactions.export.allOutlets')}
          ariaLabel={t('inventory.col.outlet')}
          options={outlets.map((o) => ({ value: o.id, label: o.name }))}
          className="md:w-52"
        />
        <FilterSelect
          value={stockThreshold.toString()}
          onChange={(v) => setStockThreshold((Number(v) || 10) as 10 | 20 | 50)}
          placeholder={t('inventory.threshold').replace('{n}', '10')}
          ariaLabel={t('inventory.thresholdLabel')}
          className="md:w-56"
          options={[
            { value: '20', label: t('inventory.threshold').replace('{n}', '20') },
            { value: '50', label: t('inventory.threshold').replace('{n}', '50') },
          ]}
        />
      </FilterRow>

      {/* Low Stock Alert */}
      {filteredLowStock && filteredLowStock.length > 0 && (
        <DataTable
          rows={filteredLowStock}
          pageSize={25}
          rowKey={(item) => `${item.productId}-${item.outletId}`}
          title={
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-warning" aria-hidden /> {t('inventory.lowTitle')}{' '}
              <span className="font-normal text-muted">({filteredLowStock.length.toLocaleString('id-ID')})</span>
            </span>
          }
          columns={[
            {
              key: 'name',
              header: t('inventory.col.product'),
              cell: (item) => <span className="font-semibold text-fg">{item.productName}</span>,
            },
            {
              key: 'sku',
              header: t('inventory.col.sku'),
              cell: (item) => item.productSku,
              className: 'font-mono text-xs text-muted',
              from: 'lg',
            },
            {
              key: 'category',
              header: t('inventory.col.category'),
              cell: (item) => item.productCategory || '—',
              className: 'text-xs text-muted',
              from: 'lg',
            },
            {
              key: 'outlet',
              header: t('inventory.col.outlet'),
              cell: (item) => item.outletName,
              className: 'text-xs text-muted',
            },
            {
              key: 'stock',
              header: t('inventory.col.stock'),
              align: 'right',
              cell: (item) => <span className="text-base font-bold text-fg">{item.currentStock}</span>,
            },
            {
              key: 'status',
              header: t('inventory.col.status'),
              align: 'center',
              cell: (item) => {
                const sev = severity(item.currentStock)
                return <Pill className={SEVERITY_BADGE[sev]}>{t(`inventory.severity.${sev}`)}</Pill>
              },
            },
          ]}
          mobile={(item) => {
            const sev = severity(item.currentStock)
            return (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-fg">{item.productName}</p>
                  <p className="text-xs text-muted">{item.outletName}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-base font-bold tabular-nums text-fg">{item.currentStock}</span>
                  <Pill className={SEVERITY_BADGE[sev]}>{t(`inventory.severity.${sev}`)}</Pill>
                </div>
              </div>
            )
          }}
        />
      )}

      {/* All Products */}
      {inventoryError ? (
        <div className="rounded-xl border border-border bg-white">
          <ErrorState onRetry={() => refetchInventory()} />
        </div>
      ) : !inventoryLoading && products.length === 0 ? (
        <div className="rounded-xl border border-border bg-white">
          <EmptyState
            icon={<Package />}
            title={t('inventory.emptyTitle')}
            description={t('inventory.emptyBody')}
            action={
              <Button size="sm" onClick={() => router.push('/products')}>
                {t('inventory.emptyAction')}
              </Button>
            }
          />
        </div>
      ) : (
        <DataTable
          rows={filteredProducts}
          pageSize={25}
          rowKey={(product) => product.id}
          loading={inventoryLoading}
          empty={t('table.noMatch').replace('{query}', searchQuery)}
          title={
            <>
              {t('inventory.all')}{' '}
              <span className="font-normal text-muted">({filteredProducts.length.toLocaleString('id-ID')})</span>
            </>
          }
          footer={t('inventory.footer')
            .replace('{count}', filteredProducts.length.toLocaleString('id-ID'))
            .replace(
              '{value}',
              formatCurrency(
                filteredProducts.reduce((sum, p) => sum + Math.max(p.currentStock, 0) * (p.price || 0), 0),
              ),
            )}
          columns={[
            {
              key: 'name',
              header: t('inventory.col.product'),
              cell: (product) => <span className="font-semibold text-fg">{product.name}</span>,
            },
            {
              key: 'sku',
              header: t('inventory.col.sku'),
              cell: (product) => product.sku,
              className: 'font-mono text-xs text-muted',
            },
            {
              key: 'category',
              header: t('inventory.col.category'),
              cell: (product) => (
                <Pill className="bg-surface-muted text-fg">{product.category || t('inventory.general')}</Pill>
              ),
            },
            {
              key: 'stock',
              header: t('inventory.col.stock'),
              align: 'right',
              cell: (product) => <StockFigure stock={product.currentStock} />,
            },
            {
              key: 'price',
              header: t('inventory.col.price'),
              align: 'right',
              cell: (product) => formatCurrency(product.price || 0),
              className: 'whitespace-nowrap font-semibold tabular-nums text-fg',
            },
          ]}
          mobile={(product) => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-fg">{product.name}</p>
                <p className="text-xs text-muted">
                  {product.category || t('inventory.general')} · {formatCurrency(product.price || 0)}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <StockFigure stock={product.currentStock} />
              </div>
            </div>
          )}
        />
      )}
    </div>
  )
}
