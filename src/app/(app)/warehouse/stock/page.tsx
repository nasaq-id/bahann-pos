'use client'

import { useCallback, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, Minus, Package, Plus, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Banner } from '@/components/ui/Banner'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { FilterSelect } from '@/components/ui/FilterBar'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'
import { formatDateTime } from '@/lib/utils'
import { useSoleOutlet } from '@/hooks/useSoleOutlet'

type Mode = 'receive' | 'adjustment'

/**
 * Why stock is taken out by hand; the Indonesian value is what is kept on the stock movement (migration 075), the
 * label is translated. Like Square's adjustment reasons.
 */
const OUT_REASONS = [
  ['Rusak', 'damaged'],
  ['Hilang', 'lost'],
  ['Expired', 'expired'],
  ['Retur ke supplier', 'supplierReturn'],
  ['Koreksi hitung', 'countFix'],
  ['Pemakaian sendiri', 'ownUse'],
  ['Lainnya', 'other'],
] as const
const OTHER = 'Lainnya'
const QUICK_IN = [1, 5, 10, 12, 24]
const QUICK_OUT = [1, 2, 5]

const initials = (name: string) =>
  (name.match(/\p{L}[\p{L}\p{N}]*/gu) ?? [])
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('') || '?'

/**
 * Stock in or out by hand, as one action: what (goods in or taken out), which item, how many, why, and the level
 * before and after; items running low sit beside it with a button that starts goods in for them. Sales take stock
 * out on their own. The history is the Riwayat tab.
 */
export default function StockManagementPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [mode, setMode] = useState<Mode>('receive')
  const [outletId, setOutletId] = useState('')
  const [productId, setProductId] = useState('')
  const [search, setSearch] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [qty, setQty] = useState(0)
  const [reason, setReason] = useState('')
  const [otherReason, setOtherReason] = useState('')
  const [note, setNote] = useState('')
  const [saveError, setSaveError] = useState('')
  const formRef = useRef<HTMLDivElement>(null)
  const qtyRef = useRef<HTMLInputElement>(null)

  const { data: productsResponse, isLoading: productsLoading } = trpc.products.getAll.useQuery({ all: true })
  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const outlets = outletsResponse?.outlets ?? []
  const setOutlet = useCallback((id: string) => setOutletId(id), [])
  useSoleOutlet(outletsResponse?.outlets, outletId, setOutlet)

  // Only items that keep stock; services and menu items do not.
  const allProducts = productsResponse?.products ?? []
  const products = allProducts.filter((p) => p.stock_behavior === 'TRACKED' || !p.stock_behavior)
  const product = products.find((p) => p.id === productId)

  const { data: inventory } = trpc.stock.getInventoryList.useQuery({ outletId }, { enabled: !!outletId })
  const stockOf = (id: string) => {
    const row = inventory?.find((i) => i.id === id)
    return row ? (row.stockByOutlet.find((o) => o.outletId === outletId)?.stock ?? row.currentStock) : undefined
  }
  const {
    data: latest,
    isFetching: latestLoading,
    refetch: refetchLatest,
  } = trpc.stock.getLatest.useQuery({ productId, outletId }, { enabled: !!productId && !!outletId })
  const { data: lowStock, refetch: refetchLow } = trpc.dashboard.getLowStock.useQuery({ threshold: 10 })
  const { data: recent, refetch: refetchRecent } = trpc.stock.getMovements.useQuery({
    source: 'warehouse',
    limit: 5,
    ...(outletId ? { outletId } : {}),
  })
  const utils = trpc.useUtils()
  const record = trpc.stock.record.useMutation()

  const current = latest?.stockAkhir ?? stockOf(productId) ?? 0
  const delta = mode === 'receive' ? qty : -qty
  const after = current + delta
  const reasonText = mode === 'adjustment' ? (reason === OTHER ? otherReason.trim() : reason) : note.trim()

  const missing = !outletId
    ? t('stock.record.missing.outlet')
    : !product
      ? t('stock.record.missing.item')
      : qty <= 0
        ? t('stock.record.missing.qty')
        : mode === 'adjustment' && !reasonText
          ? t('stock.record.missing.reason')
          : after < 0
            ? t('stock.record.missing.short').replace('{n}', String(current))
            : null

  const matches = (() => {
    const q = search.trim().toLowerCase()
    const list = q
      ? products.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.sku.toLowerCase().includes(q) ||
            (p.barcode ?? '').toLowerCase() === q,
        )
      : products
    return list.slice(0, 8)
  })()

  const pick = (id: string) => {
    setProductId(id)
    setSearch('')
    setPickerOpen(false)
    setTimeout(() => {
      qtyRef.current?.focus()
      qtyRef.current?.select()
    }, 50)
  }

  /** From the low-stock list: goods in for that item at that outlet. */
  const restock = (id: string, outlet: string) => {
    setMode('receive')
    setOutletId(outlet)
    setReason('')
    pick(id)
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const submit = async () => {
    if (missing || !product) return
    setSaveError('')
    try {
      const res = await record.mutateAsync({
        productId,
        outletId,
        kind: mode,
        stockIn: mode === 'receive' ? qty : 0,
        stockOut: mode === 'adjustment' ? qty : 0,
        ...(reasonText ? { reason: reasonText } : {}),
      })
      showToast(
        t('stock.record.saved')
          .replace('{name}', product.name)
          .replace('{from}', String(res.previousStock))
          .replace('{to}', String(res.newStock)),
        'success',
      )
      setQty(0)
      setNote('')
      setReason('')
      setOtherReason('')
      refetchLatest()
      refetchLow()
      refetchRecent()
      utils.stock.getInventoryList.invalidate()
    } catch (err) {
      setSaveError(friendlyError(err, t('stock.record.failed')))
    }
  }

  const quick = mode === 'receive' ? QUICK_IN : QUICK_OUT
  const submitLabel = record.isPending
    ? t('stock.record.saving')
    : mode === 'receive'
      ? qty
        ? t('stock.record.submitIn').replace('{n}', String(qty))
        : t('stock.record.submitInEmpty')
      : qty
        ? t('stock.record.submitOut').replace('{n}', String(qty))
        : t('stock.record.submitOutEmpty')
  const field =
    'h-11 w-full rounded-lg border border-border bg-white px-4 text-sm text-fg placeholder:text-muted-soft focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/35'
  const label = 'mb-2 text-sm font-semibold text-fg'

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('stock.record.title')} subtitle={t('stock.record.subtitle')} />

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:gap-5">
        {/* The action */}
        <div ref={formRef} className="scroll-mt-4">
          <SectionCard>
            {/* What: goods in or taken out */}
            <div
              role="tablist"
              aria-label={t('stock.record.kind')}
              className="grid grid-cols-2 gap-1 rounded-full bg-surface-soft p-1"
            >
              {(
                [
                  ['receive', t('stock.record.receive'), ArrowDownToLine],
                  ['adjustment', t('stock.record.adjust'), ArrowUpFromLine],
                ] as const
              ).map(([m, text, Icon]) => (
                <button
                  key={m}
                  role="tab"
                  aria-selected={mode === m}
                  type="button"
                  onClick={() => {
                    setMode(m)
                    setQty(0)
                    setSaveError('')
                  }}
                  className={`flex h-11 items-center justify-center gap-2 rounded-full text-sm font-semibold transition-colors ${mode === m ? (m === 'receive' ? 'bg-primary text-white shadow-sm' : 'bg-warning text-white shadow-sm') : 'text-muted hover:text-fg'}`}
                >
                  <Icon className="h-4 w-4" aria-hidden /> {text}
                </button>
              ))}
            </div>

            <div className="mt-5 space-y-5">
              {saveError && (
                <Banner tone="danger" onDismiss={() => setSaveError('')}>
                  {saveError}
                </Banner>
              )}

              {outlets.length > 1 && (
                <div>
                  <p className={label}>{t('stock.record.outlet')}</p>
                  <FilterSelect
                    value={outletId}
                    onChange={setOutletId}
                    options={outlets.map((o) => ({ value: o.id, label: o.name }))}
                    placeholder={t('stock.record.missing.outlet')}
                  />
                </div>
              )}

              {/* Which item */}
              <div>
                <p className={label}>{t('stock.record.item')}</p>
                {product && !pickerOpen ? (
                  <div className="flex items-center gap-3 rounded-xl border border-primary/25 bg-primary-soft p-3">
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-white text-sm font-extrabold text-primary">
                      {initials(product.name)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-fg">{product.name}</p>
                      <p className="truncate text-xs text-muted">
                        {product.sku}
                        {product.category ? ` · ${product.category}` : ''}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setPickerOpen(true)
                        setSearch('')
                      }}
                    >
                      {t('stock.record.change')}
                    </Button>
                  </div>
                ) : (
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3.5 top-[22px] h-4 w-4 -translate-y-1/2 text-muted"
                      aria-hidden
                    />
                    <input
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value)
                        setPickerOpen(true)
                      }}
                      onFocus={() => setPickerOpen(true)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && matches.length > 0) {
                          e.preventDefault()
                          pick(matches[0].id)
                        }
                        if (e.key === 'Escape') setPickerOpen(false)
                      }}
                      placeholder={
                        productsLoading ? t('stock.record.loadingItems') : t('stock.record.searchPlaceholder')
                      }
                      aria-label={t('stock.record.searchLabel')}
                      className={`${field} bg-surface-soft pl-10 pr-10 focus:bg-white`}
                    />
                    {product && (
                      <button
                        type="button"
                        onClick={() => setPickerOpen(false)}
                        aria-label={t('stock.record.closeSearch')}
                        className="absolute right-2 top-[22px] flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted hover:bg-surface-muted"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                    {pickerOpen && (
                      <ul
                        role="listbox"
                        className="mt-2 max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-white"
                      >
                        {matches.length === 0 ? (
                          <li className="px-4 py-6 text-center text-sm text-muted">{t('stock.record.notFound')}</li>
                        ) : (
                          matches.map((p) => {
                            const s = stockOf(p.id)
                            return (
                              <li key={p.id}>
                                <button
                                  type="button"
                                  role="option"
                                  aria-selected={p.id === productId}
                                  onClick={() => pick(p.id)}
                                  className="btn-tile flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-primary-soft"
                                >
                                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-soft text-xs font-extrabold text-muted">
                                    {initials(p.name)}
                                  </span>
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-semibold text-fg">{p.name}</span>
                                    <span className="block truncate text-xs text-muted">{p.sku}</span>
                                  </span>
                                  {s !== undefined && (
                                    <span
                                      className={`shrink-0 text-xs font-semibold tabular-nums ${s <= 0 ? 'text-danger' : s <= 10 ? 'text-warning' : 'text-muted'}`}
                                    >
                                      {t('stock.record.stockOf').replace('{n}', String(s))}
                                    </span>
                                  )}
                                </button>
                              </li>
                            )
                          })
                        )}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              {/* How many */}
              <div>
                <p className={label}>{mode === 'receive' ? t('stock.record.qtyIn') : t('stock.record.qtyOut')}</p>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setQty((q) => Math.max(0, q - 1))}
                      aria-label={t('stock.record.minusOne')}
                      className="flex h-12 w-12 items-center justify-center rounded-lg border border-border-strong bg-white text-fg hover:border-muted-soft"
                    >
                      <Minus className="h-5 w-5" />
                    </button>
                    <input
                      ref={qtyRef}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={qty || ''}
                      placeholder="0"
                      aria-label={t('stock.record.qty')}
                      onChange={(e) => setQty(Math.max(0, parseInt(e.target.value) || 0))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          submit()
                        }
                      }}
                      className="h-12 w-24 rounded-lg border border-border-strong bg-white text-center text-xl font-bold tabular-nums text-fg focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/35"
                    />
                    <button
                      type="button"
                      onClick={() => setQty((q) => q + 1)}
                      aria-label={t('stock.record.plusOne')}
                      className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary text-white hover:bg-primary-hover"
                    >
                      <Plus className="h-5 w-5" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {quick.map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setQty((q) => q + n)}
                        className="h-10 min-w-11 rounded-full border border-border bg-white px-3 text-sm font-semibold text-fg hover:border-primary/40 hover:text-primary"
                      >
                        +{n}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Why */}
              {mode === 'adjustment' ? (
                <div>
                  <p className={label}>{t('stock.record.reason')}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {OUT_REASONS.map(([value, key]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setReason(value)}
                        aria-pressed={reason === value}
                        className={`h-10 rounded-full border px-3.5 text-sm font-medium transition-colors ${reason === value ? 'border-warning bg-warning text-white' : 'border-border bg-white text-fg hover:border-border-strong'}`}
                      >
                        {t(`stock.record.reasons.${key}`)}
                      </button>
                    ))}
                  </div>
                  {reason === OTHER && (
                    <input
                      value={otherReason}
                      onChange={(e) => setOtherReason(e.target.value)}
                      maxLength={200}
                      placeholder={t('stock.record.otherPlaceholder')}
                      aria-label={t('stock.record.otherLabel')}
                      className={`${field} mt-2`}
                    />
                  )}
                </div>
              ) : (
                <div>
                  <p className={label}>
                    {t('stock.record.note')}{' '}
                    <span className="font-normal text-muted">{t('stock.record.optional')}</span>
                  </p>
                  <input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={200}
                    placeholder={t('stock.record.notePlaceholder')}
                    aria-label={t('stock.record.note')}
                    className={field}
                  />
                </div>
              )}

              {/* Before and after, then the one button */}
              <div className="rounded-xl border border-border bg-surface-soft p-4">
                <div className="flex items-center justify-center gap-4 sm:gap-6">
                  <div className="text-center">
                    <p className="text-xs font-medium text-muted">{t('stock.record.now')}</p>
                    <p className="text-3xl font-bold tabular-nums text-fg">
                      {product && outletId ? (latestLoading && !latest ? '…' : current) : '–'}
                    </p>
                  </div>
                  <ArrowRight
                    className={`h-6 w-6 shrink-0 ${mode === 'receive' ? 'text-primary' : 'text-warning'}`}
                    aria-hidden
                  />
                  <div className="text-center">
                    <p className="text-xs font-medium text-muted">{t('stock.record.after')}</p>
                    <p
                      className={`text-3xl font-bold tabular-nums ${after < 0 ? 'text-danger' : mode === 'receive' ? 'text-primary' : 'text-warning'}`}
                    >
                      {product && outletId ? after : '–'}
                    </p>
                  </div>
                </div>
              </div>
              <div>
                <Button
                  type="button"
                  variant="primary"
                  size="xl"
                  fullWidth
                  onClick={submit}
                  disabled={!!missing}
                  loading={record.isPending}
                  className={`font-bold ${mode === 'adjustment' ? '!border-warning !bg-warning hover:!bg-warning/90' : ''}`}
                >
                  {submitLabel}
                </Button>
                {missing && <p className="mt-2 text-center text-xs text-muted">{missing}</p>}
              </div>
            </div>
          </SectionCard>
        </div>

        {/* Beside it: what is running low, and what was just recorded */}
        <div className="space-y-4">
          <SectionCard
            title={
              lowStock && lowStock.length > 0 ? `${t('stock.record.low')} (${lowStock.length})` : t('stock.record.low')
            }
          >
            {!lowStock ? (
              <div className="space-y-2" aria-label={t('common.loading')}>
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-10 animate-pulse rounded-lg bg-surface-soft" />
                ))}
              </div>
            ) : lowStock.length === 0 ? (
              <p className="text-sm text-muted">{t('stock.record.allGood')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {lowStock.slice(0, 8).map((s) => (
                  <li
                    key={`${s.productId}-${s.outletId}`}
                    className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-fg">{s.productName}</p>
                      <p className="truncate text-xs text-muted">
                        {s.productSku}
                        {outlets.length > 1 ? ` · ${s.outletName}` : ''}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${s.currentStock <= 0 ? 'bg-danger-bg text-danger' : 'bg-warning-bg text-warning'}`}
                    >
                      {s.currentStock <= 0
                        ? t('stock.record.out')
                        : t('stock.record.left').replace('{n}', String(s.currentStock))}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => restock(s.productId, s.outletId)}
                    >
                      {t('stock.record.fill')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          <SectionCard title={t('stock.record.recent')}>
            {!recent ? (
              <div className="space-y-2" aria-label={t('common.loading')}>
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-10 animate-pulse rounded-lg bg-surface-soft" />
                ))}
              </div>
            ) : recent.movements.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted">
                <Package className="h-4 w-4" aria-hidden /> {t('stock.record.noRecent')}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {recent.movements.map((m) => {
                  const isIn = m.movement_type === 'IN'
                  return (
                    <li key={m.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-fg">{m.product?.name ?? '–'}</p>
                        <p className="truncate text-xs text-muted">
                          {[
                            m.reference_type ? t(`movements.reference.${m.reference_type}`) : null,
                            m.reason,
                            formatDateTime(m.created_at),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 text-sm font-bold tabular-nums ${isIn ? 'text-primary' : 'text-warning'}`}
                      >
                        {isIn ? '+' : '−'}
                        {m.quantity}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </SectionCard>
        </div>
      </div>
    </div>
  )
}
