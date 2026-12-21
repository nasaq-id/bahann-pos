'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Barcode, Camera, CheckCircle2, ScanBarcode, Undo2 } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Banner } from '@/components/ui/Banner'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { ErrorState } from '@/components/ui/ErrorState'
import { FilterRow, FilterSearch, FilterSelect } from '@/components/ui/FilterBar'
import { BarcodeScanner } from '@/components/barcode/BarcodeScanner'
import { useToast } from '@/components/ui/Toast'
import { useBarcodeWedge } from '@/hooks/useBarcodeWedge'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { trpc } from '@/lib/trpc/client'
import { barcodeErrorText } from '@/lib/products/barcodeErrors'
import { friendlyError } from '@/lib/errors/friendlyError'

/** Rows drawn at once; the filters narrow a big catalogue down. */
const SHOWN = 150

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

interface Row {
  id: string
  name: string
  sku: string
  barcode: string | null
  category: string | null
}

/**
 * Pasang Barcode: the shop walks along its shelves with the USB scanner (or a phone camera) and gives each item the
 * code printed on its box. One item is "ready"; a scan puts the code on it (products.assignBarcode) and the next
 * item without a code becomes ready, so a shelf goes one scan per item. The last scan can be undone. Items that
 * have no printed code get store codes for labels with "Buat barcode kosong" (product.manage).
 */
export default function ProductBarcodesPage() {
  const { t } = useLanguage()
  const router = useRouter()
  const { showToast } = useToast()
  const utils = trpc.useUtils()

  const { data, isLoading, error, refetch } = trpc.products.getAll.useQuery({ all: true })
  const { data: myActions } = trpc.products.myActions.useQuery()
  const canManage = !!myActions?.canManage
  const assign = trpc.products.assignBarcode.useMutation()
  const clear = trpc.products.clearBarcode.useMutation()
  const assignMissing = trpc.products.assignMissingBarcodes.useMutation()

  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [mode, setMode] = useState<'missing' | 'all'>('missing')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ tone: 'danger' | 'info'; text: string } | null>(null)
  const [last, setLast] = useState<{ id: string; name: string; code: string } | null>(null)
  const [replace, setReplace] = useState<{ row: Row; code: string } | null>(null)
  const [removing, setRemoving] = useState<Row | null>(null)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [makeAllOpen, setMakeAllOpen] = useState(false)
  // Rows keep their place while the code on them changes, so the list does not jump under the scanner.
  const [doneHere, setDoneHere] = useState<Set<string>>(new Set())
  const listRef = useRef<HTMLUListElement>(null)

  const all: Row[] = (data?.products ?? [])
    .filter((p) => p.item_type !== 'SERVICE')
    .map((p) => ({ id: p.id, name: p.name, sku: p.sku, barcode: p.barcode || null, category: p.category ?? null }))
  const withCode = all.filter((p) => p.barcode).length
  const categories = [...new Set(all.map((p) => p.category).filter((c): c is string => !!c))].sort()

  const words = norm(search).split(' ').filter(Boolean)
  const rows = all
    .filter((p) => mode === 'all' || !p.barcode || doneHere.has(p.id))
    .filter((p) => !category || p.category === category)
    .filter((p) => words.length === 0 || words.every((w) => norm(`${p.name} ${p.sku} ${p.barcode ?? ''}`).includes(w)))
    .sort((a, b) => (a.category ?? '').localeCompare(b.category ?? '') || a.name.localeCompare(b.name))
  const shown = rows.slice(0, SHOWN)
  // The item picked, or else the first one still without a code (first load, a new filter).
  const currentId =
    activeId && rows.some((r) => r.id === activeId) ? activeId : (rows.find((r) => !r.barcode)?.id ?? null)
  const active = rows.find((r) => r.id === currentId) ?? null

  useEffect(() => {
    if (!currentId) return
    listRef.current?.querySelector(`[data-row="${currentId}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [currentId])

  /** The cached list learns the new code without reading 1,400 items again. */
  const patch = (id: string, barcode: string | null) =>
    utils.products.getAll.setData({ all: true }, (old) =>
      old ? { ...old, products: old.products.map((p) => (p.id === id ? { ...p, barcode } : p)) } : old,
    )

  const nextAfter = (id: string) => {
    const at = rows.findIndex((r) => r.id === id)
    return rows.slice(at + 1).find((r) => !r.barcode) ?? rows.find((r) => !r.barcode && r.id !== id) ?? null
  }

  const save = async (row: Row, code: string, replacing = false) => {
    setMessage(null)
    try {
      const saved = await assign.mutateAsync({ productId: row.id, barcode: code, replace: replacing })
      patch(row.id, saved.barcode)
      setDoneHere((s) => new Set(s).add(row.id))
      setLast({ id: row.id, name: row.name, code: saved.barcode })
      setActiveId(nextAfter(row.id)?.id ?? null)
    } catch (err) {
      setMessage({ tone: 'danger', text: barcodeErrorText(err, t) })
    }
  }

  const onScan = (raw: string) => {
    setCameraOpen(false)
    const code = raw.trim()
    if (!code || assign.isPending) return
    if (!active) {
      setMessage({ tone: 'info', text: t('products.barcodes.pickHint') })
      return
    }
    if (active.barcode === code) return
    if (active.barcode) {
      if (!canManage) setMessage({ tone: 'danger', text: t('products.barcodes.error.forbidden') })
      else setReplace({ row: active, code })
      return
    }
    void save(active, code)
  }
  // A scan lands here wherever the cursor is, the search field included (its text is put back).
  useBarcodeWedge(onScan, !cameraOpen && !replace && !removing && !makeAllOpen, { inFields: true })

  const undo = async () => {
    if (!last) return
    try {
      await clear.mutateAsync({ productId: last.id, expect: last.code })
      patch(last.id, null)
      showToast(t('products.barcodes.undone').replace('{code}', last.code).replace('{name}', last.name), 'info')
      setActiveId(last.id)
      setLast(null)
    } catch (err) {
      setMessage({ tone: 'danger', text: barcodeErrorText(err, t) })
    }
  }

  const remove = async () => {
    if (!removing?.barcode) return
    try {
      await clear.mutateAsync({ productId: removing.id, expect: removing.barcode })
      patch(removing.id, null)
      showToast(
        t('products.barcodes.undone').replace('{code}', removing.barcode).replace('{name}', removing.name),
        'info',
      )
    } catch (err) {
      setMessage({ tone: 'danger', text: barcodeErrorText(err, t) })
    }
    setRemoving(null)
  }

  const makeAll = async () => {
    try {
      const { count } = await assignMissing.mutateAsync(undefined)
      showToast(t('products.codes.assigned').replace('{n}', String(count)), count ? 'success' : 'info')
      await refetch()
    } catch (err) {
      showToast(friendlyError(err, t('products.codes.failed')), 'error')
    }
    setMakeAllOpen(false)
  }

  const percent = all.length ? Math.round((withCode / all.length) * 100) : 0

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('products.barcodes.title')}
        subtitle={t('products.barcodes.subtitle')}
        action={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => router.push('/products')}
              iconLeft={<ArrowLeft className="h-4 w-4" aria-hidden />}
            >
              {t('sidebar.masterData.products')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCameraOpen(true)}
              iconLeft={<Camera className="h-4 w-4" aria-hidden />}
            >
              {t('products.barcodes.camera')}
            </Button>
            {canManage && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setMakeAllOpen(true)}
                title={t('products.codes.assignAllHint')}
                iconLeft={<Barcode className="h-4 w-4" aria-hidden />}
              >
                {t('products.codes.assignAll')}
              </Button>
            )}
          </>
        }
      />

      <div className="glass-panel rounded-3xl border border-border bg-white p-4 md:p-5" data-testid="barcode-progress">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-semibold text-fg">
            {t('products.barcodes.progress')
              .replace('{done}', withCode.toLocaleString('id-ID'))
              .replace('{total}', all.length.toLocaleString('id-ID'))}
          </p>
          <span className="text-sm font-semibold text-primary">{percent}%</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-surface-soft">
          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${percent}%` }} />
        </div>
        {last && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-primary-soft px-3 py-2 text-sm text-primary-hover">
            <span className="flex min-w-0 items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
              <span className="min-w-0 truncate" data-testid="barcode-last">
                {t('products.barcodes.saved').replace('{code}', last.code).replace('{name}', last.name)}
              </span>
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void undo()}
              loading={clear.isPending}
              iconLeft={<Undo2 className="h-4 w-4" aria-hidden />}
            >
              {t('products.barcodes.undo')}
            </Button>
          </div>
        )}
      </div>

      {message && <Banner tone={message.tone}>{message.text}</Banner>}

      <FilterRow>
        <FilterSearch value={search} onChange={setSearch} placeholder={t('products.barcodes.filter.search')} />
        <FilterSelect
          value={category}
          onChange={setCategory}
          placeholder={t('products.barcodes.filter.allCategories')}
          ariaLabel={t('products.barcodes.filter.allCategories')}
          options={categories.map((c) => ({ value: c, label: c }))}
        />
        <FilterSelect
          // The empty value (the select's own first line) is "without a barcode", so it is listed once.
          value={mode === 'all' ? 'all' : ''}
          onChange={(v) => {
            setMode(v === 'all' ? 'all' : 'missing')
            setDoneHere(new Set())
          }}
          placeholder={t('products.barcodes.filter.missing')}
          ariaLabel={t('products.barcodes.filter.missing')}
          options={[{ value: 'all', label: t('products.barcodes.filter.all') }]}
        />
      </FilterRow>

      {error ? (
        <ErrorState onRetry={() => void refetch()} />
      ) : isLoading ? (
        <div className="h-40 animate-pulse rounded-3xl bg-surface-soft" />
      ) : rows.length === 0 ? (
        <div className="rounded-3xl border border-border bg-white px-4 py-10 text-center text-sm text-muted">
          {t('products.barcodes.none')}
        </div>
      ) : (
        <ul
          ref={listRef}
          className="divide-y divide-border overflow-hidden rounded-3xl border border-border bg-white"
          data-testid="barcode-list"
        >
          {shown.map((row) => {
            const isActive = row.id === currentId
            return (
              <li key={row.id} data-row={row.id}>
                <div
                  className={`flex min-h-14 items-center gap-3 px-4 py-2 ${isActive ? 'bg-primary-soft' : 'hover:bg-surface-soft'}`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveId(row.id)
                      setMessage(null)
                    }}
                    aria-pressed={isActive}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <ScanBarcode
                      className={`h-5 w-5 shrink-0 ${isActive ? 'text-primary' : 'text-muted'}`}
                      aria-hidden
                    />
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-fg">{row.name}</span>
                      <span className="block text-xs text-muted">
                        {row.sku}
                        {row.category ? ` · ${row.category}` : ''}
                      </span>
                      {isActive && (
                        <span className="mt-0.5 block text-xs font-semibold text-primary">
                          {assign.isPending ? t('products.barcodes.saving') : t('products.barcodes.waiting')}
                        </span>
                      )}
                    </span>
                  </button>
                  <span
                    className={`shrink-0 font-mono text-sm ${row.barcode ? 'text-fg' : 'text-muted'}`}
                    data-testid={`barcode-of-${row.sku}`}
                  >
                    {row.barcode ?? t('products.barcodes.noBarcode')}
                  </span>
                  {row.barcode && canManage && (
                    <button
                      type="button"
                      onClick={() => setRemoving(row)}
                      className="shrink-0 rounded-full px-2 py-1 text-xs text-muted hover:bg-danger-bg hover:text-danger"
                    >
                      {t('products.barcodes.remove')}
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {cameraOpen && <BarcodeScanner onScan={onScan} onClose={() => setCameraOpen(false)} />}

      <ConfirmModal
        isOpen={!!replace}
        onClose={() => setReplace(null)}
        onConfirm={() => {
          if (replace) void save(replace.row, replace.code, true)
          setReplace(null)
        }}
        title={t('products.barcodes.replace.title')}
        message={
          replace
            ? t('products.barcodes.replace.body')
                .replace('{name}', replace.row.name)
                .replace('{old}', replace.row.barcode ?? '')
                .replace('{code}', replace.code)
            : null
        }
        confirmLabel={t('products.barcodes.replace.confirm')}
      />
      <ConfirmModal
        isOpen={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={() => void remove()}
        loading={clear.isPending}
        danger
        title={t('products.barcodes.remove')}
        message={removing ? `${removing.name} · ${removing.barcode}` : null}
        confirmLabel={t('products.barcodes.remove')}
      />
      <ConfirmModal
        isOpen={makeAllOpen}
        onClose={() => setMakeAllOpen(false)}
        onConfirm={() => void makeAll()}
        loading={assignMissing.isPending}
        title={t('products.codes.assignAll')}
        message={t('products.codes.assignAllHint')}
        confirmLabel={t('products.codes.assignAll')}
      />
    </div>
  )
}
