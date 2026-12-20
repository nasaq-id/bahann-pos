'use client'

import { useEffect, useId, useState } from 'react'
import { Minus, Plus, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import { friendlyError } from '@/lib/errors/friendlyError'

type PayMethod = 'cash' | 'card' | 'transfer' | 'ewallet'
const PAY_METHODS: PayMethod[] = ['cash', 'card', 'transfer', 'ewallet']
const REASONS = ['wrongItem', 'defective', 'otherVariant'] as const

interface NewItem {
  productId: string
  name: string
  price: number
  quantity: number
}

export interface ExchangeOutcome {
  status: 'done' | 'pending'
  newNumber?: string
  /** The new sale an exchange made, to show its receipt. */
  newSaleId?: string
  difference: number
  change?: number
}

/**
 * Exchanges items of a paid sale for others (Square / Shopify POS style, migration 069): pick what comes back
 * (to stock or not), add what the customer takes, and settle only the difference. The server prices both sides;
 * when money would go back to the customer the request waits for a manager's PIN.
 */
export function ExchangeModal({
  transactionId,
  onClose,
  onDone,
}: {
  transactionId: string
  onClose: () => void
  onDone: (outcome: ExchangeOutcome) => void
}) {
  const { t } = useLanguage()
  const { data: sale, isLoading } = trpc.transactions.refundable.useQuery({ id: transactionId })
  const exchange = trpc.transactions.exchange.useMutation()
  const { data: actions } = trpc.transactions.myActions.useQuery()
  const direct = actions?.approvalRequired === false
  // Made once, so a retry after a dropped connection returns the same exchange instead of making a second one.
  const [number] = useState(
    () => `EXC-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
  )
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [restock, setRestock] = useState<Record<string, boolean>>({})
  const [newItems, setNewItems] = useState<NewItem[]>([])
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [method, setMethod] = useState<PayMethod>('cash')
  const [tendered, setTendered] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const reasonId = useId()

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])
  const results = trpc.products.getAll.useQuery({ search: term, limit: 8 }, { enabled: term.length >= 2 })

  const returnLines = (sale?.items ?? [])
    .filter((i) => (quantities[i.id] ?? 0) > 0)
    .map((i) => ({ itemId: i.id, quantity: quantities[i.id], restock: i.tracked ? (restock[i.id] ?? true) : false }))
  const items = newItems.map((i) => ({ productId: i.productId, quantity: i.quantity }))
  const ready = returnLines.length > 0 && items.length > 0
  const preview = trpc.transactions.exchangePreview.useQuery(
    { transactionId, returnLines, newItems: items },
    { enabled: ready, placeholderData: (previous) => previous },
  )
  const plan = ready ? preview.data : undefined
  const difference = plan?.difference ?? 0
  const tenderedValue = Number(tendered.replace(/\D/g, '')) || 0
  const paid = method === 'cash' && tendered ? tenderedValue : difference
  const change = difference > 0 && method === 'cash' ? Math.max(0, paid - difference) : 0
  const canSend =
    !!plan &&
    !preview.isFetching &&
    reason.trim().length >= 10 &&
    (difference <= 0 || method !== 'cash' || !tendered || tenderedValue >= difference)

  const add = (p: { id: string; name: string; price?: number | null }) => {
    setNewItems((list) =>
      list.some((i) => i.productId === p.id)
        ? list.map((i) => (i.productId === p.id ? { ...i, quantity: i.quantity + 1 } : i))
        : [...list, { productId: p.id, name: p.name, price: p.price ?? 0, quantity: 1 }],
    )
    setSearch('')
    setTerm('')
  }
  const setQty = (productId: string, quantity: number) =>
    setNewItems((list) =>
      list.flatMap((i) => (i.productId !== productId ? [i] : quantity > 0 ? [{ ...i, quantity }] : [])),
    )

  const send = async () => {
    setError('')
    if (reason.trim().length < 10) {
      setError(t('transactions.refund.reasonShort'))
      return
    }
    try {
      const out = await exchange.mutateAsync({
        transactionId,
        number,
        returnLines,
        newItems: items,
        reason: reason.trim(),
        ...(difference > 0
          ? { paymentMethod: method, tendered: method === 'cash' && tendered ? tenderedValue : undefined }
          : {}),
      })
      onDone(
        out.status === 'done'
          ? {
              status: 'done',
              newNumber: out.result.newNumber,
              newSaleId: out.result.newSaleId,
              difference: out.result.difference,
              change: out.result.change,
            }
          : { status: 'pending', difference: out.plan.difference },
      )
    } catch (err) {
      setError(friendlyError(err, t('transactions.exchange.failed')))
    }
  }

  const field =
    'rounded-lg border border-border bg-white py-2.5 text-sm text-fg placeholder:text-muted-soft focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/35'

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('transactions.exchange.title')}
      size="lg"
      footer={
        sale ? (
          <ModalFooter>
            <Button variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" onClick={send} disabled={!canSend} loading={exchange.isPending}>
              {exchange.isPending
                ? t('transactions.refund.sending')
                : difference < 0 && !direct
                  ? t('transactions.refund.send')
                  : t('transactions.exchange.confirm')}
            </Button>
          </ModalFooter>
        ) : undefined
      }
    >
      {isLoading || !sale ? (
        <p className="text-sm text-muted">{t('common.loading')}</p>
      ) : (
        <div className="space-y-4">
          <p className="font-mono text-xs text-muted">{sale.number}</p>

          <section aria-label={t('transactions.exchange.returnTitle')}>
            <h3 className="mb-1.5 text-xs font-semibold text-muted">1. {t('transactions.exchange.returnTitle')}</h3>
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
                    aria-label={t('transactions.exchange.returnQuantityOf').replace('{name}', item.name)}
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
          </section>

          <section aria-label={t('transactions.exchange.newTitle')}>
            <h3 className="mb-1.5 text-xs font-semibold text-muted">2. {t('transactions.exchange.newTitle')}</h3>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('transactions.exchange.searchPlaceholder')}
                aria-label={t('transactions.exchange.searchPlaceholder')}
                className={`${field} w-full pl-9 pr-3`}
              />
            </div>
            {term.length >= 2 && (
              <ul className="mt-1 divide-y divide-border rounded-lg border border-border">
                {(results.data?.products ?? []).map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => add(p)}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-surface-soft"
                    >
                      <span className="min-w-0 truncate text-fg">
                        {p.name} <span className="text-xs text-muted">{p.sku}</span>
                      </span>
                      <span className="shrink-0 text-muted">{formatCurrency(p.price ?? 0)}</span>
                    </button>
                  </li>
                ))}
                {results.data && results.data.products.length === 0 && (
                  <li className="px-3 py-2 text-sm text-muted">{t('transactions.exchange.noResults')}</li>
                )}
              </ul>
            )}
            {newItems.length > 0 && (
              <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
                {newItems.map((i) => (
                  <li key={i.productId} className="flex items-center gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-fg">{i.name}</p>
                      <p className="text-xs text-muted">{formatCurrency(i.price)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQty(i.productId, i.quantity - 1)}
                      aria-label={t('transactions.exchange.less').replace('{name}', i.name)}
                      className="flex h-10 w-10 items-center justify-center rounded-lg border border-border text-muted hover:bg-surface-soft"
                    >
                      {i.quantity === 1 ? <Trash2 className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                    </button>
                    <span className="w-6 text-center text-sm text-fg">{i.quantity}</span>
                    <button
                      type="button"
                      onClick={() => setQty(i.productId, i.quantity + 1)}
                      aria-label={t('transactions.exchange.more').replace('{name}', i.name)}
                      className="flex h-10 w-10 items-center justify-center rounded-lg border border-border text-muted hover:bg-surface-soft"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {ready && (
            <section
              aria-live="polite"
              className="space-y-2 rounded-lg border border-border bg-surface-soft p-3 text-sm"
            >
              {!plan ? (
                <p className="text-muted">
                  {preview.error
                    ? friendlyError(preview.error, t('transactions.exchange.failed'))
                    : t('common.loading')}
                </p>
              ) : (
                <>
                  <div className="flex justify-between text-muted">
                    <span>{t('transactions.exchange.returned')}</span>
                    <span>{formatCurrency(plan.returned)}</span>
                  </div>
                  <div className="flex justify-between text-muted">
                    <span>{t('transactions.exchange.newTotal')}</span>
                    <span>{formatCurrency(plan.newTotal)}</span>
                  </div>
                  <div className="flex justify-between border-t border-border pt-2 font-semibold text-fg">
                    <span>
                      {difference > 0
                        ? t('transactions.exchange.customerPays')
                        : difference < 0
                          ? t('transactions.exchange.giveBack')
                          : t('transactions.exchange.even')}
                    </span>
                    <span>{formatCurrency(Math.abs(difference))}</span>
                  </div>
                  {difference > 0 && (
                    <div className="space-y-2 pt-1">
                      <div
                        role="radiogroup"
                        aria-label={t('transactions.exchange.method')}
                        className="grid grid-cols-4 gap-1 rounded-lg border border-border bg-white p-1"
                      >
                        {PAY_METHODS.map((m) => (
                          <button
                            key={m}
                            type="button"
                            role="radio"
                            aria-checked={method === m}
                            onClick={() => setMethod(m)}
                            className={`min-h-9 rounded-lg px-2 py-1.5 text-xs font-medium ${method === m ? 'bg-primary text-white' : 'text-muted hover:bg-surface-soft'}`}
                          >
                            {t(`transactions.exchange.method.${m}`)}
                          </button>
                        ))}
                      </div>
                      {method === 'cash' && (
                        <label className="flex items-center justify-between gap-3">
                          <span className="text-xs font-semibold text-muted">
                            {t('transactions.exchange.tendered')}
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={tendered}
                            placeholder={String(Math.round(difference))}
                            onChange={(e) => setTendered(e.target.value.replace(/\D/g, ''))}
                            className={`${field} w-36 px-3 text-right`}
                          />
                        </label>
                      )}
                      {change > 0 && (
                        <div className="flex justify-between text-muted">
                          <span>{t('transactions.exchange.change')}</span>
                          <span>{formatCurrency(change)}</span>
                        </div>
                      )}
                    </div>
                  )}
                  {difference < 0 && (
                    <p className="text-xs text-muted">
                      {t(direct ? 'transactions.exchange.directNote' : 'transactions.exchange.approvalNote')}
                    </p>
                  )}
                </>
              )}
            </section>
          )}

          <div>
            <label htmlFor={reasonId} className="mb-1.5 block text-xs font-semibold text-muted">
              {t('transactions.refund.reason')}
            </label>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReason(t(`transactions.exchange.reason.${r}`))}
                  className="min-h-9 rounded-full border border-border bg-white px-3 py-1 text-xs text-muted hover:bg-surface-soft"
                >
                  {t(`transactions.exchange.reason.${r}`)}
                </button>
              ))}
            </div>
            <textarea
              id={reasonId}
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('transactions.exchange.reasonPlaceholder')}
              className={`${field} w-full resize-none px-3`}
            />
          </div>

          {error && <Banner tone="danger">{error}</Banner>}
        </div>
      )}
    </Modal>
  )
}
