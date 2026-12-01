'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Receipt, FileSpreadsheet, FileText, Lock, X } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { EmptyState } from '@/components/ui/EmptyState'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { getLimits } from '@/lib/plans'
import { formatCurrency, formatDateTime } from '@/lib/utils'
import type { TransactionStatus } from '@/types'
import { friendlyError } from '@/lib/errors/friendlyError'
import { RefundModal } from '@/components/transactions/RefundModal'
import { ExchangeModal, type ExchangeOutcome } from '@/components/transactions/ExchangeModal'
import { SendReceiptModal } from '@/components/transactions/SendReceiptModal'

// The list grows 50 at a time up to what one request may return; the export reads everything.
const PAGE = 50
const MAX_SHOWN = 500

const STATUS_BADGE: Record<TransactionStatus, string> = {
  completed: 'bg-green-100 dark:bg-green-900/50 text-green-700 dark:text-green-300',
  pending:   'bg-yellow-100 dark:bg-yellow-900/50 text-yellow-700 dark:text-yellow-300',
  voided:    'bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300',
  refunded:  'bg-blue-100 dark:bg-blue-900/50 text-blue-700 dark:text-blue-300',
}

function StyledTextarea({ value, onChange, placeholder, rows = 4 }: {
  value: string; onChange: (v: string) => void; placeholder?: string; rows?: number
}) {
  return (
    <textarea
      rows={rows}
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full px-3 py-2.5 text-sm border-2 border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors resize-none"
    />
  )
}

function StyledSelect({ label, value, onChange, options }: {
  label: string; value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
}) {
  return (
    <div>
      <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5">{label}</label>
      <div className="relative">
        <select
          value={value}
          onChange={e => onChange(e.target.value)}
          className="w-full appearance-none px-3 py-2.5 pr-9 text-sm border-2 border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white font-medium focus:outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors"
        >
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-xs">▾</span>
      </div>
    </div>
  )
}

export default function TransactionsPage() {
  const { showToast } = useToast()
  const { t } = useLanguage()
  const utils = trpc.useUtils()
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null)
  const [filters, setFilters] = useState<{
    status?: TransactionStatus; dateFrom?: string; dateTo?: string; outletId?: string
  }>({})
  const [selectedTx,   setSelectedTx]   = useState<string | null>(null)
  const [voidReason,   setVoidReason]   = useState('')
  const [showVoid,     setShowVoid]     = useState(false)
  const [showRefund,   setShowRefund]   = useState(false)
  const [showExchange, setShowExchange] = useState(false)
  const [showReceipt, setShowReceipt] = useState(false)

  const [shown, setShown] = useState(PAGE)
  const changeFilters = (update: (f: typeof filters) => typeof filters) => { setFilters(update); setShown(PAGE) }
  const { data, isLoading, isFetching, refetch } = trpc.transactions.list.useQuery({ ...filters, limit: shown, offset: 0 }, { placeholderData: (prev) => prev })
  const { data: outletsData }        = trpc.outlets.getAll.useQuery()
  const { data: actions }            = trpc.transactions.myActions.useQuery()
  const { data: planData }           = trpc.auth.getPlan.useQuery()
  const { data: branding }           = trpc.businessProfile.branding.useQuery(undefined, { retry: false, staleTime: 5 * 60 * 1000 })
  const canExport = planData ? getLimits(planData.plan).canExport : null

  const voidMutation = trpc.transactions.void.useMutation({
    onSuccess: () => { refetch(); setShowVoid(false); setVoidReason(''); setSelectedTx(null) },
  })

  const handleVoid = async () => {
    if (!selectedTx || voidReason.length < 10) { showToast('Alasan minimal 10 karakter', 'error'); return }
    try {
      const out = await voidMutation.mutateAsync({ transactionId: selectedTx, reason: voidReason })
      showToast(t(out.applied ? 'transactions.voidDone' : 'transactions.voidRequested'), 'success')
    } catch (err) { showToast(friendlyError(err, 'Gagal void transaksi. Periksa koneksi dan coba lagi.'), 'error') }
  }

  // A sale from an exchange is refunded, never voided (pos_request_approval refuses it).
  const canVoid = (tx: { status: string; createdAt: string | Date; refundAmount?: number | null; exchangeCredit?: number }): boolean =>
    tx.status === 'completed' && !(tx.refundAmount ?? 0) && !(tx.exchangeCredit ?? 0) &&
    new Date(tx.createdAt).toDateString() === new Date().toDateString() &&
    !!actions?.canRequestVoid

  // A completed sale with something left to refund; it may already be partly refunded.
  const canRefund = (tx: { status: string; totalAmount: number; refundAmount?: number | null }): boolean =>
    tx.status === 'completed' && tx.totalAmount - (tx.refundAmount ?? 0) > 0 &&
    !!actions?.canRequestRefund

  const outletOptions = [
    { value: '', label: 'Semua Outlet' },
    ...(outletsData?.outlets?.map(o => ({ value: o.id, label: o.name })) || []),
  ]

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    setExporting(format)
    try {
      const { fetchAllPages, wibDate } = await import('@/lib/exporters/sheet')
      // Every sale in the filter, 500 per request (the database hands out at most 1000 rows at a time).
      const { rows, capped } = await fetchAllPages(
        async (offset, limit) => (await utils.transactions.list.fetch({ ...filters, limit, offset })).transactions,
        (tx) => tx.id,
      )
      if (!rows.length) { showToast(t('transactions.export.empty'), 'error'); return }

      const outletName = outletsData?.outlets?.find(o => o.id === filters.outletId)?.name
      const lines = [
        [
          filters.dateFrom && `${t('transactions.export.filter.from')} ${wibDate(filters.dateFrom)}`,
          filters.dateTo && `${t('transactions.export.filter.to')} ${wibDate(filters.dateTo)}`,
        ].filter(Boolean).join(' ') || t('transactions.export.allDates'),
        [
          filters.status && `${t('transactions.export.filter.status')}: ${t(`export.status.${filters.status}`)}`,
          `${t('transactions.export.filter.outlet')}: ${outletName ?? t('transactions.export.allOutlets')}`,
        ].filter(Boolean).join('   ·   '),
      ]
      const header = { title: t('transactions.export.title'), store: branding?.displayName || undefined, lines }

      const exporter = await import('@/lib/exporters/transactions-exporter')
      if (format === 'xlsx') await exporter.exportTransactionsXlsx(rows, header, t)
      else await exporter.exportTransactionsPDF(rows, header, t)

      if (capped) showToast(t('transactions.export.truncated').replace('{count}', rows.length.toLocaleString('id-ID')), 'warning')
      else showToast(t('transactions.export.success').replace('{count}', rows.length.toLocaleString('id-ID')), 'success')
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(null)
    }
  }

  const closeVoid = () => { setShowVoid(false); setVoidReason(''); setSelectedTx(null) }
  const closeRefund = () => { setShowRefund(false); setSelectedTx(null) }
  const closeExchange = () => { setShowExchange(false); setSelectedTx(null) }
  const closeReceipt = () => { setShowReceipt(false); setSelectedTx(null) }
  const exchangeDone = (outcome: ExchangeOutcome) => {
    refetch()
    closeExchange()
    if (outcome.status === 'pending') { showToast(t('transactions.exchange.requested'), 'success'); return }
    const paid = outcome.difference > 0
      ? ` ${t('transactions.exchange.donePaid').replace('{amount}', formatCurrency(outcome.difference))}${outcome.change ? ` ${t('transactions.exchange.doneChange').replace('{amount}', formatCurrency(outcome.change))}` : ''}`
      : ''
    showToast(`${t('transactions.exchange.done').replace('{number}', outcome.newNumber ?? '')}${paid}`, 'success')
  }

  type Row = NonNullable<typeof data>['transactions'][number]
  const methodLabel = (m: string) => { const k = `dashboard.methods.${m}`; const v = t(k); return v === k ? m : v }

  const totalCell = (tx: Row) => {
    const lines = tx.items?.filter(i => i.discountReason) ?? []
    const reasons = [tx.discountReason, ...lines.map(i => i.discountReason)].filter((r): r is string => !!r)
    const notes = [tx.discountNote, ...lines.map(i => i.discountNote)].filter(Boolean)
    return (
      <>
        {formatCurrency(tx.totalAmount)}
        {tx.discountAmount > 0 && (
          <span className="block text-[10px] font-normal text-green-700 dark:text-green-400">-{formatCurrency(tx.discountAmount)}</span>
        )}
        {reasons.length > 0 && (
          <span className="block text-[10px] font-normal text-amber-800" title={notes.join(' · ') || undefined}>
            {t('transactions.manualDiscount')}: {[...new Set(reasons)].map(r => t(`discount.reason.${r}`)).join(', ')}
          </span>
        )}
      </>
    )
  }

  const statusCell = (tx: Row) => (
    <div>
      <Pill className={STATUS_BADGE[tx.status as TransactionStatus]}>{t(`export.status.${tx.status}`)}</Pill>
      {(tx.exchangeCredit ?? 0) > 0 && (
        <span className="mt-1 block text-[10px] font-medium text-teal-700">{t('transactions.exchange.badge')}</span>
      )}
      {tx.status === 'completed' && (tx.refundAmount ?? 0) > 0 && (
        <span className="mt-1 block text-[10px] font-medium text-blue-700">
          {t('transactions.partialRefund')} {formatCurrency(tx.refundAmount ?? 0)}
        </span>
      )}
    </div>
  )

  const rowActions = (tx: Row) => (
    <div className="flex flex-wrap gap-1.5 md:flex-nowrap">
      {canVoid(tx) && (
        <Button variant="outline" size="sm" onClick={() => { setSelectedTx(tx.id); setShowVoid(true) }}>Void</Button>
      )}
      {canRefund(tx) && (
        <Button variant="outline" size="sm" onClick={() => { setSelectedTx(tx.id); setShowRefund(true) }}>Refund</Button>
      )}
      {canRefund(tx) && (
        <Button variant="outline" size="sm" onClick={() => { setSelectedTx(tx.id); setShowExchange(true) }}>{t('transactions.exchange.button')}</Button>
      )}
      {tx.status === 'completed' && (
        <Button variant="outline" size="sm" onClick={() => { setSelectedTx(tx.id); setShowReceipt(true) }}>{t('transactions.sendReceipt.button')}</Button>
      )}
    </div>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title="Manajemen Transaksi" subtitle="Lihat, void, dan refund transaksi" action={
        <div className="flex flex-wrap items-center gap-2">
          {canExport === false ? (
            <a href="/settings/subscriptions"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300 hover:underline">
              <Lock className="w-3.5 h-3.5" /> {t('transactions.export.locked')}
            </a>
          ) : canExport && (
            <>
              <Button variant="primary" size="sm" onClick={() => handleExport('xlsx')} disabled={exporting !== null || !data?.total}>
                <FileSpreadsheet className="w-4 h-4 mr-1.5" />
                {exporting === 'xlsx' ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => handleExport('pdf')} disabled={exporting !== null || !data?.total}>
                <FileText className="w-4 h-4 mr-1.5" />
                {exporting === 'pdf' ? t('transactions.export.exporting') : t('transactions.export.pdf')}
              </Button>
            </>
          )}
        </div>
      } />

      {/* Filter bar */}
      <SectionCard title="Filter">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StyledSelect label="Status" value={filters.status || ''}
            onChange={v => changeFilters(f => ({ ...f, status: (v as TransactionStatus) || undefined }))}
            options={[
              { value: '', label: 'Semua' },
              { value: 'completed', label: 'Completed' },
              { value: 'pending',   label: 'Pending' },
              { value: 'voided',    label: 'Voided' },
              { value: 'refunded',  label: 'Refunded' },
            ]}
          />
          <StyledSelect label="Outlet" value={filters.outletId || ''}
            onChange={v => changeFilters(f => ({ ...f, outletId: v || undefined }))}
            options={outletOptions}
          />
          <Input type="date" label="Dari" value={filters.dateFrom || ''}
            onChange={e => changeFilters(f => ({ ...f, dateFrom: e.target.value || undefined }))} fullWidth />
          <Input type="date" label="Sampai" value={filters.dateTo || ''}
            onChange={e => changeFilters(f => ({ ...f, dateTo: e.target.value || undefined }))} fullWidth />
        </div>
      </SectionCard>

      {/* Table */}
      {!isLoading && !data?.transactions?.length ? (
        <EmptyState icon={<Receipt />} title="Tidak ada transaksi"
          description={Object.values(filters).some(v => v) ? 'Tidak ada transaksi cocok dengan filter saat ini.' : 'Belum ada transaksi tercatat.'}
          action={
            Object.values(filters).some(v => v)
              ? <Button variant="secondary" onClick={() => changeFilters(() => ({}))}>Reset Filter</Button>
              : <Button variant="primary" onClick={() => window.location.href = '/pos/sales'}>Buka POS</Button>
          } />
      ) : (
        <DataTable
          rows={data?.transactions ?? []}
          rowKey={tx => tx.id}
          loading={isLoading}
          title={<>{t('transactions.list.title')} <span className="font-normal text-gray-600 dark:text-gray-400">({(data?.total || 0).toLocaleString('id-ID')})</span></>}
          footer={t('transactions.list.count')
            .replace('{shown}', (data?.transactions.length ?? 0).toLocaleString('id-ID'))
            .replace('{total}', (data?.total ?? 0).toLocaleString('id-ID'))}
          footerActions={data && data.transactions.length < data.total && shown < MAX_SHOWN && (
            <Button variant="outline" size="sm" disabled={isFetching} onClick={() => setShown(n => Math.min(n + PAGE, MAX_SHOWN))}>
              {t('table.loadMore')}
            </Button>
          )}
          columns={[
            { key: 'id', header: t('transactions.export.col.id'), cell: tx => tx.transactionId, className: 'font-mono text-xs text-gray-700 dark:text-gray-300' },
            { key: 'date', header: t('transactions.list.col.time'), cell: tx => formatDateTime(tx.createdAt), className: 'whitespace-nowrap text-xs text-gray-600 dark:text-gray-400' },
            { key: 'total', header: t('transactions.export.col.total'), align: 'right', cell: tx => totalCell(tx), className: 'font-semibold text-gray-900 dark:text-white' },
            { key: 'payment', header: t('transactions.export.col.payment'), cell: tx => methodLabel(tx.paymentMethod), className: 'text-xs text-gray-600 dark:text-gray-400' },
            { key: 'status', header: t('transactions.export.col.status'), cell: tx => statusCell(tx) },
            { key: 'actions', header: t('transactions.list.col.actions'), hideOnMobile: true, cell: tx => rowActions(tx) },
          ]}
          mobile={tx => (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-mono text-xs text-gray-700">{tx.transactionId}</p>
                  <p className="text-xs text-gray-600">{formatDateTime(tx.createdAt)} · {methodLabel(tx.paymentMethod)}</p>
                </div>
                <div className="shrink-0 text-right text-sm font-semibold text-gray-900">{totalCell(tx)}</div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                {statusCell(tx)}
                {rowActions(tx)}
              </div>
            </div>
          )}
        />
      )}

      {/* Void Modal */}
      {showVoid && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="w-full max-w-md">
            <SectionCard title="Void Transaksi"
              action={<button onClick={closeVoid} aria-label={t('common.close')} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-xl leading-none"><X className="w-5 h-5" /></button>}
            >
              <div className="space-y-3">
                <p className="text-sm text-gray-500 dark:text-gray-400">Berikan alasan void (minimal 10 karakter):</p>
                {actions?.approvalRequired === false && <p className="text-xs text-gray-600 dark:text-gray-400">{t('transactions.voidDirectNote')}</p>}
                <StyledTextarea value={voidReason} onChange={setVoidReason}
                  placeholder="Contoh: Pelanggan membatalkan, salah input…" />
                <div className="flex gap-2 pt-1">
                  <Button variant="outline" fullWidth onClick={closeVoid}>Batal</Button>
                  <Button variant="primary" fullWidth onClick={handleVoid} disabled={voidMutation.isPending}>
                    {voidMutation.isPending ? 'Memproses…' : 'Konfirmasi Void'}
                  </Button>
                </div>
              </div>
            </SectionCard>
          </div>
        </div>
      )}

      {showExchange && selectedTx && (
        <ExchangeModal transactionId={selectedTx} onClose={closeExchange} onDone={exchangeDone} />
      )}
      {showReceipt && selectedTx && (
        <SendReceiptModal
          transactionId={selectedTx}
          onClose={closeReceipt}
          onSent={() => { closeReceipt(); showToast(t('transactions.sendReceipt.done'), 'success') }}
        />
      )}

      {/* Refund Modal */}
      {showRefund && selectedTx && (
        <RefundModal
          transactionId={selectedTx}
          onClose={closeRefund}
          onRequested={(applied) => { refetch(); closeRefund(); showToast(t(applied ? 'transactions.refund.done' : 'transactions.refund.requested'), 'success') }}
        />
      )}
    </div>
  )
}
