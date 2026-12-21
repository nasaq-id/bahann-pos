'use client'

import { useEffect, useState } from 'react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { DataTable, Pill, type DataColumn } from '@/components/ui/DataTable'
import { FilterRow, FilterSearch, FilterSelect } from '@/components/ui/FilterBar'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { ErrorState } from '@/components/ui/ErrorState'
import { formatDateTime } from '@/lib/utils'
import { ArrowDownToLine, ArrowUpFromLine, Settings, RotateCcw, AlertTriangle, FileSpreadsheet } from 'lucide-react'
import { businessDate } from '@/lib/business/timezone'

const MOVEMENT_TYPE_CONFIG = {
  IN: { color: 'bg-success-bg text-success', icon: ArrowDownToLine },
  OUT: { color: 'bg-danger-bg text-danger', icon: ArrowUpFromLine },
  ADJUSTMENT: { color: 'bg-surface-muted text-fg', icon: Settings },
  RETURN: { color: 'bg-primary-soft text-primary', icon: RotateCcw },
  DAMAGED: { color: 'bg-warning-bg text-warning', icon: AlertTriangle },
} as const

type Source = '' | 'sales' | 'warehouse'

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

const PAGE_SIZE = 25

export default function StockMovementsPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const [search, setSearch] = useState('')
  const [outletFilter, setOutletFilter] = useState('')
  const [source, setSource] = useState<Source>('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(PAGE_SIZE)
  // The search runs on the server over every page, a moment after typing stops.
  const [query, setQuery] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim())
      setPage(1)
    }, 350)
    return () => clearTimeout(timer)
  }, [search])
  const [exporting, setExporting] = useState(false)

  const { data: outletsData } = trpc.outlets.getAll.useQuery()
  const outlets = outletsData?.outlets || []
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })

  const filters = { outletId: outletFilter || undefined, source: source || undefined, search: query || undefined }
  const { data, isLoading, error, refetch } = trpc.stock.getMovements.useQuery(
    { ...filters, limit: pageSize, offset: (page - 1) * pageSize },
    { placeholderData: (prev) => prev },
  )
  const total = data?.total ?? 0
  const movements = (data?.movements ?? []) as Movement[]

  const typeLabel = (type: string) => t(`movements.type.${type}`)
  const detail = (m: Movement) =>
    m.reference_type ? `${t(`movements.reference.${m.reference_type}`)} ${m.reason ?? ''}`.trim() : (m.reason ?? '')
  const signed = (m: Movement) => (m.new_stock >= m.previous_stock ? '+' : '-') + m.quantity

  const resetPaging =
    <V,>(set: (v: V) => void) =>
    (v: V) => {
      set(v)
      setPage(1)
    }

  const handleExport = async () => {
    setExporting(true)
    try {
      const { fetchAllPages, downloadXlsx } = await import('@/lib/exporters/sheet')
      const { exportWords } = await import('@/lib/exporters/transactions-exporter')
      const { rows, capped } = await fetchAllPages(
        async (offset, limit) =>
          (await utils.stock.getMovements.fetch({ ...filters, limit, offset })).movements as Movement[],
        (m) => m.id,
        { pageSize: 200 },
      )
      const selected = rows
      if (!selected.length) {
        showToast(t('transactions.export.empty'), 'error')
        return
      }
      const outletName = outlets.find((o) => o.id === outletFilter)?.name
      await downloadXlsx(
        `riwayat-stok-${businessDate()}.xlsx`,
        {
          title: t('movements.title'),
          store: branding?.storeName || undefined,
          logoUrl: branding?.logoUrl,
          lines: [
            `${t('transactions.export.filter.outlet')}: ${outletName ?? t('transactions.export.allOutlets')}   ·   ${t('movements.source')}: ${t(`movements.source.${source || 'all'}`)}`,
            ...(query ? [`${t('movements.export.search')}: ${query}`] : []),
          ],
        },
        [
          {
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
          },
        ],
        exportWords(t),
      )
      showToast(
        capped
          ? t('transactions.export.truncated').replace('{count}', String(selected.length))
          : t('movements.export.done').replace('{count}', String(selected.length)),
        capped ? 'warning' : 'success',
      )
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(false)
    }
  }

  const typePill = (type: string) => {
    const config = MOVEMENT_TYPE_CONFIG[type as MovementType] || MOVEMENT_TYPE_CONFIG.IN
    const Icon = config.icon
    return (
      <Pill className={config.color}>
        <Icon size={10} />
        {typeLabel(type)}
      </Pill>
    )
  }

  const columns: DataColumn<Movement>[] = [
    {
      key: 'time',
      header: t('movements.col.time'),
      cell: (m) => formatDateTime(m.created_at),
      className: 'whitespace-nowrap text-xs text-muted',
    },
    {
      key: 'product',
      header: t('movements.col.product'),
      className: 'max-w-[16rem]',
      cell: (m) => (
        <>
          <span className="block truncate font-medium text-fg">{m.product?.name || '-'}</span>
          {detail(m) && <span className="block truncate text-xs text-muted">{detail(m)}</span>}
        </>
      ),
    },
    {
      key: 'sku',
      header: t('movements.col.sku'),
      cell: (m) => m.product?.sku || '-',
      className: 'font-mono text-xs text-muted',
      from: 'lg',
    },
    {
      key: 'outlet',
      header: t('movements.col.outlet'),
      cell: (m) => m.outlet?.name || '-',
      className: 'text-xs text-muted',
    },
    { key: 'type', header: t('movements.col.type'), cell: (m) => typePill(m.movement_type), align: 'center' },
    {
      key: 'qty',
      header: t('movements.col.qty'),
      cell: (m) => m.quantity,
      align: 'center',
      className: 'font-bold tabular-nums text-fg',
    },
    {
      key: 'before',
      header: t('movements.col.before'),
      cell: (m) => m.previous_stock,
      align: 'center',
      className: 'text-xs tabular-nums text-muted',
    },
    {
      key: 'after',
      header: t('movements.col.after'),
      cell: (m) => m.new_stock,
      align: 'center',
      className: 'text-xs font-medium tabular-nums',
    },
    { key: 'user', header: t('movements.col.user'), cell: (m) => m.user?.name || '-', className: 'text-xs text-muted' },
  ]

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('movements.title')}
        subtitle={t('movements.subtitle')}
        action={
          <Button
            variant="outline"
            onClick={handleExport}
            disabled={!total}
            loading={exporting}
            iconLeft={<FileSpreadsheet className="h-4 w-4" aria-hidden />}
          >
            {exporting ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
          </Button>
        }
      />

      <FilterRow>
        <FilterSearch
          value={search}
          onChange={setSearch}
          placeholder={t('movements.searchPlaceholder')}
          className="md:flex-1"
        />
        <SegmentedControl<Source>
          label={t('movements.source')}
          value={source}
          onChange={resetPaging(setSource)}
          options={(['', 'sales', 'warehouse'] as const).map((s) => ({
            value: s,
            label: t(`movements.source.${s || 'all'}`),
          }))}
        />
        <FilterSelect
          value={outletFilter}
          onChange={resetPaging(setOutletFilter)}
          placeholder={t('transactions.export.allOutlets')}
          ariaLabel={t('movements.col.outlet')}
          options={outlets.map((o) => ({ value: o.id, label: o.name }))}
          className="md:w-48"
        />
      </FilterRow>

      {error ? (
        <div className="rounded-xl border border-border bg-white">
          <ErrorState onRetry={() => refetch()} />
        </div>
      ) : (
        <DataTable
          rows={movements}
          columns={columns}
          rowKey={(m) => m.id}
          loading={isLoading && movements.length === 0}
          empty={query ? t('table.noMatch').replace('{query}', query) : t('movements.empty')}
          title={
            <>
              {t('movements.listTitle')}{' '}
              <span className="font-normal text-muted">({total.toLocaleString('id-ID')})</span>
            </>
          }
          serverPage={{
            page,
            pageSize,
            total,
            onPageChange: setPage,
            onPageSizeChange: (n) => {
              setPageSize(n)
              setPage(1)
            },
          }}
          mobile={(m) => (
            <>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium text-fg">{m.product?.name || '-'}</span>
                {typePill(m.movement_type)}
              </div>
              <div className="flex items-center justify-between text-xs text-muted">
                <span>{m.outlet?.name || '-'}</span>
                <span>{formatDateTime(m.created_at)}</span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs text-muted">
                  {detail(m) ? `${detail(m)} · ` : ''}
                  {t('movements.by')} {m.user?.name || '-'}
                </span>
                <span className="shrink-0 text-sm font-bold tabular-nums text-fg">
                  {m.previous_stock} → {m.new_stock}
                  <span
                    className={`ml-1.5 text-xs font-normal ${m.new_stock >= m.previous_stock ? 'text-success' : 'text-danger'}`}
                  >
                    ({signed(m)})
                  </span>
                </span>
              </div>
            </>
          )}
        />
      )}
    </div>
  )
}
