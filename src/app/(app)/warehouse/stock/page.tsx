'use client'

import { useCallback, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowDownToLine, ArrowRight, ArrowUpFromLine, History, Minus, Package, Plus, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { FilterSelect } from '@/components/ui/FilterBar'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'
import { formatDateTime } from '@/lib/utils'
import { useSoleOutlet } from '@/hooks/useSoleOutlet'

type Mode = 'receive' | 'adjustment'

/** Why stock is taken out by hand; kept on the stock movement (migration 075). Like Square's adjustment reasons. */
const OUT_REASONS = ['Rusak', 'Hilang', 'Expired', 'Retur ke supplier', 'Koreksi hitung', 'Pemakaian sendiri'] as const
const QUICK_IN = [1, 5, 10, 12, 24]
const QUICK_OUT = [1, 2, 5]

const initials = (name: string) => (name.match(/\p{L}[\p{L}\p{N}]*/gu) ?? []).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'

/**
 * Stock in or out by hand, as one action: what (goods in or taken out), which item, how many, why, and the level
 * before and after; items running low sit beside it with a button that starts goods in for them. Sales take stock
 * out on their own.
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
  const { data: latest, isFetching: latestLoading, refetch: refetchLatest } = trpc.stock.getLatest.useQuery(
    { productId, outletId }, { enabled: !!productId && !!outletId },
  )
  const { data: lowStock, refetch: refetchLow } = trpc.dashboard.getLowStock.useQuery({ threshold: 10 })
  const { data: recent, refetch: refetchRecent } = trpc.stock.getMovements.useQuery(
    { source: 'warehouse', limit: 5, ...(outletId ? { outletId } : {}) },
  )
  const utils = trpc.useUtils()
  const record = trpc.stock.record.useMutation()

  const current = latest?.stockAkhir ?? stockOf(productId) ?? 0
  const delta = mode === 'receive' ? qty : -qty
  const after = current + delta
  const reasonText = mode === 'adjustment' ? (reason === 'Lainnya' ? otherReason.trim() : reason) : note.trim()

  const missing = !outletId ? 'Pilih outlet' : !product ? 'Pilih barang' : qty <= 0 ? 'Isi jumlahnya'
    : mode === 'adjustment' && !reasonText ? 'Pilih alasannya' : after < 0 ? `Stok tinggal ${current}` : null

  const matches = (() => {
    const q = search.trim().toLowerCase()
    const list = q ? products.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '').toLowerCase() === q) : products
    return list.slice(0, 8)
  })()

  const pick = (id: string) => {
    setProductId(id)
    setSearch('')
    setPickerOpen(false)
    setTimeout(() => { qtyRef.current?.focus(); qtyRef.current?.select() }, 50)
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
    try {
      const res = await record.mutateAsync({
        productId, outletId, kind: mode,
        stockIn: mode === 'receive' ? qty : 0,
        stockOut: mode === 'adjustment' ? qty : 0,
        ...(reasonText ? { reason: reasonText } : {}),
      })
      showToast(`${product.name}: stok ${res.previousStock} → ${res.newStock}`, 'success')
      setQty(0)
      setNote('')
      setReason('')
      setOtherReason('')
      refetchLatest(); refetchLow(); refetchRecent()
      utils.stock.getInventoryList.invalidate()
    } catch (err) {
      showToast(friendlyError(err, 'Gagal menyimpan stok'), 'error')
    }
  }

  const quick = mode === 'receive' ? QUICK_IN : QUICK_OUT
  const panel = 'glass-surface rounded-2xl border border-neutral-200 bg-white shadow-[0_1px_0_rgba(28,25,23,0.04)]'

  return (
    <div className="space-y-4 md:space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-neutral-500">Gudang</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-neutral-950 md:text-3xl">Catat Stok</h1>
          <p className="mt-1 text-sm text-neutral-600">Barang datang atau kurangi stok. Penjualan mengurangi stok otomatis.</p>
        </div>
        <Link href="/warehouse/movements"
          className="inline-flex items-center gap-2 self-start rounded-full border border-neutral-200 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 hover:border-neutral-300 sm:self-auto">
          <History className="h-4 w-4" /> Riwayat pergerakan
        </Link>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:gap-5">
        {/* The action */}
        <div ref={formRef} className={`${panel} scroll-mt-4 p-4 md:p-6`}>
          {/* What: goods in or taken out */}
          <div role="tablist" aria-label="Jenis pencatatan" className="grid grid-cols-2 gap-1 rounded-full bg-neutral-100 p-1">
            {([['receive', 'Barang datang', ArrowDownToLine], ['adjustment', 'Kurangi stok', ArrowUpFromLine]] as const).map(([m, label, Icon]) => (
              <button key={m} role="tab" aria-selected={mode === m} type="button"
                onClick={() => { setMode(m); setQty(0) }}
                className={`flex h-11 items-center justify-center gap-2 text-sm font-semibold transition-colors ${mode === m ? (m === 'receive' ? 'bg-[#0F5F56] text-white shadow-sm' : 'bg-[#9A3412] text-white shadow-sm') : 'text-neutral-700 hover:text-neutral-950'}`}>
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
          </div>

          <div className="mt-5 space-y-5">
            {outlets.length > 1 && (
              <div>
                <p className="mb-2 text-sm font-semibold text-neutral-900">Outlet</p>
                <FilterSelect value={outletId} onChange={setOutletId} options={outlets.map((o) => ({ value: o.id, label: o.name }))} placeholder="Pilih outlet" />
              </div>
            )}

            {/* Which item */}
            <div>
              <p className="mb-2 text-sm font-semibold text-neutral-900">Barang</p>
              {product && !pickerOpen ? (
                <div className="flex items-center gap-3 rounded-2xl border border-[#0F5F56]/25 bg-[#F1F8F6] p-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white text-sm font-extrabold text-[#0F5F56]">{initials(product.name)}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-neutral-950">{product.name}</p>
                    <p className="truncate text-xs text-neutral-600">{product.sku}{product.category ? ` · ${product.category}` : ''}</p>
                  </div>
                  <button type="button" onClick={() => { setPickerOpen(true); setSearch('') }}
                    className="shrink-0 border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:border-neutral-400">Ganti</button>
                </div>
              ) : (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-[22px] h-4 w-4 -translate-y-1/2 text-neutral-500" />
                  <input value={search} onChange={(e) => { setSearch(e.target.value); setPickerOpen(true) }} onFocus={() => setPickerOpen(true)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && matches.length > 0) { e.preventDefault(); pick(matches[0].id) } if (e.key === 'Escape') setPickerOpen(false) }}
                    placeholder={productsLoading ? 'Memuat barang…' : 'Cari nama, SKU, atau scan barcode'} aria-label="Cari barang"
                    className="h-11 w-full border border-neutral-200 bg-[#F8F9F9] pl-10 pr-10 text-sm text-neutral-900 focus:border-[#0F5F56] focus:bg-white focus:outline-none" />
                  {product && (
                    <button type="button" onClick={() => setPickerOpen(false)} aria-label="Tutup pencarian"
                      className="absolute right-2 top-[22px] flex h-7 w-7 -translate-y-1/2 items-center justify-center text-neutral-500 hover:bg-neutral-100"><X className="h-4 w-4" /></button>
                  )}
                  {pickerOpen && (
                    <ul role="listbox" className="mt-2 max-h-72 divide-y divide-neutral-100 overflow-y-auto rounded-2xl border border-neutral-200 bg-white">
                      {matches.length === 0 ? (
                        <li className="px-4 py-6 text-center text-sm text-neutral-600">Barang tidak ditemukan</li>
                      ) : matches.map((p) => {
                        const s = stockOf(p.id)
                        return (
                          <li key={p.id}>
                            <button type="button" role="option" aria-selected={p.id === productId} onClick={() => pick(p.id)}
                              className="btn-tile flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-[#F1F8F6]">
                              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-[11px] font-extrabold text-neutral-700">{initials(p.name)}</span>
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-semibold text-neutral-900">{p.name}</span>
                                <span className="block truncate text-xs text-neutral-600">{p.sku}</span>
                              </span>
                              {s !== undefined && (
                                <span className={`shrink-0 text-xs font-semibold tabular-nums ${s <= 0 ? 'text-red-700' : s <= 10 ? 'text-amber-800' : 'text-neutral-700'}`}>Stok {s}</span>
                              )}
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* How many */}
            <div>
              <p className="mb-2 text-sm font-semibold text-neutral-900">{mode === 'receive' ? 'Jumlah datang' : 'Jumlah dikurangi'}</p>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setQty((q) => Math.max(0, q - 1))} aria-label="Kurangi satu"
                    className="flex h-12 w-12 items-center justify-center border border-neutral-300 bg-white text-neutral-800 hover:border-neutral-400"><Minus className="h-5 w-5" /></button>
                  <input ref={qtyRef} type="number" inputMode="numeric" min={0} value={qty || ''} placeholder="0" aria-label="Jumlah"
                    onChange={(e) => setQty(Math.max(0, parseInt(e.target.value) || 0))}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit() } }}
                    className="h-12 w-24 border border-neutral-300 bg-white text-center text-xl font-bold text-neutral-950 tabular-nums focus:border-[#0F5F56] focus:outline-none" />
                  <button type="button" onClick={() => setQty((q) => q + 1)} aria-label="Tambah satu"
                    className="flex h-12 w-12 items-center justify-center bg-[#0F5F56] text-white hover:bg-[#0B4F48]"><Plus className="h-5 w-5" /></button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {quick.map((n) => (
                    <button key={n} type="button" onClick={() => setQty((q) => q + n)}
                      className="border border-neutral-200 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-800 hover:border-[#0F5F56]/40">+{n}</button>
                  ))}
                </div>
              </div>
            </div>

            {/* Why */}
            {mode === 'adjustment' ? (
              <div>
                <p className="mb-2 text-sm font-semibold text-neutral-900">Alasan</p>
                <div className="flex flex-wrap gap-1.5">
                  {[...OUT_REASONS, 'Lainnya'].map((r) => (
                    <button key={r} type="button" onClick={() => setReason(r)} aria-pressed={reason === r}
                      className={`border px-3.5 py-2 text-sm font-medium transition-colors ${reason === r ? 'border-[#9A3412] bg-[#9A3412] text-white' : 'border-neutral-200 bg-white text-neutral-800 hover:border-neutral-300'}`}>{r}</button>
                  ))}
                </div>
                {reason === 'Lainnya' && (
                  <input value={otherReason} onChange={(e) => setOtherReason(e.target.value)} maxLength={200} placeholder="Tulis alasannya" aria-label="Alasan lainnya"
                    className="mt-2 h-11 w-full border border-neutral-200 bg-white px-4 text-sm focus:border-[#0F5F56] focus:outline-none" />
                )}
              </div>
            ) : (
              <div>
                <p className="mb-2 text-sm font-semibold text-neutral-900">Catatan <span className="font-normal text-neutral-600">(opsional)</span></p>
                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="Supplier atau nomor faktur" aria-label="Catatan"
                  className="h-11 w-full border border-neutral-200 bg-white px-4 text-sm focus:border-[#0F5F56] focus:outline-none" />
              </div>
            )}

            {/* Before and after, then the one button */}
            <div className="rounded-2xl border border-neutral-200 bg-[#F8F9F9] p-4">
              <div className="flex items-center justify-center gap-4 sm:gap-6">
                <div className="text-center">
                  <p className="text-xs font-medium text-neutral-600">Stok sekarang</p>
                  <p className="text-3xl font-bold text-neutral-950 tabular-nums">{product && outletId ? (latestLoading && !latest ? '…' : current) : '–'}</p>
                </div>
                <ArrowRight className={`h-6 w-6 shrink-0 ${mode === 'receive' ? 'text-[#0F5F56]' : 'text-[#9A3412]'}`} />
                <div className="text-center">
                  <p className="text-xs font-medium text-neutral-600">Sesudah</p>
                  <p className={`text-3xl font-bold tabular-nums ${after < 0 ? 'text-red-700' : mode === 'receive' ? 'text-[#0F5F56]' : 'text-[#9A3412]'}`}>{product && outletId ? after : '–'}</p>
                </div>
              </div>
            </div>
            <div>
              <Button type="button" variant="primary" fullWidth onClick={submit} disabled={!!missing || record.isPending}
                className={`!min-h-[56px] !text-base !font-bold ${mode === 'adjustment' ? '!border-[#9A3412] !bg-[#9A3412] hover:!bg-[#7C2D12]' : ''}`}>
                {record.isPending ? 'Menyimpan…' : mode === 'receive' ? `Tambah ${qty || ''} ke stok`.replace('  ', ' ') : `Kurangi ${qty || ''} dari stok`.replace('  ', ' ')}
              </Button>
              {missing && <p className="mt-2 text-center text-xs text-neutral-600">{missing}</p>}
            </div>
          </div>
        </div>

        {/* Beside it: what is running low, and what was just recorded */}
        <div className="space-y-4">
          <div className={`${panel} p-4 md:p-5`}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-950">Perlu diisi ulang</h2>
              {lowStock && lowStock.length > 0 && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700">{lowStock.length}</span>}
            </div>
            {!lowStock ? (
              <p className="text-sm text-neutral-600">Memuat…</p>
            ) : lowStock.length === 0 ? (
              <p className="text-sm text-neutral-600">Semua stok aman.</p>
            ) : (
              <ul className="divide-y divide-neutral-100">
                {lowStock.slice(0, 8).map((s) => (
                  <li key={`${s.productId}-${s.outletId}`} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-neutral-900">{s.productName}</p>
                      <p className="truncate text-xs text-neutral-600">{s.productSku}{outlets.length > 1 ? ` · ${s.outletName}` : ''}</p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${s.currentStock <= 0 ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>
                      {s.currentStock <= 0 ? 'Habis' : `Sisa ${s.currentStock}`}
                    </span>
                    <button type="button" onClick={() => restock(s.productId, s.outletId)}
                      className="shrink-0 border border-[#0F5F56]/30 bg-white px-3 py-1.5 text-xs font-semibold text-[#0F5F56] hover:bg-[#0F5F56] hover:text-white">Isi</button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={`${panel} p-4 md:p-5`}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-neutral-950">Baru dicatat</h2>
              <Link href="/warehouse/movements" className="text-xs font-semibold text-[#0F5F56] hover:underline">Lihat semua</Link>
            </div>
            {!recent ? (
              <p className="text-sm text-neutral-600">Memuat…</p>
            ) : recent.movements.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-neutral-600"><Package className="h-4 w-4" /> Belum ada pencatatan stok.</p>
            ) : (
              <ul className="divide-y divide-neutral-100">
                {recent.movements.map((m) => {
                  const isIn = m.movement_type === 'IN'
                  return (
                    <li key={m.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-neutral-900">{m.product?.name ?? '–'}</p>
                        <p className="truncate text-xs text-neutral-600">
                          {[m.reference_type ? t(`movements.reference.${m.reference_type}`) : null, m.reason, formatDateTime(m.created_at)].filter(Boolean).join(' · ')}
                        </p>
                      </div>
                      <span className={`shrink-0 text-sm font-bold tabular-nums ${isIn ? 'text-[#0F5F56]' : 'text-[#9A3412]'}`}>{isIn ? '+' : '−'}{m.quantity}</span>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
