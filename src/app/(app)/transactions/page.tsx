'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { FilterRow, FilterSearch, FilterSelect, PeriodPills } from '@/components/ui/FilterBar'
import { Receipt, FileSpreadsheet, FileText, Lock, Printer } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { Banner } from '@/components/ui/Banner'
import { Textarea } from '@/components/ui/Input'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { getLimits } from '@/lib/plans'
import { formatCurrency, formatDateTime } from '@/lib/utils'
import { addDays, businessDate } from '@/lib/business/timezone'
import type { DateSpan } from '@/lib/business/reportPeriod'
import type { TransactionStatus } from '@/types'
import { friendlyError } from '@/lib/errors/friendlyError'
import { RefundModal } from '@/components/transactions/RefundModal'
import { ExchangeModal, type ExchangeOutcome } from '@/components/transactions/ExchangeModal'
import { SendReceiptModal } from '@/components/transactions/SendReceiptModal'
import { SaleReceiptModal } from '@/components/transactions/SaleReceiptModal'

// The list is read a page at a time from the server; the export reads everything.
const PAGE_SIZE = 25

const STATUS_BADGE: Record<TransactionStatus, string> = {
  completed: 'bg-success-bg text-success',
  pending: 'bg-warning-bg text-warning',
  voided: 'bg-danger-bg text-danger',
  refunded: 'bg-info-bg text-info',
}
const STATUSES: TransactionStatus[] = ['completed', 'pending', 'voided', 'refunded']

export default function TransactionsPage() {
  const { showToast } = useToast()
  const { t } = useLanguage()
  const utils = trpc.useUtils()
  const router = useRouter()
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null)
  const [filters, setFilters] = useState<{ status?: TransactionStatus; outletId?: string }>({})
  // The last N business days (0: every day), or a chosen span of dates.
  const [period, setPeriod] = useState(0)
  const [span, setSpan] = useState<DateSpan | null>(null)
  const [selectedTx, setSelectedTx] = useState<string | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [reasonError, setReasonError] = useState('')
  const [voidError, setVoidError] = useState('')
  const [showVoid, setShowVoid] = useState(false)
  const [showRefund, setShowRefund] = useState(false)
  const [showExchange, setShowExchange] = useState(false)
  const [showReceipt, setShowReceipt] = useState(false)
  // A sale's receipt to print again: from a row, or the new sale an exchange just made.
  const [printSale, setPrintSale] = useState<string | null>(null)
  // The sale number typed in the search box, sent to the server once typing stops.
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  useEffect(() => {
    const next = searchInput.trim()
    if (next === search) return
    const timer = setTimeout(() => {
      setSearch(next)
      setPage(1)
    }, 350)
    return () => clearTimeout(timer)
  }, [searchInput, search])

  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(PAGE_SIZE)
  const changeFilters = (update: (f: typeof filters) => typeof filters) => {
    setFilters(update)
    setPage(1)
  }
  const dateFrom = span ? span.from : period > 0 ? addDays(businessDate(), -(period - 1)) : undefined
  const dateTo = span ? span.to : undefined
  const query = { ...filters, dateFrom, dateTo, search: search || undefined }
  const filtered = !!(filters.status || filters.outletId || dateFrom || search)
  const { data, isLoading, isError, refetch } = trpc.transactions.list.useQuery(
    { ...query, limit: pageSize, offset: (page - 1) * pageSize },
    { placeholderData: (prev) => prev },
  )
  const { data: outletsData } = trpc.outlets.getAll.useQuery()
  const { data: actions } = trpc.transactions.myActions.useQuery()
  const { data: planData } = trpc.auth.getPlan.useQuery()
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const canExport = planData ? getLimits(planData.plan).canExport : null

  const voidMutation = trpc.transactions.void.useMutation({
    onSuccess: () => {
      refetch()
      closeVoid()
    },
  })

  const handleVoid = async () => {
    if (!selectedTx) return
    setVoidError('')
    if (voidReason.length < 10) {
      setReasonError(t('transactions.void.reasonShort'))
      return
    }
    setReasonError('')
    try {
      const out = await voidMutation.mutateAsync({ transactionId: selectedTx, reason: voidReason })
      showToast(t(out.applied ? 'transactions.voidDone' : 'transactions.voidRequested'), 'success')
    } catch (err) {
      setVoidError(friendlyError(err, t('transactions.void.failed')))
    }
  }

  // A sale from an exchange is refunded, never voided (pos_request_approval refuses it).
  // Nothing more is offered while a void, refund or exchange request for the sale waits: the server refuses a second.
  const canVoid = (tx: {
    status: string
    createdAt: string | Date
    refundAmount?: number | null
    exchangeCredit?: number
    pendingApproval?: string | null
  }): boolean =>
    tx.status === 'completed' &&
    !tx.pendingApproval &&
    !(tx.refundAmount ?? 0) &&
    !(tx.exchangeCredit ?? 0) &&
    new Date(tx.createdAt).toDateString() === new Date().toDateString() &&
    !!actions?.canRequestVoid

  // A completed sale with something left to refund; it may already be partly refunded.
  const canRefund = (tx: {
    status: string
    totalAmount: number
    refundAmount?: number | null
    pendingApproval?: string | null
  }): boolean =>
    tx.status === 'completed' &&
    !tx.pendingApproval &&
    tx.totalAmount - (tx.refundAmount ?? 0) > 0 &&
    !!actions?.canRequestRefund

  const outletOptions = outletsData?.outlets?.map((o) => ({ value: o.id, label: o.name })) || []

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    setExporting(format)
    try {
      const { fetchAllPages, wibDate } = await import('@/lib/exporters/sheet')
      // Every sale in the filter, 500 per request (the database hands out at most 1000 rows at a time).
      const { rows, capped } = await fetchAllPages(
        async (offset, limit) => (await utils.transactions.list.fetch({ ...query, limit, offset })).transactions,
        (tx) => tx.id,
      )
      if (!rows.length) {
        showToast(t('transactions.export.empty'), 'error')
        return
      }

      const outletName = outletsData?.outlets?.find((o) => o.id === filters.outletId)?.name
      const lines = [
        [
          dateFrom && `${t('transactions.export.filter.from')} ${wibDate(dateFrom)}`,
          dateTo && `${t('transactions.export.filter.to')} ${wibDate(dateTo)}`,
        ]
          .filter(Boolean)
          .join(' ') || t('transactions.export.allDates'),
        [
          filters.status && `${t('transactions.export.filter.status')}: ${t(`export.status.${filters.status}`)}`,
          `${t('transactions.export.filter.outlet')}: ${outletName ?? t('transactions.export.allOutlets')}`,
        ]
          .filter(Boolean)
          .join('   ·   '),
      ]
      const header = {
        title: t('transactions.export.title'),
        store: branding?.storeName || undefined,
        logoUrl: branding?.logoUrl,
        lines,
      }

      const exporter = await import('@/lib/exporters/transactions-exporter')
      if (format === 'xlsx') await exporter.exportTransactionsXlsx(rows, header, t)
      else await exporter.exportTransactionsPDF(rows, header, t)

      if (capped)
        showToast(t('transactions.export.truncated').replace('{count}', rows.length.toLocaleString('id-ID')), 'warning')
      else
        showToast(t('transactions.export.success').replace('{count}', rows.length.toLocaleString('id-ID')), 'success')
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(null)
    }
  }

  const closeVoid = () => {
    setShowVoid(false)
    setVoidReason('')
    setReasonError('')
    setVoidError('')
    setSelectedTx(null)
  }
  const closeRefund = () => {
    setShowRefund(false)
    setSelectedTx(null)
  }
  const closeExchange = () => {
    setShowExchange(false)
    setSelectedTx(null)
  }
  const closeReceipt = () => {
    setShowReceipt(false)
    setSelectedTx(null)
  }
  const clearFilters = () => {
    changeFilters(() => ({}))
    setPeriod(0)
    setSpan(null)
    setSearchInput('')
    setSearch('')
  }
  const exchangeDone = (outcome: ExchangeOutcome) => {
    refetch()
    closeExchange()
    if (outcome.status === 'pending') {
      showToast(t('transactions.exchange.requested'), 'success')
      return
    }
    const paid =
      outcome.difference > 0
        ? ` ${t('transactions.exchange.donePaid').replace('{amount}', formatCurrency(outcome.difference))}${outcome.change ? ` ${t('transactions.exchange.doneChange').replace('{amount}', formatCurrency(outcome.change))}` : ''}`
        : ''
    showToast(`${t('transactions.exchange.done').replace('{number}', outcome.newNumber ?? '')}${paid}`, 'success')
    // The customer leaves with the new sale's receipt, as after any sale at the counter.
    if (outcome.newSaleId) setPrintSale(outcome.newSaleId)
  }

  type Row = NonNullable<typeof data>['transactions'][number]
  const methodLabel = (m: string) => {
    const k = `dashboard.methods.${m}`
    const v = t(k)
    return v === k ? m : v
  }

  const totalCell = (tx: Row) => {
    const lines = tx.items?.filter((i) => i.discountReason) ?? []
    const reasons = [tx.discountReason, ...lines.map((i) => i.discountReason)].filter((r): r is string => !!r)
    const notes = [tx.discountNote, ...lines.map((i) => i.discountNote)].filter(Boolean)
    return (
      <>
        {formatCurrency(tx.totalAmount)}
        {tx.discountAmount > 0 && (
          <span className="block text-xs font-normal text-success">-{formatCurrency(tx.discountAmount)}</span>
        )}
        {reasons.length > 0 && (
          <span className="block text-xs font-normal text-warning" title={notes.join(' · ') || undefined}>
            {t('transactions.manualDiscount')}: {[...new Set(reasons)].map((r) => t(`discount.reason.${r}`)).join(', ')}
          </span>
        )}
      </>
    )
  }

  const approvalLabel = (action: string) => {
    const k = `approvals.action.${action}`
    const v = t(k)
    return v === k ? action : v
  }

  const statusCell = (tx: Row) => (
    <div>
      <Pill className={STATUS_BADGE[tx.status as TransactionStatus]}>{t(`export.status.${tx.status}`)}</Pill>
      {(tx.exchangeCredit ?? 0) > 0 && (
        <span className="mt-1 block text-xs font-medium text-primary">{t('transactions.exchange.badge')}</span>
      )}
      {tx.status === 'completed' && (tx.refundAmount ?? 0) > 0 && (
        <span className="mt-1 block text-xs font-medium text-info">
          {t('transactions.partialRefund')} {formatCurrency(tx.refundAmount ?? 0)}
        </span>
      )}
      {tx.pendingApproval && (
        <span className="mt-1 block" data-testid="pending-approval">
          <Pill className="bg-warning-bg text-warning">
            {t('transactions.pendingApproval').replace('{action}', approvalLabel(tx.pendingApproval))}
          </Pill>
        </span>
      )}
    </div>
  )

  // Kept one tap away on every row (Kirim WA was asked for by the customer); Void only on the sale's day.
  const rowActions = (tx: Row) => (
    <div className="flex flex-wrap gap-1.5 md:flex-nowrap">
      {canVoid(tx) && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setSelectedTx(tx.id)
            setShowVoid(true)
          }}
        >
          {t('transactions.void.button')}
        </Button>
      )}
      {canRefund(tx) && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setSelectedTx(tx.id)
            setShowRefund(true)
          }}
        >
          {t('transactions.refund.button')}
        </Button>
      )}
      {canRefund(tx) && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setSelectedTx(tx.id)
            setShowExchange(true)
          }}
        >
          {t('transactions.exchange.button')}
        </Button>
      )}
      {tx.status === 'completed' && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setSelectedTx(tx.id)
            setShowReceipt(true)
          }}
        >
          {t('transactions.sendReceipt.button')}
        </Button>
      )}
      {tx.status === 'completed' && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setPrintSale(tx.id)}
          iconLeft={<Printer className="h-4 w-4" aria-hidden />}
        >
          {t('transactions.reprint.button')}
        </Button>
      )}
    </div>
  )

  // The page has no create action, so both exports are outline buttons.
  const exportBusy = exporting !== null || !data?.total
  const headerActions =
    canExport === false ? (
      <Link
        href="/settings/subscriptions"
        className="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-warning hover:underline"
      >
        <Lock className="h-4 w-4" aria-hidden /> {t('transactions.export.locked')}
      </Link>
    ) : canExport ? (
      <>
        <Button
          variant="outline"
          size="sm"
          onClick={() => handleExport('xlsx')}
          disabled={exportBusy}
          loading={exporting === 'xlsx'}
          iconLeft={<FileSpreadsheet className="h-4 w-4" aria-hidden />}
        >
          {t('transactions.export.xlsx')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => handleExport('pdf')}
          disabled={exportBusy}
          loading={exporting === 'pdf'}
          iconLeft={<FileText className="h-4 w-4" aria-hidden />}
        >
          {t('transactions.export.pdf')}
        </Button>
      </>
    ) : undefined

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('sidebar.operations.transactions')}
        subtitle={t('transactions.subtitle')}
        action={headerActions}
      />

      {/* Filters: one row of 40px controls; the period pills spare most days any date typing. */}
      <FilterRow>
        <FilterSearch
          value={searchInput}
          onChange={setSearchInput}
          placeholder={t('transactions.search.placeholder')}
          className="md:w-56"
        />
        <FilterSelect
          value={filters.status || ''}
          placeholder={t('transactions.filter.allStatus')}
          ariaLabel={t('transactions.export.filter.status')}
          onChange={(v) => changeFilters((f) => ({ ...f, status: (v as TransactionStatus) || undefined }))}
          options={STATUSES.map((s) => ({ value: s, label: t(`export.status.${s}`) }))}
          className="md:w-48"
        />
        <FilterSelect
          value={filters.outletId || ''}
          placeholder={t('transactions.export.allOutlets')}
          ariaLabel={t('transactions.export.filter.outlet')}
          onChange={(v) => changeFilters((f) => ({ ...f, outletId: v || undefined }))}
          options={outletOptions}
          className="md:w-52"
        />
        <PeriodPills
          value={period}
          onChange={(v) => {
            setPeriod(v)
            setPage(1)
          }}
          span={span}
          onSpanChange={(s) => {
            setSpan(s)
            setPage(1)
          }}
          options={[
            { value: 1, label: t('common.today') },
            { value: 7, label: t('period.days').replace('{n}', '7') },
            { value: 30, label: t('period.days').replace('{n}', '30') },
            { value: 0, label: t('common.all') },
          ]}
        />
      </FilterRow>

      {/* Table */}
      {isError && !data ? (
        <ErrorState onRetry={() => refetch()} />
      ) : !isLoading && !data?.transactions?.length ? (
        filtered ? (
          <EmptyState
            variant="filtered"
            title={t('common.noMatch')}
            description={t('transactions.emptyFiltered')}
            action={
              <Button variant="outline" onClick={clearFilters}>
                {t('common.clearFilter')}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<Receipt />}
            title={t('transactions.empty.title')}
            description={t('transactions.empty.body')}
            action={
              <Button variant="primary" onClick={() => router.push('/pos/sales')}>
                {t('transactions.empty.openPos')}
              </Button>
            }
          />
        )
      ) : (
        <DataTable
          rows={data?.transactions ?? []}
          rowKey={(tx) => tx.id}
          loading={isLoading}
          title={
            <>
              {t('transactions.list.title')}{' '}
              <span className="font-normal text-muted">({(data?.total || 0).toLocaleString('id-ID')})</span>
            </>
          }
          serverPage={{
            page,
            pageSize,
            total: data?.total ?? 0,
            onPageChange: setPage,
            onPageSizeChange: (n) => {
              setPageSize(n)
              setPage(1)
            },
          }}
          columns={[
            {
              key: 'id',
              header: t('transactions.export.col.id'),
              cell: (tx) => tx.transactionId,
              className: 'font-mono text-xs text-muted',
            },
            {
              key: 'date',
              header: t('transactions.list.col.time'),
              cell: (tx) => formatDateTime(tx.createdAt),
              className: 'whitespace-nowrap text-xs text-muted',
            },
            {
              key: 'total',
              header: t('transactions.export.col.total'),
              align: 'right',
              cell: (tx) => totalCell(tx),
              className: 'font-semibold text-fg',
            },
            {
              key: 'payment',
              header: t('transactions.export.col.payment'),
              cell: (tx) => methodLabel(tx.paymentMethod),
              className: 'text-xs text-muted',
            },
            { key: 'status', header: t('transactions.export.col.status'), cell: (tx) => statusCell(tx) },
            {
              key: 'actions',
              header: t('transactions.list.col.actions'),
              hideOnMobile: true,
              cell: (tx) => rowActions(tx),
            },
          ]}
          mobile={(tx) => (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-mono text-xs text-muted">{tx.transactionId}</p>
                  <p className="text-xs text-muted">
                    {formatDateTime(tx.createdAt)} · {methodLabel(tx.paymentMethod)}
                  </p>
                </div>
                <div className="shrink-0 text-right text-sm font-semibold tabular-nums text-fg">{totalCell(tx)}</div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {statusCell(tx)}
                {rowActions(tx)}
              </div>
            </div>
          )}
        />
      )}

      <ConfirmModal
        isOpen={showVoid}
        onClose={closeVoid}
        onConfirm={handleVoid}
        title={t('transactions.void.title')}
        confirmLabel={t('transactions.void.confirm')}
        danger
        loading={voidMutation.isPending}
        message={actions?.approvalRequired === false ? t('transactions.voidDirectNote') : undefined}
      >
        <div className="space-y-3">
          <Textarea
            label={t('transactions.void.reasonLabel')}
            value={voidReason}
            rows={4}
            fullWidth
            onChange={(e) => {
              setVoidReason(e.target.value)
              if (reasonError) setReasonError('')
            }}
            placeholder={t('transactions.void.reasonPlaceholder')}
            error={reasonError || undefined}
          />
          {voidError && <Banner tone="danger">{voidError}</Banner>}
        </div>
      </ConfirmModal>

      {showExchange && selectedTx && (
        <ExchangeModal transactionId={selectedTx} onClose={closeExchange} onDone={exchangeDone} />
      )}
      {showReceipt && selectedTx && (
        <SendReceiptModal
          transactionId={selectedTx}
          onClose={closeReceipt}
          onSent={() => {
            closeReceipt()
            showToast(t('transactions.sendReceipt.done'), 'success')
          }}
        />
      )}

      {printSale && <SaleReceiptModal transactionId={printSale} onClose={() => setPrintSale(null)} />}

      {showRefund && selectedTx && (
        <RefundModal
          transactionId={selectedTx}
          onClose={closeRefund}
          onRequested={(applied) => {
            refetch()
            closeRefund()
            showToast(t(applied ? 'transactions.refund.done' : 'transactions.refund.requested'), 'success')
          }}
        />
      )}
    </div>
  )
}
