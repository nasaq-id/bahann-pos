'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import { friendlyError } from '@/lib/errors/friendlyError'

type Mode = 'items' | 'amount'

/**
 * Asks for a refund: chosen items (each back to stock or not) or an amount only. A manager approves it with
 * their PIN; the server works out the final amount (pos_refund_plan) and may refund a sale more than once.
 */
export function RefundModal({
  transactionId,
  onClose,
  onRequested,
}: {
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
    .map((i) => ({ itemId: i.id, quantity: quantities[i.id], restock: i.tracked ? (restock[i.id] ?? true) : false }))
  const estimate = Math.min(
    sale?.left ?? 0,
    (sale?.items ?? []).reduce((sum, i) => sum + (quantities[i.id] ?? 0) * i.unitAmount, 0),
  )
  const amountValue = Number(amount.replace(/\D/g, '')) || 0
  const canSend = reason.trim().length >= 10 && (mode === 'items' ? lines.length > 0 : amountValue > 0)

  const send = async () => {
    setError('')
    if (reason.trim().length < 10) {
      setError(t('transactions.refund.reasonShort'))
      return
    }
    try {
      const out = await refund.mutateAsync(
        mode === 'items' ? { transactionId, reason, lines } : { transactionId, reason, refundAmount: amountValue },
      )
      onRequested(out.applied)
    } catch (err) {
      setError(friendlyError(err, t('transactions.refund.failed')))
    }
  }

  const field =
    'w-full rounded-lg border border-border bg-white px-3 py-2.5 text-sm text-fg placeholder:text-muted-soft focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/35'

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('transactions.refund.title')}
      size="lg"
      footer={
        sale ? (
          <ModalFooter
            left={
              <>
                {t('transactions.refund.total')}{' '}
                <strong className="tabular-nums text-fg">
                  {formatCurrency(mode === 'items' ? estimate : amountValue)}
                </strong>
              </>
            }
          >
            <Button variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" onClick={send} disabled={!canSend} loading={refund.isPending}>
              {refund.isPending
                ? t('transactions.refund.sending')
                : t(direct ? 'transactions.refund.sendDirect' : 'transactions.refund.send')}
            </Button>
          </ModalFooter>
        ) : undefined
      }
    >
      {isLoading || !sale ? (
        <p className="text-sm text-muted">{t('common.loading')}</p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
            <span className="font-mono text-xs text-muted">{sale.number}</span>
            <span className="text-muted">
              {t('transactions.refund.left')}{' '}
              <strong className="tabular-nums text-fg">{formatCurrency(sale.left)}</strong>
              {sale.refunded > 0 && (
                <span>
                  {' '}
                  · {t('transactions.refund.already')} {formatCurrency(sale.refunded)}
                </span>
              )}
            </span>
          </div>

          <SegmentedControl<Mode>
            label={t('transactions.refund.mode')}
            value={mode}
            onChange={setMode}
            className="w-full [&>button]:flex-1 [&>button]:justify-center"
            options={(['items', 'amount'] as const).map((m) => ({
              value: m,
              label: t(`transactions.refund.mode.${m}`),
            }))}
          />

          {mode === 'items' ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {sale.items.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg">{item.name}</p>
                    <p className="text-xs text-muted">
                      {formatCurrency(item.unitAmount)} ·{' '}
                      {t('transactions.refund.itemLeft')
                        .replace('{left}', String(item.left))
                        .replace('{sold}', String(item.sold))}
                    </p>
                  </div>
                  {item.tracked && (
                    <label className="flex min-h-10 items-center gap-1.5 text-xs text-muted">
                      <input
                        type="checkbox"
                        checked={restock[item.id] ?? true}
                        onChange={(e) => setRestock((r) => ({ ...r, [item.id]: e.target.checked }))}
                        disabled={item.left === 0}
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
                    onChange={(e) =>
                      setQuantities((q) => ({
                        ...q,
                        [item.id]: Math.max(0, Math.min(item.left, Math.floor(Number(e.target.value) || 0))),
                      }))
                    }
                    className="h-10 w-16 rounded-lg border border-border px-2 text-right text-sm text-fg focus:border-primary focus:outline-none disabled:bg-surface-soft disabled:text-muted"
                  />
                </li>
              ))}
            </ul>
          ) : (
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold text-muted">
                {t('transactions.refund.amountLabel')}
              </span>
              <input
                type="text"
                inputMode="numeric"
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))}
                placeholder={String(Math.round(sale.left))}
                className={field}
              />
              <span className="mt-1 block text-xs text-muted">{t('transactions.refund.amountHint')}</span>
            </label>
          )}

          <label className="block">
            <span className="mb-1.5 block text-xs font-semibold text-muted">{t('transactions.refund.reason')}</span>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('transactions.refund.reasonPlaceholder')}
              className={`${field} resize-none`}
            />
          </label>

          {error && <Banner tone="danger">{error}</Banner>}

          <p className="text-xs text-muted">
            {t(direct ? 'transactions.refund.directNote' : 'transactions.refund.approvalNote')}
          </p>
        </div>
      )}
    </Modal>
  )
}
