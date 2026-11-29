'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { SectionCard } from '@/components/ui/SectionCard'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import { friendlyError } from '@/lib/errors/friendlyError'

type Mode = 'items' | 'amount'

/**
 * Asks for a refund: chosen items (each back to stock or not) or an amount only. A manager approves it with
 * their PIN; the server works out the final amount (pos_refund_plan) and may refund a sale more than once.
 */
export function RefundModal({ transactionId, onClose, onRequested }: {
  transactionId: string
  onClose: () => void
  onRequested: (applied: boolean) => void
}) {
  const { t } = useLanguage()
  const { data: sale, isLoading } = trpc.transactions.refundable.useQuery({ id: transactionId })
  const refund = trpc.transactions.refund.useMutation()
  const { data: actions } = trpc.transactions.myActions.useQuery()
  // Without a PIN the refund runs at once and the owner is told (migration 070).
  const direct = actions?.approvalRequired === false
  const [mode, setMode] = useState<Mode>('items')
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [restock, setRestock] = useState<Record<string, boolean>>({})
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')

  const lines = (sale?.items ?? [])
    .filter((i) => (quantities[i.id] ?? 0) > 0)
    .map((i) => ({ itemId: i.id, quantity: quantities[i.id], restock: i.tracked ? restock[i.id] ?? true : false }))
  const estimate = Math.min(
    sale?.left ?? 0,
    (sale?.items ?? []).reduce((sum, i) => sum + (quantities[i.id] ?? 0) * i.unitAmount, 0),
  )
  const amountValue = Number(amount.replace(/\D/g, '')) || 0
  const canSend = reason.trim().length >= 10 && (mode === 'items' ? lines.length > 0 : amountValue > 0)

  const send = async () => {
    setError('')
    if (reason.trim().length < 10) { setError(t('transactions.refund.reasonShort')); return }
    try {
      const out = await refund.mutateAsync(mode === 'items'
        ? { transactionId, reason, lines }
        : { transactionId, reason, refundAmount: amountValue })
      onRequested(out.applied)
    } catch (err) {
      setError(friendlyError(err, t('transactions.refund.failed')))
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={t('transactions.refund.title')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto">
        <SectionCard
          title={t('transactions.refund.title')}
          action={<button onClick={onClose} aria-label={t('common.close')} className="text-gray-500 hover:text-gray-700"><X className="h-5 w-5" /></button>}
        >
          {isLoading || !sale ? (
            <p className="text-sm text-gray-500">{t('common.loading')}</p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
                <span className="font-mono text-xs text-gray-600">{sale.number}</span>
                <span className="text-gray-700">
                  {t('transactions.refund.left')} <strong className="text-gray-900">{formatCurrency(sale.left)}</strong>
                  {sale.refunded > 0 && <span className="text-gray-500"> · {t('transactions.refund.already')} {formatCurrency(sale.refunded)}</span>}
                </span>
              </div>

              <div role="radiogroup" aria-label={t('transactions.refund.mode')} className="grid grid-cols-2 gap-1 rounded-lg border border-gray-200 bg-gray-50 p-1">
                {(['items', 'amount'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={mode === m}
                    onClick={() => setMode(m)}
                    className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${mode === m ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}
                  >
                    {t(`transactions.refund.mode.${m}`)}
                  </button>
                ))}
              </div>

              {mode === 'items' ? (
                <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
                  {sale.items.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-gray-900">{item.name}</p>
                        <p className="text-xs text-gray-600">
                          {formatCurrency(item.unitAmount)} · {t('transactions.refund.itemLeft').replace('{left}', String(item.left)).replace('{sold}', String(item.sold))}
                        </p>
                      </div>
                      {item.tracked && (
                        <label className="flex items-center gap-1.5 text-xs text-gray-700">
                          <input
                            type="checkbox"
                            checked={restock[item.id] ?? true}
                            onChange={(e) => setRestock((r) => ({ ...r, [item.id]: e.target.checked }))}
                            disabled={item.left === 0}
                            className="h-4 w-4 rounded border-gray-300 accent-[#0F5F56]"
                          />
                          {t('transactions.refund.restock')}
                        </label>
                      )}
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={item.left}
                        value={quantities[item.id] ?? 0}
                        disabled={item.left === 0}
                        aria-label={t('transactions.refund.quantityOf').replace('{name}', item.name)}
                        onChange={(e) => setQuantities((q) => ({ ...q, [item.id]: Math.max(0, Math.min(item.left, Math.floor(Number(e.target.value) || 0))) }))}
                        className="w-16 rounded-lg border border-gray-300 px-2 py-1.5 text-right text-sm text-gray-900 disabled:bg-gray-50 disabled:text-gray-500"
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-gray-700">{t('transactions.refund.amountLabel')}</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
                    placeholder={String(Math.round(sale.left))}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm text-gray-900"
                  />
                  <span className="mt-1 block text-xs text-gray-600">{t('transactions.refund.amountHint')}</span>
                </label>
              )}

              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-gray-700">{t('transactions.refund.reason')}</span>
                <textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t('transactions.refund.reasonPlaceholder')}
                  className="w-full resize-none rounded-lg border border-gray-300 px-3 py-2.5 text-sm text-gray-900 placeholder-gray-500"
                />
              </label>

              {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

              <div className="flex items-center justify-between gap-3 border-t border-gray-100 pt-3">
                <p className="text-sm text-gray-700">
                  {t('transactions.refund.total')} <strong className="text-gray-900">{formatCurrency(mode === 'items' ? estimate : amountValue)}</strong>
                </p>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
                  <Button variant="primary" onClick={send} disabled={!canSend || refund.isPending}>
                    {refund.isPending ? t('transactions.refund.sending') : t(direct ? 'transactions.refund.sendDirect' : 'transactions.refund.send')}
                  </Button>
                </div>
              </div>
              <p className="text-xs text-gray-600">{t(direct ? 'transactions.refund.directNote' : 'transactions.refund.approvalNote')}</p>
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  )
}
