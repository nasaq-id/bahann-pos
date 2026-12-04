'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { StatCard } from '@/components/ui/StatCard'
import { EmptyState } from '@/components/ui/EmptyState'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { BulkImportModal } from '@/components/products/BulkImportModal'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { BUSINESS_TYPE_DEFAULTS } from '@/domain/entities/BusinessProfile'
import type { Product, SelectChangeEvent } from '@/types'
import { Package, FolderOpen, CheckCircle, AlertTriangle, Tag, Trash2, Upload, Pencil, Plus, Barcode, Printer, X, ChefHat, ChevronDown, Wrench, Boxes, Image as ImageIcon, FileSpreadsheet } from 'lucide-react'
import { LABEL_SELECTION_KEY } from '@/lib/labels/sheets'
import { CATALOG_KIND_LABEL, CATALOG_TEMPLATE_HEADER, type ImportKind } from '@/lib/products/catalogImport'
import { friendlyError } from '@/lib/errors/friendlyError'
import { businessDate } from '@/lib/business/timezone'

const fmtCurrency = (amount: number | null) =>
  amount ? new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(amount) : '—'

// ─── Modal shell ─────────────────────────────────────────────────────────────
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const { t } = useLanguage()
  return (
    <div role="dialog" aria-modal="true" className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto">
        <SectionCard title={title}
          action={<button onClick={onClose} aria-label={t('common.close')} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"><X className="w-5 h-5" /></button>}
        >
          {children}
        </SectionCard>
      </div>
    </div>
  )
}

// ─── Pricing Tier Row ─────────────────────────────────────────────────────────
interface PricingTierData {
  minQuantity: number
  pricePerUnit: number
}

function PricingTierBuilder({ tiers, onChange }: { tiers: PricingTierData[]; onChange: (tiers: PricingTierData[]) => void }) {
  const { t } = useLanguage()
  const addTier = () => onChange([...tiers, { minQuantity: tiers.length > 0 ? Math.max(...tiers.map(t => t.minQuantity)) + 10 : 1, pricePerUnit: 0 }])
  const removeTier = (idx: number) => onChange(tiers.filter((_, i) => i !== idx))
  const updateTier = (idx: number, field: keyof PricingTierData, value: number) => {
    const updated = [...tiers]
    updated[idx] = { ...updated[idx], [field]: value }
    onChange(updated)
  }

  return (
    <div className="space-y-2 rounded-xl border border-[#E4E6E7] bg-[#FAFAFA] p-3">
      <p className="text-sm font-semibold text-[#2F3A35]">{t('products.form.tiers')}</p>
      {tiers.map((tier, idx) => (
        <div key={idx} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Input label={t('products.form.tierMinQty')} type="number" min="1" value={tier.minQuantity}
              onChange={e => updateTier(idx, 'minQuantity', parseInt(e.target.value) || 1)} fullWidth />
          </div>
          <div className="min-w-0 flex-1">
            <Input label={t('products.form.tierPrice')} type="number" min="0" step="1" value={tier.pricePerUnit}
              onChange={e => updateTier(idx, 'pricePerUnit', parseInt(e.target.value) || 0)} fullWidth />
          </div>
          <button type="button" onClick={() => removeTier(idx)} aria-label={t('products.form.removeTier')}
            className="flex h-11 w-11 shrink-0 items-center justify-center text-[#8A9188] transition-colors hover:bg-red-50 hover:text-red-600">
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
      <button type="button" onClick={addTier}
        className="inline-flex items-center gap-1 px-1 py-1 text-sm font-semibold text-[#0F5F56] hover:underline">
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
    <section className="space-y-3 border-t border-[#E4E6E7] pt-5 first:border-t-0 first:pt-0">
      <h3 className="text-sm font-semibold text-[#17201D]">{title}</h3>
      {children}
    </section>
  )
}

/** A choice shown as cards (item type, stock): the options and what they mean are visible at once. */
function OptionCards({ label, columns, options, value, onChange }: {
  label: string
  columns: string
  options: { value: string; title: string; body: string; icon?: React.ComponentType<{ className?: string }>; disabled?: boolean }[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`radio-cards grid gap-2 ${columns}`}>
      {options.map(({ value: v, title, body, icon: Icon, disabled }) => {
        const on = value === v
        return (
          <button key={v} type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => onChange(v)}
            className={`radio-card flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              on ? 'border-[#0F5F56] bg-[#E8F3F0] ring-1 ring-[#0F5F56]' : 'border-[#E4E6E7] bg-white hover:border-[#C9CFCB]'}`}>
            {Icon && <Icon className={`mb-1 h-5 w-5 ${on ? 'text-[#0F5F56]' : 'text-[#5F675F]'}`} />}
            <span className="text-sm font-semibold text-[#17201D]">{title}</span>
            <span className="text-xs leading-snug text-[#5F675F]">{body}</span>
          </button>
        )
      })}
    </div>
  )
}

function ProductFormModal({ product, defaultItemType, defaultStockBehavior, onClose, onSuccess }: {
  product: Product | null
  defaultItemType: string
  defaultStockBehavior: string
  onClose: () => void
  onSuccess: () => void
}) {
  const [formData, setFormData] = useState({
    sku: product?.sku || '', barcode: product?.barcode || '',
    name: product?.name || '', category: product?.category || '',
    price: product?.price || '' as string | number,
    costPrice: (product as any)?.cost_price ?? '' as string | number,
    itemType: (product as any)?.item_type || defaultItemType,
    stockBehavior: (product as any)?.stock_behavior || defaultStockBehavior,
    pricingModel: (product as any)?.pricing_model || 'FIXED',
    durationMinutes: (product as any)?.duration_minutes || '' as string | number,
    imageUrl: (product as any)?.image_url || (product as any)?.imageUrl || '',
  })
  const [pricingTiers, setPricingTiers] = useState<PricingTierData[]>(
    (() => {
      const raw = (product as any)?.pricing_tiers
      if (!raw) return []
      return typeof raw === 'string' ? JSON.parse(raw) : raw
    })()
  )
  const { showToast } = useToast()
  const { t } = useLanguage()
  const createProduct = trpc.products.create.useMutation()
  const updateProduct = trpc.products.update.useMutation()
  const generateCode = trpc.products.generateCode.useMutation()
  const isPending = createProduct.isPending || updateProduct.isPending

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isPending) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [isPending, onClose])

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
        await updateProduct.mutateAsync({ id: product.id, ...data } as any)
        showToast('Produk diperbarui', 'success')
      } else {
        await createProduct.mutateAsync(data as any)
        showToast('Produk dibuat', 'success')
      }
      onSuccess()
    } catch (err) {
      showToast(friendlyError(err, 'Gagal menyimpan produk. Periksa data dan coba lagi.'), 'error')
    }
  }

  const f = (key: keyof typeof formData) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setFormData(prev => ({ ...prev, [key]: e.target.value }))

  // A new type keeps the stock and pricing it had when they are allowed for it; otherwise its usual ones
  // (services and menus are not counted, goods and packages are).
  const setItemType = (type: string) => {
    setFormData(prev => ({
      ...prev,
      itemType: type,
      stockBehavior: type === 'SERVICE' || type === 'MENU' ? 'UNTRACKED'
        : stockAllowed(type, prev.stockBehavior) ? prev.stockBehavior : 'TRACKED',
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
        <label htmlFor={`product-${kind}`} className="text-mobile-sm font-semibold text-[#2F3A35]">{label}</label>
        <button type="button" onClick={() => autoFill(kind)} disabled={generateCode.isPending}
          className="px-1 text-xs font-semibold text-[#0F5F56] hover:underline disabled:opacity-50">
          {t('products.form.autoCode')}
        </button>
      </div>
      <Input id={`product-${kind}`} type="text" value={formData[kind] as string} onChange={f(kind)} placeholder={placeholder} fullWidth required={required} />
    </div>
  )

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="product-form-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4">
      <form onSubmit={handleSubmit} data-testid="product-form"
        className="flex max-h-[94vh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-h-[90vh] sm:max-w-2xl sm:rounded-2xl">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[#E4E6E7] px-5 py-4">
          <div className="min-w-0">
            <h2 id="product-form-title" className="text-lg font-bold text-[#17201D]">
              {product ? t('products.form.titleEdit') : t('products.form.titleNew')}
            </h2>
            <p className="mt-0.5 text-sm text-[#5F675F]">{t('products.form.subtitle')}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={t('common.close')}
            className="-mr-2 flex h-10 w-10 shrink-0 items-center justify-center text-[#8A9188] transition-colors hover:bg-[#F4F5F5] hover:text-[#17201D]">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-5">
          <FormSection title={t('products.form.type')}>
            <OptionCards label={t('products.form.type')} columns="grid-cols-2 sm:grid-cols-4" value={formData.itemType} onChange={setItemType}
              options={ITEM_TYPE_OPTIONS.map(({ value, icon }) => ({
                value, icon, title: t(`products.form.type.${value}`), body: t(`products.form.type.${value}.body`),
              }))} />
          </FormSection>

          <FormSection title={t('products.form.identity')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Input label={t('products.form.name')} type="text" value={formData.name} onChange={f('name')} placeholder="Oli Yamalube 0.8L" fullWidth required />
              </div>
              <div className="sm:col-span-2">
                <Input label={t('products.form.category')} type="text" value={formData.category} onChange={f('category')} placeholder="Oli" fullWidth />
              </div>
              {codeField('sku', 'SKU *', 'OLI-001', true)}
              {codeField('barcode', 'Barcode', '8991234567890')}
            </div>
          </FormSection>

          <FormSection title={t('products.form.pricing')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input label={t('products.form.price')} type="number" step="1" min="0" value={formData.price as number} onChange={f('price')} placeholder="50000" fullWidth />
              <Input label={t('products.costPrice')} type="number" step="1" min="0" value={formData.costPrice as number} onChange={f('costPrice')} placeholder="38000" fullWidth />
              <p className="-mt-1 text-xs text-[#5F675F] sm:col-span-2">{marginNote}</p>
              <div className="sm:col-span-2">
                <label htmlFor="product-pricing-model" className="mb-2 block text-mobile-sm font-semibold text-[#2F3A35]">{t('products.form.model')}</label>
                <div className="relative">
                  <select id="product-pricing-model" value={formData.pricingModel} onChange={f('pricingModel')}
                    className="input-mobile w-full appearance-none border border-[#E4E6E7] bg-white pr-11 text-[#17201D] transition-all focus:border-[#0F5F56] focus:outline-none focus:ring-2 focus:ring-[#8ECFC2]/35">
                    {PRICING_OPTIONS.map((m) => (
                      <option key={m} value={m} disabled={!pricingAllowed(formData.itemType, m)}>
                        {t(`products.form.model.${m}`)}{pricingAllowed(formData.itemType, m) ? '' : ` (${t('products.form.notAllowed')})`}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F675F]" />
                </div>
              </div>
              {formData.pricingModel === 'TIERED' && (
                <div className="sm:col-span-2"><PricingTierBuilder tiers={pricingTiers} onChange={setPricingTiers} /></div>
              )}
              {formData.pricingModel === 'TIME_BASED' && (
                <Input label={t('products.form.duration')} type="number" step="1" min="1" value={formData.durationMinutes as number}
                  onChange={f('durationMinutes')} placeholder="60" fullWidth />
              )}
            </div>
          </FormSection>

          <FormSection title={t('products.form.stock')}>
            <OptionCards label={t('products.form.stock')} columns="grid-cols-1 sm:grid-cols-3" value={formData.stockBehavior}
              onChange={(v) => setFormData(prev => ({ ...prev, stockBehavior: v }))}
              options={STOCK_OPTIONS.map((sb) => {
                const allowed = stockAllowed(formData.itemType, sb)
                return { value: sb, title: t(`products.form.stock.${sb}`), body: allowed ? t(`products.form.stock.${sb}.body`) : t('products.form.notAllowed'), disabled: !allowed }
              })} />
          </FormSection>

          <FormSection title={t('products.form.image')}>
            <div className="flex items-start gap-3">
              <div className="flex h-[72px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#E4E6E7] bg-[#F4F5F5] text-[#8A9188]">
                {formData.imageUrl
                  ? <img src={formData.imageUrl} alt="" className="h-full w-full object-cover" onError={(e) => { (e.target as HTMLElement).style.display = 'none' }} />
                  : <ImageIcon className="h-6 w-6" />}
              </div>
              <div className="min-w-0 flex-1">
                <Input label={t('products.form.imageUrl')} type="url" value={formData.imageUrl} onChange={f('imageUrl')}
                  placeholder="https://res.cloudinary.com/…/oli.jpg" fullWidth />
                <p className="mt-1 text-xs text-[#5F675F]">{t('products.form.imageHint')}</p>
              </div>
            </div>
          </FormSection>
        </div>

        <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-[#E4E6E7] bg-[#FAFAFA] px-5 py-3 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={onClose} disabled={isPending}>{t('products.form.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={isPending}>
            {isPending ? t('products.form.saving') : product ? t('products.form.update') : t('products.form.save')}
          </Button>
        </footer>
      </form>
    </div>
  )
}

// ─── Batch Update Category Modal ─────────────────────────────────────────────
function BatchUpdateCategoryModal({ selectedCount, onClose, onSuccess, productIds, categories }: {
  selectedCount: number; onClose: () => void; onSuccess: () => void
  productIds: string[]; categories: string[]
}) {
  const [newCategory, setNewCategory] = useState('')
  const { showToast } = useToast()
  const batchUpdate = trpc.products.batchUpdateCategory.useMutation()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newCategory.trim()) { showToast('Masukkan nama kategori', 'error'); return }
    try {
      const result = await batchUpdate.mutateAsync({ productIds, category: newCategory.trim() })
      showToast(`${result.count} produk diperbarui`, 'success')
      onSuccess()
    } catch (err) {
      showToast(friendlyError(err, 'Gagal memperbarui kategori. Periksa koneksi dan coba lagi.'), 'error')
    }
  }

  return (
    <Modal title="Update Kategori (Batch)" onClose={onClose}>
      <div className="mb-4 p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-xl">
        <p className="text-sm font-semibold text-blue-900 dark:text-blue-200">{selectedCount} produk dipilih</p>
        <p className="text-xs text-blue-700 dark:text-blue-400 mt-0.5">Kategori akan diubah untuk semua produk yang dipilih</p>
      </div>
      <form onSubmit={handleSubmit} className="space-y-3">
        <Input label="Kategori Baru *" type="text" value={newCategory}
          onChange={e => setNewCategory(e.target.value)} placeholder="Minuman, Makanan…" fullWidth required />
        {categories.length > 0 && (
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-1.5">Kategori yang ada:</p>
            <div className="flex flex-wrap gap-1.5">
              {categories.map(cat => (
                <button key={cat} type="button" onClick={() => setNewCategory(cat)}
                  className="px-2.5 py-1 text-xs bg-gray-100 dark:bg-gray-700 hover:bg-blue-100 dark:hover:bg-blue-900/40 text-gray-700 dark:text-gray-300 hover:text-blue-800 dark:hover:text-blue-200 rounded-lg transition-colors">
                  {cat}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} fullWidth disabled={batchUpdate.isPending}>Batal</Button>
          <Button type="submit" variant="primary" fullWidth disabled={batchUpdate.isPending}>
            {batchUpdate.isPending ? 'Memperbarui…' : 'Perbarui Semua'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

// ─── Batch Delete Modal ───────────────────────────────────────────────────────
function BatchDeleteModal({ selectedCount, onClose, onSuccess, productIds, products }: {
  selectedCount: number; onClose: () => void; onSuccess: () => void
  productIds: string[]; products: Product[]
}) {
  const { showToast } = useToast()
  const batchDelete = trpc.products.batchDelete.useMutation()

  const handleConfirm = async () => {
    try {
      const result = await batchDelete.mutateAsync({ productIds })
      if (result.count === 0) {
        showToast(`Tidak bisa dihapus — ${result.skippedCount} produk memiliki riwayat transaksi.`, 'error')
      } else if (result.skippedCount > 0) {
        showToast(`${result.count} dihapus. ${result.skippedCount} dilewati (ada riwayat): ${result.skippedNames?.join(', ')}`, 'success')
        onSuccess()
      } else {
        showToast(`${result.count} produk dihapus`, 'success')
        onSuccess()
      }
    } catch (err) {
      showToast(friendlyError(err, 'Gagal menghapus produk. Coba beberapa saat lagi.'), 'error')
    }
  }

  return (
    <Modal title="Konfirmasi Hapus Batch" onClose={onClose}>
      <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl">
        <p className="text-sm font-bold text-red-800 dark:text-red-300 mb-1">Hapus {selectedCount} produk?</p>
        <p className="text-xs text-red-700 dark:text-red-400">Aksi ini tidak bisa dibatalkan!</p>
        <div className="mt-2 max-h-36 overflow-y-auto space-y-1">
          {products.map(p => (
            <div key={p.id} className="flex items-center gap-2 text-xs text-red-800 dark:text-red-300 bg-red-100 dark:bg-red-900/40 px-2 py-1 rounded-lg">
              <span className="font-mono">{p.sku}</span>
              <span className="text-red-400">·</span>
              <span className="font-semibold truncate">{p.name}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={onClose} fullWidth disabled={batchDelete.isPending}>Batal</Button>
        <Button type="button" variant="danger" onClick={handleConfirm} fullWidth disabled={batchDelete.isPending}>
          {batchDelete.isPending ? 'Menghapus…' : `Hapus ${selectedCount} Produk`}
        </Button>
      </div>
    </Modal>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export default function ProductsPage() {
  const [isModalOpen,          setIsModalOpen]          = useState(false)
  const [editingProduct,       setEditingProduct]        = useState<Product | null>(null)
  const [searchTerm,           setSearchTerm]            = useState('')
  const [categoryFilter,       setCategoryFilter]        = useState('')
  const [selectedProducts,     setSelectedProducts]      = useState<Set<string>>(new Set())
  const [isBatchModalOpen,     setIsBatchModalOpen]      = useState(false)
  const [isBatchDeleteOpen,    setIsBatchDeleteOpen]     = useState(false)
  const [isBulkImportOpen,     setIsBulkImportOpen]      = useState(false)
  const { showToast } = useToast()
  const { t } = useLanguage()
  const router = useRouter()
  const assignBarcodes = trpc.products.assignMissingBarcodes.useMutation()

  /** Generated barcodes for the selected products, or for every product without one. */
  const handleAssignBarcodes = async (onlySelected: boolean) => {
    try {
      const { count } = await assignBarcodes.mutateAsync(onlySelected ? { productIds: [...selectedProducts] } : undefined)
      showToast(t('products.codes.assigned').replace('{n}', String(count)), count ? 'success' : 'info')
      refetch()
    } catch (err) {
      showToast(friendlyError(err, t('products.codes.failed')), 'error')
    }
  }

  const handlePrintLabels = () => {
    try { sessionStorage.setItem(LABEL_SELECTION_KEY, JSON.stringify([...selectedProducts])) } catch {}
    router.push('/products/labels')
  }

  // A new product starts from the tenant's business type instead of a hardcoded
  // RETAIL-shaped default, so an FnB tenant does not have to switch every product
  // away from tracked stock. Cached by the app layout, so it is normally instant.
  const { data: profile } = trpc.businessProfile.getMyProfile.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  })
  const typeDefaults = profile ? BUSINESS_TYPE_DEFAULTS[profile.businessType] : undefined

  const { data: productsResponse, isLoading, refetch } = trpc.products.getAll.useQuery({
    search: searchTerm || undefined, category: categoryFilter || undefined, all: true,
  })
  const { data: categories } = trpc.products.getCategories.useQuery()
  // Adding, editing, deleting and coding products are admin-only on the server: hide them from cashiers.
  const { data: myActions } = trpc.products.myActions.useQuery(undefined, { staleTime: 5 * 60 * 1000 })
  const canManage = myActions?.canManage === true

  const products   = productsResponse?.products || []

  // Export: the list as shown (search and category), in the import template's columns, so it can be edited in
  // Excel and imported back. Stock is today's total over all outlets for tracked items.
  const utils = trpc.useUtils()
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, { retry: false, staleTime: 5 * 60 * 1000 })
  const [exporting, setExporting] = useState(false)
  const handleExport = async () => {
    setExporting(true)
    try {
      const stock = new Map<string, number>()
      try {
        for (const p of await utils.stock.getInventoryList.fetch({})) stock.set(p.id, p.currentStock)
      } catch { /* no inventory access: the stock column stays empty */ }
      const { downloadXlsx } = await import('@/lib/exporters/sheet')
      const { exportWords } = await import('@/lib/exporters/transactions-exporter')
      type Row = (typeof products)[number] & { item_type?: string; cost_price?: number | null; stock_behavior?: string }
      const [sku, name, kind, category, price, cost, barcode] = CATALOG_TEMPLATE_HEADER
      const lines = [
        searchTerm && `${t('movements.export.search')}: ${searchTerm}`,
        categoryFilter && `${t('products.export.category')}: ${categoryFilter}`,
      ].filter((l): l is string => !!l)
      await downloadXlsx(`produk-${businessDate()}.xlsx`, {
        title: t('products.export.title'),
        store: branding?.displayName || undefined,
        lines: lines.length ? lines : [t('products.export.all')],
      }, [{
        name: t('products.export.sheet'),
        rows: products as Row[],
        columns: [
          { header: sku, value: (p: Row) => p.sku },
          { header: name, value: (p: Row) => p.name },
          { header: kind, value: (p: Row) => CATALOG_KIND_LABEL[(p.item_type as ImportKind) ?? 'PRODUCT'] ?? CATALOG_KIND_LABEL.PRODUCT },
          { header: category, value: (p: Row) => p.category },
          { header: price, kind: 'money', value: (p: Row) => p.price },
          { header: cost, kind: 'money', value: (p: Row) => p.cost_price },
          { header: barcode, value: (p: Row) => p.barcode },
          { header: t('products.export.stock'), kind: 'number', value: (p: Row) => (p.stock_behavior === 'TRACKED' ? stock.get(p.id) ?? 0 : null) },
        ],
      }], exportWords(t))
      showToast(t('products.export.done').replace('{count}', products.length.toLocaleString('id-ID')), 'success')
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(false)
    }
  }
  const deleteProduct = trpc.products.delete.useMutation({ onSuccess: () => refetch() })

  const handleEdit   = (p: Product) => { setEditingProduct(p); setIsModalOpen(true) }
  const handleAddNew = () => { setEditingProduct(null); setIsModalOpen(true) }

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Hapus "${name}"?`)) return
    try {
      await deleteProduct.mutateAsync({ id })
      showToast('Produk dihapus', 'success')
    } catch (err) {
      showToast(friendlyError(err, 'Gagal menghapus produk. Coba beberapa saat lagi.'), 'error')
    }
  }

  const toggleSelect = (id: string) => {
    const s = new Set(selectedProducts)
    if (s.has(id)) { s.delete(id) } else { s.add(id) }
    setSelectedProducts(s)
  }

  const toggleSelectAll = () =>
    setSelectedProducts(selectedProducts.size === products.length ? new Set() : new Set(products.map(p => p.id)))

  const clearSelection = () => setSelectedProducts(new Set())

  const handleBatchCategory = () => {
    if (!selectedProducts.size) { showToast('Pilih minimal satu produk', 'error'); return }
    setIsBatchModalOpen(true)
  }

  const handleBatchDelete = () => {
    if (!selectedProducts.size) { showToast('Pilih minimal satu produk', 'error'); return }
    setIsBatchDeleteOpen(true)
  }

  type ProductRow = (typeof products)[number]
  const productName = (product: ProductRow) => {
    const p = product as ProductRow & { item_type?: string; stock_behavior?: string }
    return (
      <span className="flex items-center gap-1.5">
        <span className="text-sm font-semibold text-gray-900 dark:text-white">{product.name}</span>
        {p.item_type && p.item_type !== 'PRODUCT' && (
          <Pill className="bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-300">{t(`products.itemType.${p.item_type}`)}</Pill>
        )}
        {p.stock_behavior && p.stock_behavior !== 'TRACKED' && (
          <Pill className="bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300">
            {p.stock_behavior === 'UNTRACKED' ? '∞' : <ChefHat className="h-3 w-3" />}
          </Pill>
        )}
      </span>
    )
  }

  const productActions = (product: ProductRow) => (
    <div className="flex items-center justify-end gap-1.5">
      <Button variant="outline" size="sm" onClick={() => handleEdit(product)}>
        <Pencil className="mr-1 h-3.5 w-3.5" /> {t('common.edit')}
      </Button>
      <Button variant="outline" size="sm" onClick={() => handleDelete(product.id, product.name)} disabled={deleteProduct.isPending}
        className="text-red-700 hover:bg-red-50">
        <Trash2 className="mr-1 h-3.5 w-3.5" /> {t('common.delete')}
      </Button>
    </div>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      {/* The export is the catalogue that imports back, cost prices included: for whoever manages it. */}
      <PageHeader title="Manajemen Produk" subtitle="Kelola katalog produk kamu" action={canManage ? (
        <Button variant="primary" size="sm" onClick={handleExport} disabled={exporting || products.length === 0}>
          <FileSpreadsheet className="mr-1.5 h-4 w-4" />
          {exporting ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
        </Button>
      ) : undefined} />

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-4">
        <StatCard icon={<Package />} label="Total Produk"    value={products.length}                               color="gray" />
        <StatCard icon={<FolderOpen />} label="Kategori"        value={categories?.length || 0}                       color="blue" />
        <StatCard icon={<CheckCircle />} label="Ada Harga"        value={products.filter(p => p.price).length}          color="green" />
        <StatCard icon={<AlertTriangle />} label="Tanpa Harga"     value={products.filter(p => !p.price).length}         color="yellow" />
      </div>

      {/* Batch toolbar */}
      {selectedProducts.size > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-blue-50 dark:bg-blue-900/20 border-2 border-blue-200 dark:border-blue-800 rounded-xl">
          <p className="text-sm font-semibold text-blue-900 dark:text-blue-200">
            {selectedProducts.size} produk dipilih
          </p>
          <div className="flex flex-wrap gap-2">
            {canManage && <Button variant="primary" size="sm" onClick={handleBatchCategory}><Tag className="w-4 h-4 mr-1" /> Update Kategori</Button>}
            {canManage && <Button variant="secondary" size="sm" onClick={() => handleAssignBarcodes(true)} disabled={assignBarcodes.isPending}><Barcode className="w-4 h-4 mr-1" /> {t('products.codes.assignSelected')}</Button>}
            <Button variant="secondary" size="sm" onClick={handlePrintLabels}><Printer className="w-4 h-4 mr-1" /> {t('products.labels.print')}</Button>
            {canManage && <Button variant="danger" size="sm" onClick={handleBatchDelete}><Trash2 className="w-4 h-4 mr-1" /> Hapus</Button>}
            <Button variant="outline" size="sm" onClick={clearSelection}><X className="w-4 h-4 mr-1" /> Batal</Button>
          </div>
        </div>
      )}

      {/* Filter + actions */}
      <div className="flex flex-col md:flex-row gap-2 md:gap-3">
        <input
          type="text"
          placeholder="Cari nama atau SKU..."
          value={searchTerm}
          onChange={e => setSearchTerm(e.target.value)}
          className="flex-1 px-3 py-2.5 text-sm border-2 border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors"
        />
        <div className="relative md:w-52">
          <select value={categoryFilter} onChange={(e: SelectChangeEvent) => setCategoryFilter(e.target.value)}
            className="w-full appearance-none px-3 py-2.5 pr-9 text-sm border-2 border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white font-medium focus:outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors"
          >
            <option value="">Semua Kategori</option>
            {categories?.map(cat => <option key={cat} value={cat}>{cat}</option>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
        </div>
        {canManage && (
          <>
            <Button variant="secondary" size="md" onClick={() => setIsBulkImportOpen(true)}><Upload className="w-4 h-4 mr-1" /> Import Excel</Button>
            <Button variant="secondary" size="md" onClick={() => handleAssignBarcodes(false)} disabled={assignBarcodes.isPending} title={t('products.codes.assignAllHint')}><Barcode className="w-4 h-4 mr-1" /> {t('products.codes.assignAll')}</Button>
            <Button variant="primary" size="md" onClick={handleAddNew}><Plus className="w-4 h-4 mr-1" /> Tambah</Button>
          </>
        )}
      </div>
      {myActions && !canManage && (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('products.readOnly')}</p>
      )}

      {/* Table */}
      {!isLoading && products.length === 0 ? (
        <EmptyState icon={<Package />} title="Tidak ada produk"
          description={searchTerm || categoryFilter ? 'Tidak ada produk yang cocok. Coba ubah filter.' : 'Mulai dengan menambahkan produk pertama kamu.'}
          action={
            !searchTerm && !categoryFilter
              ? (canManage ? <Button variant="primary" onClick={handleAddNew}>Tambah Produk Pertama</Button> : undefined)
              : <Button variant="secondary" onClick={() => { setSearchTerm(''); setCategoryFilter('') }}>Reset Filter</Button>
          }
        />
      ) : (
        <DataTable
          rows={products}
          pageSize={25}
          rowKey={product => product.id}
          loading={isLoading}
          title={<>{t('products.list.title')} <span className="font-normal text-gray-600 dark:text-gray-400">({products.length.toLocaleString('id-ID')})</span></>}
          footer={selectedProducts.size > 0
            ? t('products.list.selected').replace('{count}', String(selectedProducts.size)).replace('{total}', products.length.toLocaleString('id-ID'))
            : t('products.list.count').replace('{count}', products.length.toLocaleString('id-ID'))}
          rowClassName={product => selectedProducts.has(product.id) ? 'bg-[#E8F3F0] dark:bg-teal-900/20' : ''}
          columns={[
            {
              key: 'select', className: 'w-10',
              // Some rows chosen: a dash (indeterminate), as Carbon and Primer show a partial "select all".
              header: <input type="checkbox" aria-label={t('products.list.selectAll')}
                ref={(el) => { if (el) el.indeterminate = selectedProducts.size > 0 && selectedProducts.size < products.length }}
                checked={selectedProducts.size === products.length && products.length > 0} onChange={toggleSelectAll} />,
              cell: product => <input type="checkbox" aria-label={product.name}
                checked={selectedProducts.has(product.id)} onChange={() => toggleSelect(product.id)} />,
            },
            { key: 'sku', header: t('inventory.col.sku'), cell: product => product.sku, className: 'font-mono text-xs text-gray-700 dark:text-gray-300' },
            { key: 'name', header: t('products.list.col.name'), cell: product => productName(product) },
            { key: 'category', header: t('inventory.col.category'), cell: product => product.category
              ? <Pill className="bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-300">{product.category}</Pill>
              : <span className="text-xs text-gray-600">—</span> },
            { key: 'price', header: t('inventory.col.price'), align: 'right', cell: product => fmtCurrency(product.price), className: 'whitespace-nowrap font-semibold tabular-nums text-gray-900 dark:text-white' },
            ...(canManage ? [{ key: 'actions', header: t('transactions.list.col.actions'), align: 'right' as const, cell: (product: (typeof products)[number]) => productActions(product) }] : []),
          ]}
          mobile={product => (
            <div className="flex items-start gap-3">
              <input type="checkbox" aria-label={product.name} className="mt-1"
                checked={selectedProducts.has(product.id)} onChange={() => toggleSelect(product.id)} />
              <div className="min-w-0 flex-1">
                {productName(product)}
                <p className="mt-0.5 text-xs text-gray-600"><span className="font-mono">{product.sku}</span>{product.category ? ` · ${product.category}` : ''}</p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-sm font-semibold tabular-nums text-gray-900">{fmtCurrency(product.price)}</p>
                {canManage && <div className="mt-1">{productActions(product)}</div>}
              </div>
            </div>
          )}
        />
      )}

      {isModalOpen && typeDefaults && (
        <ProductFormModal product={editingProduct}
          defaultItemType={typeDefaults.defaultItemType}
          defaultStockBehavior={typeDefaults.defaultStockBehavior}
          onClose={() => { setIsModalOpen(false); setEditingProduct(null) }}
          onSuccess={() => { refetch(); setIsModalOpen(false); setEditingProduct(null) }} />
      )}
      {isBatchModalOpen && (
        <BatchUpdateCategoryModal selectedCount={selectedProducts.size} productIds={Array.from(selectedProducts)} categories={categories || []}
          onClose={() => setIsBatchModalOpen(false)}
          onSuccess={() => { refetch(); setIsBatchModalOpen(false); setSelectedProducts(new Set()) }} />
      )}
      {isBulkImportOpen && (
        <BulkImportModal onClose={() => setIsBulkImportOpen(false)}
          onSuccess={() => { refetch(); setIsBulkImportOpen(false) }} />
      )}
      {isBatchDeleteOpen && (
        <BatchDeleteModal selectedCount={selectedProducts.size} productIds={Array.from(selectedProducts)} products={products.filter(p => selectedProducts.has(p.id))}
          onClose={() => setIsBatchDeleteOpen(false)}
          onSuccess={() => { refetch(); setIsBatchDeleteOpen(false); setSelectedProducts(new Set()) }} />
      )}
    </div>
  )
}
