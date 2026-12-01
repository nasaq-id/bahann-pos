'use client'

import { useState } from 'react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { DataTable, Pill, type DataColumn } from '@/components/ui/DataTable'
import { FilterSearch, FilterSelect } from '@/components/ui/FilterBar'
import { formatDateTime } from '@/lib/utils'
import { ArrowDownToLine, ArrowUpFromLine, Settings, RotateCcw, AlertTriangle, FileSpreadsheet } from 'lucide-react'
import { businessDate } from '@/lib/business/timezone'

const MOVEMENT_TYPE_CONFIG = {
  IN: { color: 'bg-green-100 text-green-700 dark:bg-green-900/50 dark:text-green-300', icon: ArrowDownToLine },
  OUT: { color: 'bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300', icon: ArrowUpFromLine },
  ADJUSTMENT: { color: 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300', icon: Settings },
  RETURN: { color: 'bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-300', icon: RotateCcw },
  DAMAGED: { color: 'bg-orange-100 text-orange-700 dark:bg-orange-900/50 dark:text-orange-300', icon: AlertTriangle },
} as const

type MovementType = keyof typeof MOVEMENT_TYPE_CONFIG

interface Movement {
  id: string
  movement_type: string
  quantity: number
  previous_stock: number
  new_stock: number
  reason: string | null
  reference_type: string | null
  created_at: string
  product?: { name?: string; sku?: string } | null
  outlet?: { name?: string } | null
  user?: { name?: string } | null
}

const PAGE = 100

export default function StockMovementsPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const [search, setSearch] = useState('')
  const [outletFilter, setOutletFilter] = useState('')
  const [source, setSource] = useState<'' | 'sales' | 'warehouse'>('')
  const [shown, setShown] = useState(PAGE)
  const [exporting, setExporting] = useState(false)

  const { data: outletsData } = trpc.outlets.getAll.useQuery()
  const outlets = outletsData?.outlets || []
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, { retry: false, staleTime: 5 * 60 * 1000 })

  const filters = { outletId: outletFilter || undefined, source: source || undefined }
  // One query per page of 100, so "load more" only fetches the new page.
  const pages = Array.from({ length: Math.ceil(shown / PAGE) }, (_, i) => i)
  const queries = trpc.useQueries((q) => pages.map((i) => q.stock.getMovements({ ...filters, limit: PAGE, offset: i * PAGE })))
  const isLoading = queries.some((q) => q.isLoading)
  const total = queries[0]?.data?.total ?? 0
  const movements = queries.flatMap((q) => (q.data?.movements ?? []) as Movement[])

  const matches = (m: Movement) => {
    if (!search) return true
    const q = search.toLowerCase()
    return [m.product?.name, m.product?.sku, m.user?.name, m.reason].some((v) => v?.toLowerCase().includes(q))
  }
  const filteredMovements = movements.filter(matches)

  const typeLabel = (type: string) => t(`movements.type.${type}`)
  const detail = (m: Movement) => (m.reference_type ? `${t(`movements.reference.${m.reference_type}`)} ${m.reason ?? ''}`.trim() : m.reason ?? '')
  const signed = (m: Movement) => (m.new_stock >= m.previous_stock ? '+' : '-') + m.quantity

  const resetPaging = <V,>(set: (v: V) => void) => (v: V) => { set(v); setShown(PAGE) }

  const handleExport = async () => {
    setExporting(true)
    try {
      const { fetchAllPages, downloadXlsx } = await import('@/lib/exporters/sheet')
      const { exportWords } = await import('@/lib/exporters/transactions-exporter')
      const { rows, capped } = await fetchAllPages(
        async (offset, limit) => (await utils.stock.getMovements.fetch({ ...filters, limit, offset })).movements as Movement[],
        (m) => m.id,
        { pageSize: 200 },
      )
      const selected = rows.filter(matches)
      if (!selected.length) { showToast(t('transactions.export.empty'), 'error'); return }
      const outletName = outlets.find((o) => o.id === outletFilter)?.name
      await downloadXlsx(`riwayat-stok-${businessDate()}.xlsx`, {
        title: t('movements.title'),
        store: branding?.displayName || undefined,
        lines: [
          `${t('transactions.export.filter.outlet')}: ${outletName ?? t('transactions.export.allOutlets')}   ·   ${t('movements.source')}: ${t(`movements.source.${source || 'all'}`)}`,
          ...(search ? [`${t('movements.export.search')}: ${search}`] : []),
        ],
      }, [{
        name: t('movements.title'),
        rows: selected,
        columns: [
          { header: t('movements.col.time'), kind: 'datetime', value: (m: Movement) => m.created_at },
          { header: t('movements.col.product'), value: (m: Movement) => m.product?.name },
          { header: t('movements.col.sku'), value: (m: Movement) => m.product?.sku },
          { header: t('movements.col.outlet'), value: (m: Movement) => m.outlet?.name },
          { header: t('movements.col.type'), value: (m: Movement) => typeLabel(m.movement_type) },
          { header: t('movements.col.detail'), value: detail },
          { header: t('movements.col.change'), kind: 'number', value: (m: Movement) => Number(signed(m)) },
          { header: t('movements.col.before'), kind: 'number', value: (m: Movement) => m.previous_stock },
          { header: t('movements.col.after'), kind: 'number', value: (m: Movement) => m.new_stock },
          { header: t('movements.col.user'), value: (m: Movement) => m.user?.name },
        ],
      }], exportWords(t))
      showToast(capped ? t('transactions.export.truncated').replace('{count}', String(selected.length)) : t('movements.export.done').replace('{count}', String(selected.length)), capped ? 'warning' : 'success')
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(false)
    }
  }

  const typePill = (type: string) => {
    const config = MOVEMENT_TYPE_CONFIG[type as MovementType] || MOVEMENT_TYPE_CONFIG.IN
    const Icon = config.icon
    return <Pill className={config.color}><Icon size={10} />{typeLabel(type)}</Pill>
  }

  const columns: DataColumn<Movement>[] = [
    { key: 'time', header: t('movements.col.time'), cell: (m) => formatDateTime(m.created_at), className: 'whitespace-nowrap text-xs text-gray-600' },
    {
      key: 'product', header: t('movements.col.product'), className: 'max-w-[16rem]',
      cell: (m) => (
        <>
          <span className="block truncate font-medium text-gray-900 dark:text-gray-100">{m.product?.name || '-'}</span>
          {detail(m) && <span className="block truncate text-[11px] text-gray-600">{detail(m)}</span>}
        </>
      ),
    },
    { key: 'sku', header: t('movements.col.sku'), cell: (m) => m.product?.sku || '-', className: 'font-mono text-xs text-gray-600', from: 'lg' },
    { key: 'outlet', header: t('movements.col.outlet'), cell: (m) => m.outlet?.name || '-', className: 'text-xs text-gray-600' },
    { key: 'type', header: t('movements.col.type'), cell: (m) => typePill(m.movement_type), align: 'center' },
    { key: 'qty', header: t('movements.col.qty'), cell: (m) => m.quantity, align: 'center', className: 'font-bold text-gray-900 dark:text-gray-100' },
    { key: 'before', header: t('movements.col.before'), cell: (m) => m.previous_stock, align: 'center', className: 'text-xs text-gray-600' },
    { key: 'after', header: t('movements.col.after'), cell: (m) => m.new_stock, align: 'center', className: 'text-xs font-medium' },
    { key: 'user', header: t('movements.col.user'), cell: (m) => m.user?.name || '-', className: 'text-xs text-gray-600' },
  ]

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t('movements.title')} subtitle={t('movements.subtitle')} action={
        <Button variant="primary" size="sm" onClick={handleExport} disabled={exporting || !total}>
          <FileSpreadsheet className="mr-1.5 h-4 w-4" />
          {exporting ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
        </Button>
      } />

      <div className="flex-1 space-y-4 overflow-y-auto p-4 md:p-6">
        <div className="flex flex-col gap-3 md:flex-row">
          <FilterSearch value={search} onChange={setSearch} placeholder={t('movements.searchPlaceholder')} className="md:flex-1" />
          <div role="radiogroup" aria-label={t('movements.source')} className="flex h-10 rounded-full border-2 border-gray-200 bg-white p-0.5">
            {(['', 'sales', 'warehouse'] as const).map((s) => (
              <button key={s || 'all'} type="button" role="radio" aria-checked={source === s} onClick={() => resetPaging(setSource)(s)}
                className={`flex-1 px-3 text-sm font-medium transition-colors ${source === s ? 'bg-[#0F5F56] text-white' : 'text-gray-700 hover:bg-gray-100'}`}>
                {t(`movements.source.${s || 'all'}`)}
              </button>
            ))}
          </div>
          <FilterSelect value={outletFilter} onChange={resetPaging(setOutletFilter)} placeholder={t('transactions.export.allOutlets')}
            options={outlets.map((o) => ({ value: o.id, label: o.name }))} className="md:w-48" />
        </div>

        <DataTable
          rows={filteredMovements}
          columns={columns}
          rowKey={(m) => m.id}
          loading={isLoading && movements.length === 0}
          empty={search ? t('table.noMatch').replace('{query}', search) : t('movements.empty')}
          maxHeight="max-h-[60vh]"
          title={<>{t('movements.title')} <span className="font-normal text-gray-600">({total.toLocaleString('id-ID')})</span></>}
          footer={t('movements.count').replace('{shown}', filteredMovements.length.toLocaleString('id-ID')).replace('{total}', total.toLocaleString('id-ID'))}
          footerActions={movements.length < total && (
            <Button variant="outline" size="sm" onClick={() => setShown((n) => n + PAGE)} disabled={isLoading}>
              {t('table.loadMore')}
            </Button>
          )}
          mobile={(m) => (
            <>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium text-gray-900 dark:text-gray-100">{m.product?.name || '-'}</span>
                {typePill(m.movement_type)}
              </div>
              <div className="flex items-center justify-between text-xs text-gray-600">
                <span>{m.outlet?.name || '-'}</span>
                <span>{formatDateTime(m.created_at)}</span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs text-gray-600">
                  {detail(m) ? `${detail(m)} · ` : ''}{t('movements.by')} {m.user?.name || '-'}
                </span>
                <span className="shrink-0 text-sm font-bold text-gray-900 dark:text-gray-100">
                  {m.previous_stock} → {m.new_stock}
                  <span className={`ml-1.5 text-xs font-normal ${m.new_stock >= m.previous_stock ? 'text-green-700' : 'text-red-700'}`}>({signed(m)})</span>
                </span>
              </div>
            </>
          )}
        />
      </div>
    </div>
  )
}
