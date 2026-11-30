'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Receipt, FileSpreadsheet, FileText, Lock, X } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { EmptyState } from '@/components/ui/EmptyState'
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

// Upper bound for one export request; larger ranges should be narrowed by date.
const EXPORT_LIMIT = 5000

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
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null)
  const [filters, setFilters] = useState<{
    status?: TransactionStatus; dateFrom?: string; dateTo?: string; outletId?: string
  }>({})
  const [selectedTx,   setSelectedTx]   = useState<string | null>(null)
  const [voidReason,   setVoidReason]   = useState('')
  const [showVoid,     setShowVoid]     = useState(false)
  const [showRefund,   setShowRefund]   = useState(false)
  const [showExchange, setShowExchange] = useState(false)
  const [showReceipt, setShowReceipt] = useState(false)

  const { data, isLoading, refetch } = trpc.transactions.list.useQuery(filters)
  const { data: outletsData }        = trpc.outlets.getAll.useQuery()
  const { data: actions }            = trpc.transactions.myActions.useQuery()
  const { data: planData }           = trpc.auth.getPlan.useQuery()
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

  const handleExport = async (format: 'csv' | 'pdf') => {
    setExporting(format)
    try {
      const result = await utils.transactions.list.fetch({ ...filters, limit: EXPORT_LIMIT, offset: 0 })
      if (!result.transactions.length) { showToast(t('transactions.export.empty'), 'error'); return }

      const outletName = outletsData?.outlets?.find(o => o.id === filters.outletId)?.name
      const filterParts = [
        filters.status && `${t('transactions.export.filter.status')}: ${filters.status}`,
        outletName && `${t('transactions.export.filter.outlet')}: ${outletName}`,
        filters.dateFrom && `${t('transactions.export.filter.from')}: ${filters.dateFrom}`,
        filters.dateTo && `${t('transactions.export.filter.to')}: ${filters.dateTo}`,
      ].filter(Boolean)

      const labels = {
        title: t('transactions.export.title'),
        filterSummary: filterParts.length ? filterParts.join('   ·   ') : t('transactions.export.allTransactions'),
        generatedAt: t('transactions.export.generatedAt'),
        totalRevenue: t('transactions.export.totalRevenue'),
        count: t('transactions.export.count'),
        columns: {
          id: t('transactions.export.col.id'),
          date: t('transactions.export.col.date'),
          outlet: t('transactions.export.col.outlet'),
          cashier: t('transactions.export.col.cashier'),
          items: t('transactions.export.col.items'),
          subtotal: t('transactions.export.col.subtotal'),
          discount: t('transactions.export.col.discount'),
          tax: t('transactions.export.col.tax'),
          total: t('transactions.export.col.total'),
          payment: t('transactions.export.col.payment'),
          status: t('transactions.export.col.status'),
        },
      }

      const exporter = await import('@/lib/exporters/transactions-exporter')
      if (format === 'csv') exporter.exportTransactionsCSV(result.transactions, labels)
      else await exporter.exportTransactionsPDF(result.transactions, labels)

      if (result.total > result.transactions.length) {
        showToast(t('transactions.export.truncated').replace('{count}', String(result.transactions.length)), 'warning')
      } else {
        showToast(t('transactions.export.success'), 'success')
      }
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

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title="Manajemen Transaksi" subtitle="Lihat, void, dan refund transaksi" />

      {/* Filter bar */}
      <SectionCard title="Filter">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StyledSelect label="Status" value={filters.status || ''}
            onChange={v => setFilters(f => ({ ...f, status: (v as TransactionStatus) || undefined }))}
            options={[
              { value: '', label: 'Semua' },
              { value: 'completed', label: 'Completed' },
              { value: 'pending',   label: 'Pending' },
              { value: 'voided',    label: 'Voided' },
              { value: 'refunded',  label: 'Refunded' },
            ]}
          />
          <StyledSelect label="Outlet" value={filters.outletId || ''}
            onChange={v => setFilters(f => ({ ...f, outletId: v || undefined }))}
            options={outletOptions}
          />
          <Input type="date" label="Dari" value={filters.dateFrom || ''}
            onChange={e => setFilters(f => ({ ...f, dateFrom: e.target.value || undefined }))} fullWidth />
          <Input type="date" label="Sampai" value={filters.dateTo || ''}
            onChange={e => setFilters(f => ({ ...f, dateTo: e.target.value || undefined }))} fullWidth />
        </div>
      </SectionCard>

      {/* Table */}
      <div className="glass-surface bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-sm overflow-hidden">
        <div className="px-4 md:px-6 py-4 border-b border-gray-100 dark:border-gray-700 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-gray-900 dark:text-white">
            Transaksi <span className="text-gray-400 dark:text-gray-500 font-normal">({data?.total || 0})</span>
          </p>
          {canExport === false ? (
            <a href="/settings/subscriptions"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300 hover:underline">
              <Lock className="w-3.5 h-3.5" /> {t('transactions.export.locked')}
            </a>
          ) : canExport && (
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => handleExport('csv')}
                disabled={exporting !== null || !data?.total}>
                <FileSpreadsheet className="w-4 h-4 mr-1.5" />
                {exporting === 'csv' ? t('transactions.export.exporting') : t('transactions.export.csv')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => handleExport('pdf')}
                disabled={exporting !== null || !data?.total}>
                <FileText className="w-4 h-4 mr-1.5" />
                {exporting === 'pdf' ? t('transactions.export.exporting') : t('transactions.export.pdf')}
              </Button>
            </div>
          )}
        </div>

        {isLoading ? (
          <div className="py-12 text-center text-gray-400 dark:text-gray-500 text-sm">Memuat…</div>
        ) : !data?.transactions?.length ? (
          <EmptyState icon={<Receipt />} title="Tidak ada transaksi"
            description={Object.values(filters).some(v => v) ? 'Tidak ada transaksi cocok dengan filter saat ini.' : 'Belum ada transaksi tercatat.'}
            action={
              Object.values(filters).some(v => v)
                ? <Button variant="secondary" onClick={() => setFilters({})}>Reset Filter</Button>
                : <Button variant="primary" onClick={() => window.location.href = '/pos/sales'}>Buka POS</Button>
            } />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="bg-gray-50 dark:bg-gray-800/60 border-b border-gray-100 dark:border-gray-700">
                  {['ID Transaksi', 'Tanggal', 'Total', 'Pembayaran', 'Status', 'Aksi'].map(h => (
                    <th key={h} className="px-3 md:px-4 py-2.5 text-left text-[11px] font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {data.transactions.map(tx => (
                  <tr key={tx.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/30 transition-colors">
                    <td className="px-3 md:px-4 py-3 font-mono text-xs text-gray-700 dark:text-gray-300">{tx.transactionId}</td>
                    <td className="px-3 md:px-4 py-3 text-xs text-gray-600 dark:text-gray-400">{formatDateTime(tx.createdAt)}</td>
                    <td className="px-3 md:px-4 py-3 text-sm font-semibold text-gray-900 dark:text-white">
                      {formatCurrency(tx.totalAmount)}
                      {tx.discountAmount > 0 && (
                        <span className="block text-[10px] font-normal text-green-600 dark:text-green-400">
                          -{formatCurrency(tx.discountAmount)}
                        </span>
                      )}
                      {(() => {
                        const lines = tx.items?.filter(i => i.discountReason) ?? []
                        const reasons = [tx.discountReason, ...lines.map(i => i.discountReason)].filter((r): r is string => !!r)
                        if (reasons.length === 0) return null
                        const notes = [tx.discountNote, ...lines.map(i => i.discountNote)].filter(Boolean)
                        return (
                          <span className="block text-[10px] font-normal text-amber-700" title={notes.join(' · ') || undefined}>
                            {t('transactions.manualDiscount')}: {[...new Set(reasons)].map(r => t(`discount.reason.${r}`)).join(', ')}
                          </span>
                        )
                      })()}
                    </td>
                    <td className="px-3 md:px-4 py-3 text-xs capitalize text-gray-600 dark:text-gray-400">{tx.paymentMethod}</td>
                    <td className="px-3 md:px-4 py-3">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${STATUS_BADGE[tx.status as TransactionStatus]}`}>
                        {tx.status.toUpperCase()}
                      </span>
                      {(tx.exchangeCredit ?? 0) > 0 && (
                        <span className="mt-1 block text-[10px] font-medium text-teal-700">{t('transactions.exchange.badge')}</span>
                      )}
                      {tx.status === 'completed' && (tx.refundAmount ?? 0) > 0 && (
                        <span className="mt-1 block text-[10px] font-medium text-blue-700">
                          {t('transactions.partialRefund')} {formatCurrency(tx.refundAmount ?? 0)}
                        </span>
                      )}
                    </td>
                    <td className="px-3 md:px-4 py-3">
                      <div className="flex gap-1.5">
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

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
