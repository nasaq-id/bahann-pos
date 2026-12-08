'use client'

import { useState } from 'react'
import { AlertTriangle, Clock, RefreshCw, WifiOff, X, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/Button'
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
    setSales(
      await offlineDb.transactions
        .where('synced')
        .equals(0)
        .filter((x) => x.failed === 1)
        .sortBy('timestamp'),
    )
    setOpen(true)
  }
  const retry = async () => {
    setSending(true)
    try {
      await onRetry()
    } finally {
      setSending(false)
      setOpen(false)
    }
  }

  return (
    <>
      <div className="mb-2 flex items-center gap-3 rounded-lg bg-red-700 px-3 py-2 text-white shadow-lg md:px-4 md:py-3">
        <AlertTriangle className="h-4 w-4 shrink-0 md:h-5 md:w-5" />
        <p className="flex-1 text-sm font-semibold">{t('offline.refused.count').replace('{count}', String(count))}</p>
        <button onClick={show} className="rounded bg-white/20 px-3 py-1 text-xs font-semibold hover:bg-white/30">
          {t('offline.refused.view')}
        </button>
      </div>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('offline.refused.title')}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
        >
          <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-base font-bold text-gray-900">{t('offline.refused.title')}</h2>
              <button
                onClick={() => setOpen(false)}
                aria-label={t('common.close')}
                className="text-gray-500 hover:text-gray-700"
              >
                <X className="h-5 w-5" />
              </button>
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
              <button
                onClick={() => setOpen(false)}
                className="flex-1 rounded-lg border-2 border-gray-200 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50"
              >
                {t('common.close')}
              </button>
              <button
                onClick={retry}
                disabled={sending}
                className="flex-1 rounded-lg bg-primary py-2 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-60"
              >
                {sending ? t('offline.refused.sending') : t('offline.refused.retry')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/**
 * A banner under the top bar while the device is offline, sending, or holding sales or updates that are not sent
 * (Square's offline banner). Nothing at all when online and everything is sent. The service-note station shows its
 * own status, so there the banner only appears for quick-cashier sales.
 */
export function OfflineIndicator({ quiet = false }: { quiet?: boolean }) {
  const { t } = useLanguage()
  const { isOnline, syncStatus, pendingTransactions, failedTransactions, queuedItems, forceSync, retryFailed } =
    useOffline()
  const totalPending = pendingTransactions + queuedItems

  if (failedTransactions === 0 && totalPending === 0 && (isOnline ? syncStatus !== 'error' : quiet)) return null

  const offline = !isOnline
  const failed = isOnline && syncStatus === 'error'
  const message = offline
    ? t('offline.banner.offline')
    : syncStatus === 'syncing'
      ? t('offline.banner.syncing')
      : failed
        ? t('offline.banner.failed')
        : t('offline.banner.pending')
  const detail = [
    pendingTransactions > 0 ? t('offline.banner.sales').replace('{n}', String(pendingTransactions)) : '',
    queuedItems > 0 ? t('offline.banner.updates').replace('{n}', String(queuedItems)) : '',
  ]
    .filter(Boolean)
    .join(', ')
  const Icon = offline ? WifiOff : syncStatus === 'syncing' ? RefreshCw : failed ? XCircle : Clock
  const tone =
    offline || failed ? 'border-warning-border bg-warning-bg text-warning-fg' : 'border-border bg-surface-soft text-fg'

  return (
    <div className="px-3 pt-3 sm:px-4 lg:px-6" data-testid="offline-banner">
      {failedTransactions > 0 && <RefusedSales count={failedTransactions} onRetry={retryFailed} />}
      {(totalPending > 0 || offline || failed) && (
        <div
          aria-live="polite"
          className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-2 text-sm ${tone}`}
        >
          <Icon className={`h-4 w-4 shrink-0 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`} aria-hidden />
          <p className="font-semibold">{message}</p>
          {detail && <p className="text-xs opacity-90">{detail}</p>}
          {totalPending > 0 && isOnline && syncStatus !== 'syncing' && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => forceSync()}>
              {t('offline.banner.syncNow')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
