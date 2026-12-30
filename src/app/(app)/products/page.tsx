'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { Banner } from '@/components/ui/Banner'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { BulkImportModal } from '@/components/products/BulkImportModal'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { BUSINESS_TYPE_DEFAULTS } from '@/domain/entities/BusinessProfile'
import type { Product } from '@/types'
import {
  Package,
  Tag,
  Trash2,
  Upload,
  Pencil,
  Plus,
  Barcode,
  ScanBarcode,
  Printer,
  X,
  ChefHat,
  ChevronDown,
  Wrench,
  Boxes,
  Image as ImageIcon,
  FileSpreadsheet,
  ScanLine,
  PackageX,
  TrendingDown,
  BadgeDollarSign,
  Coins,
} from 'lucide-react'
import { BarcodeScanner } from '@/components/barcode/BarcodeScanner'
import { useBarcodeWedge } from '@/hooks/useBarcodeWedge'
import { LABEL_SELECTION_KEY } from '@/lib/labels/sheets'
import { CATALOG_KIND_LABEL, CATALOG_TEMPLATE_HEADER, type ImportKind } from '@/lib/products/catalogImport'
import { FilterRow, FilterSearch, FilterSelect } from '@/components/ui/FilterBar'
import { StatCard } from '@/components/ui/StatCard'
import {
  LOW_STOCK_BELOW,
  applyCatalogFilter,
  catalogStats,
  type CatalogFilter,
  type CatalogItem,
} from '@/lib/products/catalogStats'
import { friendlyError } from '@/lib/errors/friendlyError'
import { businessDate } from '@/lib/business/timezone'
import { PRICE_REASON_MAX, priceChangeNeedsReason } from '@/domain/catalog/priceChange'

const fmtCurrency = (amount: number | null) =>
  amount
    ? new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(amount)
    : '—'

// ─── Pricing Tier Row ─────────────────────────────────────────────────────────
interface PricingTierData {
  minQuantity: number
  pricePerUnit: number
}

function PricingTierBuilder({
  tiers,
  onChange,
}: {
  tiers: PricingTierData[]
  onChange: (tiers: PricingTierData[]) => void
}) {
  const { t } = useLanguage()
  const addTier = () =>
    onChange([
      ...tiers,
      { minQuantity: tiers.length > 0 ? Math.max(...tiers.map((t) => t.minQuantity)) + 10 : 1, pricePerUnit: 0 },
    ])
  const removeTier = (idx: number) => onChange(tiers.filter((_, i) => i !== idx))
  const updateTier = (idx: number, field: keyof PricingTierData, value: number) => {
    const updated = [...tiers]
    updated[idx] = { ...updated[idx], [field]: value }
    onChange(updated)
  }

  return (
    <div className="space-y-2 rounded-xl border border-border bg-surface-soft p-3">
      <p className="text-sm font-semibold text-muted">{t('products.form.tiers')}</p>
      {tiers.map((tier, idx) => (
        <div key={idx} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Input
              label={t('products.form.tierMinQty')}
              type="number"
              min="1"
              value={tier.minQuantity}
              onChange={(e) => updateTier(idx, 'minQuantity', parseInt(e.target.value) || 1)}
              fullWidth
            />
          </div>
          <div className="min-w-0 flex-1">
            <Input
              label={t('products.form.tierPrice')}
              type="number"
              min="0"
              step="1"
              value={tier.pricePerUnit}
              onChange={(e) => updateTier(idx, 'pricePerUnit', parseInt(e.target.value) || 0)}
              fullWidth
            />
          </div>
          <button
            type="button"
            onClick={() => removeTier(idx)}
            aria-label={t('products.form.removeTier')}
            className="flex h-11 w-11 shrink-0 items-center justify-center text-muted-soft transition-colors hover:bg-danger-bg hover:text-danger"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={addTier}
        className="inline-flex items-center gap-1 px-1 py-1 text-sm font-semibold text-primary hover:underline"
      >
        <Plus className="h-4 w-4" /> {t('products.form.addTier')}
      </button>
    </div>
  )
}

// ─── Product Form Modal ───────────────────────────────────────────────────────
const ITEM_TYPE_OPTIONS = [
  { value: 'PRODUCT', icon: Package },
  { value: 'MENU', icon: ChefHat },
  { value: 'SERVICE', icon: Wrench },
  { value: 'PACKAGE', icon: Boxes },
] as const
const STOCK_OPTIONS = ['TRACKED', 'UNTRACKED', 'CONSUMED'] as const
const PRICING_OPTIONS = ['FIXED', 'TIERED', 'TIME_BASED'] as const

// The combinations the server refuses (ItemFactory.validateCombo), so the form never offers them.
const stockAllowed = (type: string, stock: string) =>
  !(type === 'SERVICE' && stock === 'TRACKED') && !((type === 'PRODUCT' || type === 'PACKAGE') && stock === 'CONSUMED')
const pricingAllowed = (type: string, model: string) =>
  !(type === 'SERVICE' && model === 'TIERED') && !(type === 'MENU' && model === 'TIME_BASED')

function FormSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 border-t border-border pt-5 first:border-t-0 first:pt-0">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {children}
    </section>
  )
}

/** A choice shown as cards (item type, stock): the options and what they mean are visible at once. */
function OptionCards({
  label,
  columns,
  options,
  value,
  onChange,
}: {
  label: string
  columns: string
  options: {
    value: string
    title: string
    body: string
    icon?: React.ComponentType<{ className?: string }>
    disabled?: boolean
  }[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`radio-cards grid gap-2 ${columns}`}>
      {options.map(({ value: v, title, body, icon: Icon, disabled }) => {
        const on = value === v
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(v)}
            className={`radio-card flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              on
                ? 'border-primary bg-primary-soft ring-1 ring-primary'
                : 'border-border bg-white hover:border-border-strong'
            }`}
          >
            {Icon && <Icon className={`mb-1 h-5 w-5 ${on ? 'text-primary' : 'text-muted'}`} />}
            <span className="text-sm font-semibold text-fg">{title}</span>
            <span className="text-xs leading-snug text-muted">{body}</span>
          </button>
        )
      })}
    </div>
  )
}

function ProductFormModal({
  product,
  defaultItemType,
  defaultStockBehavior,
  onClose,
  onSuccess,
}: {
  product: Product | null
  defaultItemType: string
  defaultStockBehavior: string
  onClose: () => void
  onSuccess: () => void
}) {
  const [formData, setFormData] = useState({
    sku: product?.sku || '',
    barcode: product?.barcode || '',
    name: product?.name || '',
    category: product?.category || '',
    price: product?.price || ('' as string | number),
    costPrice: (product as any)?.cost_price ?? ('' as string | number),
    itemType: (product as any)?.item_type || defaultItemType,
    stockBehavior: (product as any)?.stock_behavior || defaultStockBehavior,
    pricingModel: (product as any)?.pricing_model || 'FIXED',
    durationMinutes: (product as any)?.duration_minutes || ('' as string | number),
    imageUrl: (product as any)?.image_url || (product as any)?.imageUrl || '',
  })
  const [pricingTiers, setPricingTiers] = useState<PricingTierData[]>(
    (() => {
      const raw = (product as any)?.pricing_tiers
      if (!raw) return []
      return typeof raw === 'string' ? JSON.parse(raw) : raw
    })(),
  )
  const { showToast } = useToast()
  const { t } = useLanguage()
  const createProduct = trpc.products.create.useMutation()
  const updateProduct = trpc.products.update.useMutation()
  const generateCode = trpc.products.generateCode.useMutation()
  const isPending = createProduct.isPending || updateProduct.isPending
  const [formError, setFormError] = useState('')
  const [priceReason, setPriceReason] = useState('')
  const [priceReasonError, setPriceReasonError] = useState('')
  // Changing a selling price or cost already set needs a reason, kept in the price history (migration 087).
  const needsPriceReason =
    !!product &&
    priceChangeNeedsReason(
      { price: product.price, cost: (product as { cost_price?: number | null }).cost_price ?? null },
      {
        price: formData.price ? parseFloat(formData.price.toString()) : null,
        cost: formData.costPrice === '' ? null : parseFloat(formData.costPrice.toString()),
      },
    )

  // Fills SKU or barcode with a generated code (category prefix / in-store EAN-13).
  const autoFill = async (kind: 'sku' | 'barcode') => {
    try {
      const { code } = await generateCode.mutateAsync({ kind, category: formData.category || undefined })
      setFormData((prev) => ({ ...prev, [kind]: code }))
    } catch (err) {
      showToast(friendlyError(err, t('products.codes.failed')), 'error')
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError('')
    try {
      const data: Record<string, unknown> = {
        sku: formData.sku,
        barcode: formData.barcode || undefined,
        name: formData.name,
        category: formData.category || undefined,
        price: formData.price ? parseFloat(formData.price.toString()) : undefined,
        // Empty clears the cost; 0 is a valid cost (e.g. a pure service).
        costPrice: formData.costPrice === '' ? null : parseFloat(formData.costPrice.toString()),
        itemType: formData.itemType,
        stockBehavior: formData.stockBehavior,
        pricingModel: formData.pricingModel,
        imageUrl: formData.imageUrl || undefined,
        image_url: formData.imageUrl || undefined,
      }

      if (formData.pricingModel === 'TIERED') {
        data.pricingTiers = pricingTiers.length > 0 ? pricingTiers : undefined
      }
      if (formData.pricingModel === 'TIME_BASED' && formData.durationMinutes) {
        data.durationMinutes = parseInt(formData.durationMinutes.toString())
      }

      if (product) {
        if (needsPriceReason && !priceReason.trim()) {
          setPriceReasonError(t('products.form.priceReasonRequired'))
          document.querySelector<HTMLInputElement>('[data-testid="product-price-reason"]')?.focus()
          return
        }
        if (needsPriceReason) data.priceReason = priceReason.trim()
        await updateProduct.mutateAsync({ id: product.id, ...data } as any)
        showToast(t('products.form.updated'), 'success')
      } else {
        await createProduct.mutateAsync(data as any)
        showToast(t('products.form.created'), 'success')
      }
      onSuccess()
    } catch (err) {
      setFormError(friendlyError(err, t('products.form.failed')))
    }
  }

  const f = (key: keyof typeof formData) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setFormData((prev) => ({ ...prev, [key]: e.target.value }))

  // A new type keeps the stock and pricing it had when they are allowed for it; otherwise its usual ones
  // (services and menus are not counted, goods and packages are).
  const setItemType = (type: string) => {
    setFormData((prev) => ({
      ...prev,
      itemType: type,
      stockBehavior:
        type === 'SERVICE' || type === 'MENU'
          ? 'UNTRACKED'
          : stockAllowed(type, prev.stockBehavior)
            ? prev.stockBehavior
            : 'TRACKED',
      pricingModel: pricingAllowed(type, prev.pricingModel) ? prev.pricingModel : 'FIXED',
    }))
  }

  const marginNote = (() => {
    const price = Number(formData.price)
    const cost = Number(formData.costPrice)
    if (formData.costPrice === '' || !price) return t('products.costPriceHint')
    const margin = ((price - cost) / price) * 100
    return `${t('products.margin')}: Rp ${new Intl.NumberFormat('id-ID').format(price - cost)} (${margin.toFixed(1)}%)`
  })()

  // SKU and barcode: "Buat otomatis" sits next to the label, so the field keeps the full width.
  const codeField = (kind: 'sku' | 'barcode', label: string, placeholder: string, required?: boolean) => (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <label htmlFor={`product-${kind}`} className="text-sm font-semibold text-muted">
          {label}
        </label>
        <button
          type="button"
          onClick={() => {
            autoFill(kind)
            if (kind === 'barcode') setScanned(false)
          }}
          disabled={generateCode.isPending}
          className="px-1 text-xs font-semibold text-primary hover:underline disabled:opacity-50"
        >
          {t('products.form.autoCode')}
        </button>
      </div>
      {kind === 'barcode' ? (
        <>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <Input
                id="product-barcode"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={formData.barcode}
                onChange={(e) => {
                  setScanned(false)
                  f('barcode')(e)
                }}
                // Enter after typing a code by hand stays in the field instead of saving the product.
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault()
                }}
                placeholder={placeholder}
                fullWidth
                aria-describedby="product-barcode-hint"
                data-testid="product-barcode"
              />
            </div>
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="!h-11 !w-11 md:!h-10 md:!w-10"
              onClick={() => setCameraOpen(true)}
              aria-label={t('products.form.barcodeCamera')}
              title={t('products.form.barcodeCamera')}
            >
              <ScanLine className="h-4 w-4" aria-hidden />
            </Button>
          </div>
          <p
            id="product-barcode-hint"
            aria-live="polite"
            className={`mt-1 text-xs ${scanned ? 'font-semibold text-success' : 'text-muted'}`}
          >
            {scanned ? t('products.form.barcodeScanned') : t('products.form.barcodeHint')}
          </p>
        </>
      ) : (
        <Input
          id={`product-${kind}`}
          type="text"
          value={formData[kind] as string}
          onChange={f(kind)}
          placeholder={placeholder}
          fullWidth
          required={required}
        />
      )}
    </div>
  )

  // Barcode: typed by hand, or scanned. A USB scanner types the code and Enter wherever the cursor is; while this
  // form is open the code goes to the barcode field (the field it landed in gets its text back), and the scanner's
  // Enter does not save the form. On a phone the camera button reads it.
  const [scanned, setScanned] = useState(false)
  const [cameraOpen, setCameraOpen] = useState(false)
  const fillBarcode = (code: string) => {
    setFormData((prev) => ({ ...prev, barcode: code.trim() }))
    setScanned(true)
    setCameraOpen(false)
  }
  useBarcodeWedge(fillBarcode, !cameraOpen, { inFields: true })

  const close = () => {
    if (!isPending) onClose()
  }

  return (
    <Modal
      isOpen
      onClose={close}
      title={product ? t('products.form.titleEdit') : t('products.form.titleNew')}
      description={t('products.form.subtitle')}
      size="xl"
      closeOnBackdropClick={false}
      footer={
        <ModalFooter>
          <Button type="button" variant="outline" onClick={close} disabled={isPending}>
            {t('products.form.cancel')}
          </Button>
          <Button type="submit" form="product-form" variant="primary" loading={isPending}>
            {isPending ? t('products.form.saving') : product ? t('products.form.update') : t('products.form.save')}
          </Button>
        </ModalFooter>
      }
    >
      {cameraOpen && <BarcodeScanner onScan={fillBarcode} onClose={() => setCameraOpen(false)} />}
      <form id="product-form" onSubmit={handleSubmit} data-testid="product-form">
        <div className="space-y-5">
          {formError && <Banner tone="danger">{formError}</Banner>}
          <FormSection title={t('products.form.type')}>
            <OptionCards
              label={t('products.form.type')}
              columns="grid-cols-2 sm:grid-cols-4"
              value={formData.itemType}
              onChange={setItemType}
              options={ITEM_TYPE_OPTIONS.map(({ value, icon }) => ({
                value,
                icon,
                title: t(`products.form.type.${value}`),
                body: t(`products.form.type.${value}.body`),
              }))}
            />
          </FormSection>

          <FormSection title={t('products.form.identity')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Input
                  label={t('products.form.name')}
                  type="text"
                  value={formData.name}
                  onChange={f('name')}
                  placeholder="Oli Yamalube 0.8L"
                  fullWidth
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <Input
                  label={t('products.form.category')}
                  type="text"
                  value={formData.category}
                  onChange={f('category')}
                  placeholder="Oli"
                  fullWidth
                />
              </div>
              {codeField('sku', 'SKU *', 'OLI-001', true)}
              {codeField('barcode', 'Barcode', '8991234567890')}
            </div>
          </FormSection>

          <FormSection title={t('products.form.pricing')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                label={t('products.form.price')}
                type="number"
                step="1"
                min="0"
                value={formData.price as number}
                onChange={f('price')}
                placeholder="50000"
                fullWidth
              />
              <Input
                label={t('products.costPrice')}
                type="number"
                step="1"
                min="0"
                value={formData.costPrice as number}
                onChange={f('costPrice')}
                placeholder="38000"
                fullWidth
              />
              <p className="-mt-1 text-xs text-muted sm:col-span-2">{marginNote}</p>
              {needsPriceReason && (
                <div className="sm:col-span-2">
                  <Input
                    label={`${t('products.form.priceReason')} *`}
                    value={priceReason}
                    onChange={(e) => {
                      setPriceReason(e.target.value)
                      setPriceReasonError('')
                    }}
                    error={priceReasonError || undefined}
                    placeholder={t('products.form.priceReasonPlaceholder')}
                    maxLength={PRICE_REASON_MAX}
                    data-testid="product-price-reason"
                    fullWidth
                  />
                </div>
              )}
              <div className="sm:col-span-2">
                <label htmlFor="product-pricing-model" className="mb-2 block text-sm font-semibold text-muted">
                  {t('products.form.model')}
                </label>
                <div className="relative">
                  <select
                    id="product-pricing-model"
                    value={formData.pricingModel}
                    onChange={f('pricingModel')}
                    className="input-mobile w-full appearance-none border border-border bg-white pr-11 text-fg transition-all focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/35"
                  >
                    {PRICING_OPTIONS.map((m) => (
                      <option key={m} value={m} disabled={!pricingAllowed(formData.itemType, m)}>
                        {t(`products.form.model.${m}`)}
                        {pricingAllowed(formData.itemType, m) ? '' : ` (${t('products.form.notAllowed')})`}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                </div>
              </div>
              {formData.pricingModel === 'TIERED' && (
                <div className="sm:col-span-2">
                  <PricingTierBuilder tiers={pricingTiers} onChange={setPricingTiers} />
                </div>
              )}
              {formData.pricingModel === 'TIME_BASED' && (
                <Input
                  label={t('products.form.duration')}
                  type="number"
                  step="1"
                  min="1"
                  value={formData.durationMinutes as number}
                  onChange={f('durationMinutes')}
                  placeholder="60"
                  fullWidth
                />
              )}
            </div>
          </FormSection>

          <FormSection title={t('products.form.stock')}>
            <OptionCards
              label={t('products.form.stock')}
              columns="grid-cols-1 sm:grid-cols-3"
              value={formData.stockBehavior}
              onChange={(v) => setFormData((prev) => ({ ...prev, stockBehavior: v }))}
              options={STOCK_OPTIONS.map((sb) => {
                const allowed = stockAllowed(formData.itemType, sb)
                return {
                  value: sb,
                  title: t(`products.form.stock.${sb}`),
                  body: allowed ? t(`products.form.stock.${sb}.body`) : t('products.form.notAllowed'),
                  disabled: !allowed,
                }
              })}
            />
          </FormSection>

          <FormSection title={t('products.form.image')}>
            <div className="flex items-start gap-3">
              <div className="flex h-[72px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-soft text-muted-soft">
                {formData.imageUrl ? (
                  <img
                    src={formData.imageUrl}
                    alt=""
                    className="h-full w-full object-cover"
                    onError={(e) => {
                      ;(e.target as HTMLElement).style.display = 'none'
                    }}
                  />
                ) : (
                  <ImageIcon className="h-6 w-6" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <Input
                  label={t('products.form.imageUrl')}
                  type="url"
                  value={formData.imageUrl}
                  onChange={f('imageUrl')}
                  placeholder="https://res.cloudinary.com/…/oli.jpg"
                  fullWidth
                />
                <p className="mt-1 text-xs text-muted">{t('products.form.imageHint')}</p>
              </div>
            </div>
          </FormSection>
        </div>
      </form>
    </Modal>
  )
}

// ─── Batch Update Category Modal ─────────────────────────────────────────────
function BatchUpdateCategoryModal({
  selectedCount,
  onClose,
  onSuccess,
  productIds,
  categories,
}: {
  selectedCount: number
  onClose: () => void
  onSuccess: () => void
  productIds: string[]
  categories: string[]
}) {
  const [newCategory, setNewCategory] = useState('')
  const [error, setError] = useState('')
  const { showToast } = useToast()
  const { t } = useLanguage()
  const batchUpdate = trpc.products.batchUpdateCategory.useMutation()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (!newCategory.trim()) {
      setError(t('products.batch.categoryRequired'))
      return
    }
    try {
      const result = await batchUpdate.mutateAsync({ productIds, category: newCategory.trim() })
      showToast(t('products.batch.categoryDone').replace('{n}', String(result.count)), 'success')
      onSuccess()
    } catch (err) {
      setError(friendlyError(err, t('products.batch.categoryFailed')))
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('products.batch.categoryTitle')}
      size="md"
      description={t('products.batch.categoryBody').replace('{n}', String(selectedCount))}
      footer={
        <ModalFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={batchUpdate.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="batch-category-form" variant="primary" loading={batchUpdate.isPending}>
            {t('products.batch.categorySave')}
          </Button>
        </ModalFooter>
      }
    >
      <form id="batch-category-form" onSubmit={handleSubmit} className="space-y-3">
        {error && <Banner tone="danger">{error}</Banner>}
        <Input
          label={t('products.batch.categoryLabel')}
          type="text"
          value={newCategory}
          onChange={(e) => setNewCategory(e.target.value)}
          placeholder={t('products.batch.categoryPlaceholder')}
          fullWidth
          required
        />
        {categories.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs text-muted">{t('products.batch.existing')}</p>
            <div className="flex flex-wrap gap-1.5">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setNewCategory(cat)}
                  className="min-h-9 rounded-full border border-border bg-surface-soft px-3 text-xs text-muted transition-colors hover:border-primary hover:bg-primary-soft hover:text-primary"
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
        )}
      </form>
    </Modal>
  )
}

// ─── Batch Delete Modal ───────────────────────────────────────────────────────
function BatchDeleteModal({
  selectedCount,
  onClose,
  onSuccess,
  productIds,
  products,
}: {
  selectedCount: number
  onClose: () => void
  onSuccess: () => void
  productIds: string[]
  products: Product[]
}) {
  const { showToast } = useToast()
  const { t } = useLanguage()
  const [error, setError] = useState('')
  const batchDelete = trpc.products.batchDelete.useMutation()

  const handleConfirm = async () => {
    setError('')
    try {
      const result = await batchDelete.mutateAsync({ productIds })
      if (result.count === 0) {
        setError(t('products.batch.deleteNone').replace('{n}', String(result.skippedCount)))
      } else if (result.skippedCount > 0) {
        showToast(
          t('products.batch.deleteSome')
            .replace('{n}', String(result.count))
            .replace('{skipped}', String(result.skippedCount))
            .replace('{names}', result.skippedNames?.join(', ') ?? ''),
          'success',
        )
        onSuccess()
      } else {
        showToast(t('products.batch.deleteDone').replace('{n}', String(result.count)), 'success')
        onSuccess()
      }
    } catch (err) {
      setError(friendlyError(err, t('products.deleteFailed')))
    }
  }

  return (
    <ConfirmModal
      isOpen
      onClose={onClose}
      onConfirm={handleConfirm}
      danger
      loading={batchDelete.isPending}
      title={t('products.batch.deleteTitle').replace('{n}', String(selectedCount))}
      message={t('products.batch.deleteBody')}
      confirmLabel={t('products.batch.deleteConfirm').replace('{n}', String(selectedCount))}
    >
      <div className="space-y-3">
        <ul className="max-h-36 space-y-1 overflow-y-auto">
          {products.map((p) => (
            <li key={p.id} className="flex items-center gap-2 rounded-lg bg-surface-soft px-2 py-1 text-xs text-fg">
              <span className="font-mono text-muted">{p.sku}</span>
              <span aria-hidden className="text-muted-soft">
                ·
              </span>
              <span className="truncate font-semibold">{p.name}</span>
            </li>
          ))}
        </ul>
        {error && <Banner tone="danger">{error}</Banner>}
      </div>
    </ConfirmModal>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export default function ProductsPage() {
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingProduct, setEditingProduct] = useState<Product | null>(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  // A stat card pressed above the list: it narrows the loaded list (search and category still apply).
  const [quickFilter, setQuickFilter] = useState<CatalogFilter | null>(null)
  const [selectedProducts, setSelectedProducts] = useState<Set<string>>(new Set())
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false)
  const [isBatchDeleteOpen, setIsBatchDeleteOpen] = useState(false)
  const [isBulkImportOpen, setIsBulkImportOpen] = useState(false)
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null)
  const { showToast } = useToast()
  const { t } = useLanguage()
  const router = useRouter()
  const assignBarcodes = trpc.products.assignMissingBarcodes.useMutation()

  /** Generated barcodes for the selected products, or for every product without one. */
  const handleAssignBarcodes = async (onlySelected: boolean) => {
    try {
      const { count } = await assignBarcodes.mutateAsync(
        onlySelected ? { productIds: [...selectedProducts] } : undefined,
      )
      showToast(t('products.codes.assigned').replace('{n}', String(count)), count ? 'success' : 'info')
      refetch()
    } catch (err) {
      showToast(friendlyError(err, t('products.codes.failed')), 'error')
    }
  }

  const handlePrintLabels = () => {
    try {
      sessionStorage.setItem(LABEL_SELECTION_KEY, JSON.stringify([...selectedProducts]))
    } catch {}
    router.push('/products/labels')
  }

  // A new product starts from the tenant's business type instead of a hardcoded
  // RETAIL-shaped default, so an FnB tenant does not have to switch every product
  // away from tracked stock. Cached by the app layout, so it is normally instant.
  const { data: profile } = trpc.businessProfile.getMyProfile.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  })
  const typeDefaults = profile ? BUSINESS_TYPE_DEFAULTS[profile.businessType] : undefined

  const {
    data: productsResponse,
    isLoading,
    isError,
    refetch,
  } = trpc.products.getAll.useQuery({
    search: searchTerm || undefined,
    category: categoryFilter || undefined,
    all: true,
  })
  const { data: categories } = trpc.products.getCategories.useQuery()
  // Adding, editing, deleting and coding products are admin-only on the server: hide them from cashiers.
  const { data: myActions } = trpc.products.myActions.useQuery(undefined, { staleTime: 5 * 60 * 1000 })
  const canManage = myActions?.canManage === true

  // Stock for the stock cards and column; people who may not read stock see neither.
  const inventory = trpc.stock.getInventoryList.useQuery({}, { retry: false, staleTime: 60 * 1000 })
  const stock = inventory.data ? new Map(inventory.data.map((p) => [p.id, p.currentStock])) : undefined

  const loaded = (productsResponse?.products || []) as (NonNullable<typeof productsResponse>['products'][number] &
    CatalogItem)[]
  const stats = catalogStats(loaded, stock)
  const showCost = loaded.some((p) => 'cost_price' in p)
  const products = applyCatalogFilter(loaded, quickFilter, stock)
  const pickFilter = (f: CatalogFilter) => {
    setQuickFilter((current) => (current === f ? null : f))
    setSelectedProducts(new Set())
  }

  // Export: the list as shown (search and category), in the import template's columns, so it can be edited in
  // Excel and imported back. Stock is today's total over all outlets for tracked items.
  const utils = trpc.useUtils()
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const [exporting, setExporting] = useState(false)
  const handleExport = async () => {
    setExporting(true)
    try {
      const stock = new Map<string, number>()
      try {
        for (const p of await utils.stock.getInventoryList.fetch({})) stock.set(p.id, p.currentStock)
      } catch {
        /* no inventory access: the stock column stays empty */
      }
      const { downloadXlsx } = await import('@/lib/exporters/sheet')
      const { exportWords } = await import('@/lib/exporters/transactions-exporter')
      type Row = (typeof products)[number] & { item_type?: string; cost_price?: number | null; stock_behavior?: string }
      const [sku, name, kind, category, price, cost, barcode] = CATALOG_TEMPLATE_HEADER
      const lines = [
        searchTerm && `${t('movements.export.search')}: ${searchTerm}`,
        categoryFilter && `${t('products.export.category')}: ${categoryFilter}`,
        quickFilter && `${t('products.stats.filter')}: ${t(`products.stats.${quickFilter}`)}`,
      ].filter((l): l is string => !!l)
      await downloadXlsx(
        `produk-${businessDate()}.xlsx`,
        {
          title: t('products.export.title'),
          store: branding?.storeName || undefined,
          logoUrl: branding?.logoUrl,
          lines: lines.length ? lines : [t('products.export.all')],
        },
        [
          {
            name: t('products.export.sheet'),
            rows: products as Row[],
            columns: [
              { header: sku, value: (p: Row) => p.sku },
              { header: name, value: (p: Row) => p.name },
              {
                header: kind,
                value: (p: Row) =>
                  CATALOG_KIND_LABEL[(p.item_type as ImportKind) ?? 'PRODUCT'] ?? CATALOG_KIND_LABEL.PRODUCT,
              },
              { header: category, value: (p: Row) => p.category },
              { header: price, kind: 'money', value: (p: Row) => p.price },
              { header: cost, kind: 'money', value: (p: Row) => p.cost_price },
              { header: barcode, value: (p: Row) => p.barcode },
              {
                header: t('products.export.stock'),
                kind: 'number',
                value: (p: Row) => (p.stock_behavior === 'TRACKED' ? (stock.get(p.id) ?? 0) : null),
              },
            ],
          },
        ],
        exportWords(t),
      )
      showToast(t('products.export.done').replace('{count}', products.length.toLocaleString('id-ID')), 'success')
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(false)
    }
  }
  const deleteProduct = trpc.products.delete.useMutation({ onSuccess: () => refetch() })

  const handleEdit = (p: Product) => {
    setEditingProduct(p)
    setIsModalOpen(true)
  }
  const handleAddNew = () => {
    setEditingProduct(null)
    setIsModalOpen(true)
  }

  const handleDelete = async () => {
    if (!deleting) return
    try {
      await deleteProduct.mutateAsync({ id: deleting.id })
      showToast(t('products.deleted'), 'success')
    } catch (err) {
      showToast(friendlyError(err, t('products.deleteFailed')), 'error')
    } finally {
      setDeleting(null)
    }
  }

  const toggleSelect = (id: string) => {
    const s = new Set(selectedProducts)
    if (s.has(id)) {
      s.delete(id)
    } else {
      s.add(id)
    }
    setSelectedProducts(s)
  }

  const toggleSelectAll = () =>
    setSelectedProducts(selectedProducts.size === products.length ? new Set() : new Set(products.map((p) => p.id)))

  const clearSelection = () => setSelectedProducts(new Set())
  const clearFilters = () => {
    setSearchTerm('')
    setCategoryFilter('')
    setQuickFilter(null)
  }

  type ProductRow = (typeof products)[number]
  const productName = (product: ProductRow) => {
    const p = product as ProductRow & { item_type?: string; stock_behavior?: string }
    return (
      <span className="flex items-center gap-1.5">
        <span className="text-sm font-semibold text-fg">{product.name}</span>
        {p.item_type && p.item_type !== 'PRODUCT' && (
          <Pill className="bg-primary-soft text-primary">{t(`products.itemType.${p.item_type}`)}</Pill>
        )}
        {p.stock_behavior && p.stock_behavior !== 'TRACKED' && (
          <Pill className="bg-surface-soft text-muted">
            {p.stock_behavior === 'UNTRACKED' ? '∞' : <ChefHat className="h-3 w-3" />}
          </Pill>
        )}
      </span>
    )
  }

  // Tracked items show their stock (red when none, amber when low); services and other untracked items a dash.
  const stockCell = (product: ProductRow) => {
    const p = product as ProductRow & CatalogItem
    if ((p.stock_behavior ?? 'TRACKED') !== 'TRACKED') return <span className="text-xs text-muted">—</span>
    const level = stock?.get(p.id) ?? 0
    const tone = level <= 0 ? 'text-danger' : level < LOW_STOCK_BELOW ? 'text-warning' : 'text-fg'
    return <span className={`whitespace-nowrap font-semibold tabular-nums ${tone}`}>{num(level)}</span>
  }

  // Row Hapus is never a filled red button: outline with a red icon, and a confirm dialog after it.
  const productActions = (product: ProductRow) => (
    <div className="flex items-center justify-end gap-1.5">
      <Button
        variant="outline"
        size="sm"
        onClick={() => handleEdit(product)}
        iconLeft={<Pencil className="h-3.5 w-3.5" aria-hidden />}
      >
        {t('common.edit')}
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setDeleting({ id: product.id, name: product.name })}
        disabled={deleteProduct.isPending}
        iconLeft={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden />}
      >
        {t('common.delete')}
      </Button>
    </div>
  )

  // When rows are chosen, their actions take the table's title row (no separate coloured toolbar).
  const selectionActions =
    selectedProducts.size > 0 ? (
      <>
        {canManage && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setIsBatchModalOpen(true)}
            iconLeft={<Tag className="h-4 w-4" aria-hidden />}
          >
            {t('products.batch.category')}
          </Button>
        )}
        {canManage && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => handleAssignBarcodes(true)}
            disabled={assignBarcodes.isPending}
            iconLeft={<Barcode className="h-4 w-4" aria-hidden />}
          >
            {t('products.codes.assignSelected')}
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={handlePrintLabels}
          iconLeft={<Printer className="h-4 w-4" aria-hidden />}
        >
          {t('products.labels.print')}
        </Button>
        {canManage && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setIsBatchDeleteOpen(true)}
            iconLeft={<Trash2 className="h-4 w-4 text-danger" aria-hidden />}
          >
            {t('common.delete')}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={clearSelection} iconLeft={<X className="h-4 w-4" aria-hidden />}>
          {t('products.batch.clear')}
        </Button>
      </>
    ) : undefined

  const categoryOptions = categories?.map((cat) => ({ value: cat, label: cat })) ?? []
  const num = (n: number) => n.toLocaleString('id-ID')
  const statsLoading = isLoading && !productsResponse
  const stockLoading = statsLoading || inventory.isLoading

  return (
    <div className="space-y-4 md:space-y-6">
      {/* One primary (Tambah) and three outline buttons. The export is the catalogue that imports back, cost prices
          included: for whoever manages it. On a phone the primary comes first. */}
      <PageHeader
        title={t('sidebar.masterData.products')}
        action={
          canManage ? (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsBulkImportOpen(true)}
                iconLeft={<Upload className="h-4 w-4" aria-hidden />}
              >
                {t('products.import.open')}
              </Button>
              {/* Scanning each item's own code; the store codes for the rest are made from that page. */}
              <Button
                variant="outline"
                size="sm"
                onClick={() => router.push('/products/barcodes')}
                iconLeft={<ScanBarcode className="h-4 w-4" aria-hidden />}
              >
                {t('products.barcodes.open')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleExport}
                disabled={products.length === 0}
                loading={exporting}
                iconLeft={<FileSpreadsheet className="h-4 w-4" aria-hidden />}
              >
                {t('transactions.export.xlsx')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleAddNew}
                className="order-first sm:order-none"
                iconLeft={<Plus className="h-4 w-4" aria-hidden />}
              >
                {t('common.add')}
              </Button>
            </>
          ) : myActions ? (
            // Staff without the catalogue (cashiers) may still put the codes on the items they handle.
            <Button
              variant="outline"
              size="sm"
              onClick={() => router.push('/products/barcodes')}
              iconLeft={<ScanBarcode className="h-4 w-4" aria-hidden />}
            >
              {t('products.barcodes.open')}
            </Button>
          ) : undefined
        }
      />

      {myActions && !canManage && <Banner tone="info">{t('products.readOnly')}</Banner>}

      {/* What the store has and what still needs doing; each card filters the list below, pressed again to undo. */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard
          icon={<Package />}
          color="blue"
          label={t('products.stats.total')}
          value={num(stats.total)}
          sub={t('products.stats.totalSub')
            .replace('{goods}', num(stats.goods))
            .replace('{services}', num(stats.services))}
          loading={statsLoading}
          active={!quickFilter}
          onClick={() => setQuickFilter(null)}
        />
        {!inventory.isError && (
          <StatCard
            icon={<PackageX />}
            color="red"
            label={t('products.stats.noStock')}
            value={num(stats.noStock)}
            sub={t('products.stats.noStockSub')}
            loading={stockLoading}
            active={quickFilter === 'noStock'}
            onClick={() => pickFilter('noStock')}
          />
        )}
        {!inventory.isError && (
          <StatCard
            icon={<TrendingDown />}
            color="yellow"
            label={t('products.stats.lowStock')}
            value={num(stats.lowStock)}
            sub={t('products.stats.lowStockSub').replace('{n}', String(LOW_STOCK_BELOW))}
            loading={stockLoading}
            active={quickFilter === 'lowStock'}
            onClick={() => pickFilter('lowStock')}
          />
        )}
        <StatCard
          icon={<BadgeDollarSign />}
          color="pink"
          label={t('products.stats.noPrice')}
          value={num(stats.noPrice)}
          sub={t('products.stats.noPriceSub')}
          loading={statsLoading}
          active={quickFilter === 'noPrice'}
          onClick={() => pickFilter('noPrice')}
        />
        {showCost && (
          <StatCard
            icon={<Coins />}
            color="purple"
            label={t('products.stats.noCost')}
            value={num(stats.noCost)}
            sub={t('products.stats.noCostSub')}
            loading={statsLoading}
            active={quickFilter === 'noCost'}
            onClick={() => pickFilter('noCost')}
          />
        )}
        <StatCard
          icon={<Barcode />}
          color="gray"
          label={t('products.stats.noBarcode')}
          value={num(stats.noBarcode)}
          sub={t('products.stats.noBarcodeSub')}
          loading={statsLoading}
          active={quickFilter === 'noBarcode'}
          onClick={() => pickFilter('noBarcode')}
        />
      </div>

      <FilterRow>
        <FilterSearch
          value={searchTerm}
          onChange={setSearchTerm}
          placeholder={t('products.filter.search')}
          className="md:flex-1"
        />
        <FilterSelect
          value={categoryFilter}
          onChange={setCategoryFilter}
          placeholder={t('products.filter.allCategories')}
          ariaLabel={t('inventory.col.category')}
          options={categoryOptions}
          className="md:w-56"
        />
      </FilterRow>

      {/* Table */}
      {isError && !productsResponse ? (
        <ErrorState onRetry={() => refetch()} />
      ) : !isLoading && products.length === 0 ? (
        searchTerm || categoryFilter || quickFilter ? (
          <EmptyState
            variant="filtered"
            title={t('common.noMatch')}
            description={t('products.emptyFiltered')}
            action={
              <Button variant="outline" onClick={clearFilters}>
                {t('common.clearFilter')}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={<Package />}
            title={t('products.empty.title')}
            description={t('products.empty.body')}
            action={
              canManage ? (
                <Button variant="primary" onClick={handleAddNew} iconLeft={<Plus className="h-4 w-4" aria-hidden />}>
                  {t('products.empty.add')}
                </Button>
              ) : undefined
            }
          />
        )
      ) : (
        <DataTable
          rows={products}
          pageSize={25}
          rowKey={(product) => product.id}
          loading={isLoading}
          title={
            selectedProducts.size > 0 ? (
              t('products.list.selected')
                .replace('{count}', String(selectedProducts.size))
                .replace('{total}', products.length.toLocaleString('id-ID'))
            ) : (
              <>
                {t('products.list.title')}{' '}
                <span className="font-normal text-muted">({products.length.toLocaleString('id-ID')})</span>
              </>
            )
          }
          actions={selectionActions}
          footer={t('products.list.count').replace('{count}', products.length.toLocaleString('id-ID'))}
          rowClassName={(product) => (selectedProducts.has(product.id) ? 'bg-primary-soft' : '')}
          columns={[
            {
              key: 'select',
              className: 'w-10',
              // Some rows chosen: a dash (indeterminate), as Carbon and Primer show a partial "select all".
              header: (
                <input
                  type="checkbox"
                  aria-label={t('products.list.selectAll')}
                  ref={(el) => {
                    if (el) el.indeterminate = selectedProducts.size > 0 && selectedProducts.size < products.length
                  }}
                  checked={selectedProducts.size === products.length && products.length > 0}
                  onChange={toggleSelectAll}
                />
              ),
              cell: (product) => (
                <input
                  type="checkbox"
                  aria-label={product.name}
                  checked={selectedProducts.has(product.id)}
                  onChange={() => toggleSelect(product.id)}
                />
              ),
            },
            {
              key: 'sku',
              header: t('inventory.col.sku'),
              cell: (product) => product.sku,
              className: 'font-mono text-xs text-muted',
            },
            { key: 'name', header: t('products.list.col.name'), cell: (product) => productName(product) },
            {
              key: 'category',
              header: t('inventory.col.category'),
              cell: (product) =>
                product.category ? (
                  <Pill className="bg-surface-soft text-muted">{product.category}</Pill>
                ) : (
                  <span className="text-xs text-muted">—</span>
                ),
            },
            {
              key: 'price',
              header: t('inventory.col.price'),
              align: 'right',
              cell: (product) => fmtCurrency(product.price),
              className: 'whitespace-nowrap font-semibold tabular-nums text-fg',
            },
            ...(stock
              ? [
                  {
                    key: 'stock',
                    header: t('inventory.col.stock'),
                    align: 'right' as const,
                    cell: (product: (typeof products)[number]) => stockCell(product),
                  },
                ]
              : []),
            ...(canManage
              ? [
                  {
                    key: 'actions',
                    header: t('transactions.list.col.actions'),
                    align: 'right' as const,
                    cell: (product: (typeof products)[number]) => productActions(product),
                  },
                ]
              : []),
          ]}
          mobile={(product) => (
            <div className="flex items-start gap-3">
              <input
                type="checkbox"
                aria-label={product.name}
                className="mt-1"
                checked={selectedProducts.has(product.id)}
                onChange={() => toggleSelect(product.id)}
              />
              <div className="min-w-0 flex-1">
                {productName(product)}
                <p className="mt-0.5 text-xs text-muted">
                  <span className="font-mono">{product.sku}</span>
                  {product.category ? ` · ${product.category}` : ''}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-sm font-semibold tabular-nums text-fg">{fmtCurrency(product.price)}</p>
                {stock && <p className="text-xs">{stockCell(product)}</p>}
                {canManage && <div className="mt-1">{productActions(product)}</div>}
              </div>
            </div>
          )}
        />
      )}

      {isModalOpen && typeDefaults && (
        <ProductFormModal
          product={editingProduct}
          defaultItemType={typeDefaults.defaultItemType}
          defaultStockBehavior={typeDefaults.defaultStockBehavior}
          onClose={() => {
            setIsModalOpen(false)
            setEditingProduct(null)
          }}
          onSuccess={() => {
            refetch()
            setIsModalOpen(false)
            setEditingProduct(null)
          }}
        />
      )}
      {isBatchModalOpen && (
        <BatchUpdateCategoryModal
          selectedCount={selectedProducts.size}
          productIds={Array.from(selectedProducts)}
          categories={categories || []}
          onClose={() => setIsBatchModalOpen(false)}
          onSuccess={() => {
            refetch()
            setIsBatchModalOpen(false)
            setSelectedProducts(new Set())
          }}
        />
      )}
      {isBulkImportOpen && (
        <BulkImportModal
          onClose={() => setIsBulkImportOpen(false)}
          onSuccess={() => {
            refetch()
            setIsBulkImportOpen(false)
          }}
        />
      )}
      {isBatchDeleteOpen && (
        <BatchDeleteModal
          selectedCount={selectedProducts.size}
          productIds={Array.from(selectedProducts)}
          products={products.filter((p) => selectedProducts.has(p.id))}
          onClose={() => setIsBatchDeleteOpen(false)}
          onSuccess={() => {
            refetch()
            setIsBatchDeleteOpen(false)
            setSelectedProducts(new Set())
          }}
        />
      )}
      <ConfirmModal
        isOpen={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={handleDelete}
        danger
        loading={deleteProduct.isPending}
        title={t('products.deleteTitle')}
        message={t('products.deleteBody').replace('{name}', deleting?.name ?? '')}
        confirmLabel={t('common.delete')}
      />
    </div>
  )
}
