'use client'

/**
 * Offline Indicator Component
 *
 * Shows network status and pending sync items.
 * Auto-hides when online and all synced.
 */

import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Clock, RefreshCw, Wifi, WifiOff, X, XCircle } from 'lucide-react'
import { useOffline } from '@/hooks/useOffline'
import { offlineDb, type OfflineTransaction } from '@/lib/offline/database'
import { friendlyMessage } from '@/lib/errors/friendlyError'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency, formatDateTime } from '@/lib/utils'

/** Offline sales the server refused, with why, and a way to send them again. Never dropped on the device. */
function RefusedSales({ count, onRetry }: { count: number; onRetry: () => Promise<void> }) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const [sales, setSales] = useState<OfflineTransaction[]>([])
  const [sending, setSending] = useState(false)

  const show = async () => {
    setSales(await offlineDb.transactions.where('synced').equals(0).filter((x) => x.failed === 1).sortBy('timestamp'))
    setOpen(true)
  }
  const retry = async () => {
    setSending(true)
    try { await onRetry() } finally { setSending(false); setOpen(false) }
  }

  return (
    <>
      <div className="mb-2 flex items-center gap-3 rounded-lg bg-red-700 px-3 py-2 text-white shadow-lg md:px-4 md:py-3">
        <AlertTriangle className="h-4 w-4 shrink-0 md:h-5 md:w-5" />
        <p className="flex-1 text-sm font-semibold">{t('offline.refused.count').replace('{count}', String(count))}</p>
        <button onClick={show} className="rounded bg-white/20 px-3 py-1 text-xs font-semibold hover:bg-white/30">{t('offline.refused.view')}</button>
      </div>
      {open && (
        <div role="dialog" aria-modal="true" aria-label={t('offline.refused.title')} className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-base font-bold text-gray-900">{t('offline.refused.title')}</h2>
              <button onClick={() => setOpen(false)} aria-label={t('common.close')} className="text-gray-500 hover:text-gray-700"><X className="h-5 w-5" /></button>
            </div>
            <p className="mb-3 text-sm text-gray-700">{t('offline.refused.body')}</p>
            <ul className="mb-4 divide-y divide-gray-100 rounded-lg border border-gray-200">
              {sales.map((sale) => (
                <li key={sale.id} className="px-3 py-2.5">
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="font-mono text-xs text-gray-700">{sale.transactionId}</span>
                    <span className="font-semibold text-gray-900">{formatCurrency(sale.total)}</span>
                  </div>
                  <p className="text-xs text-gray-600">{formatDateTime(new Date(sale.timestamp))}</p>
                  {sale.syncError && <p className="mt-1 text-xs text-red-700">{friendlyMessage(sale.syncError)}</p>}
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <button onClick={() => setOpen(false)} className="flex-1 rounded-lg border-2 border-gray-200 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">{t('common.close')}</button>
              <button onClick={retry} disabled={sending} className="flex-1 rounded-lg bg-[#0F5F56] py-2 text-sm font-semibold text-white hover:bg-[#0C4D46] disabled:opacity-60">
                {sending ? t('offline.refused.sending') : t('offline.refused.retry')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export function OfflineIndicator() {
  const { isOnline, syncStatus, pendingTransactions, failedTransactions, queuedItems, forceSync, retryFailed } = useOffline()

  const totalPending = pendingTransactions + queuedItems

  // Don't show if online and nothing pending or refused
  if (isOnline && totalPending === 0 && failedTransactions === 0 && syncStatus === 'idle') {
    return null
  }

  // Determine status color and message
  const getStatusConfig = () => {
    if (!isOnline) {
      return {
        color: 'bg-red-500',
        textColor: 'text-white',
        icon: WifiOff,
        message: 'Mode Offline',
        pulse: true
      }
    }

    if (syncStatus === 'syncing') {
      return {
        color: 'bg-yellow-500',
        textColor: 'text-white',
        icon: RefreshCw,
        message: 'Menyinkronkan...',
        pulse: false
      }
    }

    if (syncStatus === 'success') {
      return {
        color: 'bg-green-500',
        textColor: 'text-white',
        icon: CheckCircle2,
        message: 'Tersinkronisasi',
        pulse: false
      }
    }

    if (syncStatus === 'error') {
      return {
        color: 'bg-red-500',
        textColor: 'text-white',
        icon: XCircle,
        message: 'Gagal Sinkronisasi',
        pulse: true
      }
    }

    // Has pending items but online
    if (totalPending > 0) {
      return {
        color: 'bg-blue-500',
        textColor: 'text-white',
        icon: Clock,
        message: 'Menunggu Sinkronisasi',
        pulse: false
      }
    }

    return {
      color: 'bg-gray-500',
      textColor: 'text-white',
      icon: Wifi,
      message: 'Online',
      pulse: false
    }
  }

  const status = getStatusConfig()
  const StatusIcon = status.icon

  return (
    <div className="fixed bottom-4 right-4 z-50 max-w-xs">
      {failedTransactions > 0 && <RefusedSales count={failedTransactions} onRetry={retryFailed} />}
      <div className={`
        ${status.color} ${status.textColor}
        px-2 py-2 md:px-4 md:py-3 rounded-lg shadow-lg
        transition-all duration-300 ease-in-out
        ${status.pulse ? 'animate-pulse' : ''}
      `}>
        <div className="flex items-center gap-3">
          {/* Icon */}
          <StatusIcon className={`w-4 h-4 md:w-5 md:h-5 shrink-0 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} />

          {/* Message */}
          <div className="flex-1">
            <p className="font-semibold text-sm">{status.message}</p>
            {totalPending > 0 && (
              <p className="text-xs opacity-90 mt-0.5">
                {pendingTransactions > 0 && `${pendingTransactions} transaksi`}
                {pendingTransactions > 0 && queuedItems > 0 && ', '}
                {queuedItems > 0 && `${queuedItems} update`}
              </p>
            )}
          </div>

          {/* Action Button - only show if has pending items and online */}
          {totalPending > 0 && isOnline && syncStatus !== 'syncing' && (
            <button
              onClick={() => forceSync()}
              className="px-3 py-1 bg-white bg-opacity-20 hover:bg-opacity-30 rounded text-xs font-semibold transition-colors"
              title="Sinkronkan sekarang"
            >
              Sync
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
