'use client'

import { useEffect, useRef, useState } from 'react'
import type { inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from '@/server/routers/_app'
import { ClipboardCheck, FileSpreadsheet, ScanLine } from 'lucide-react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Banner } from '@/components/ui/Banner'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { FilterRow, FilterSearch, FilterSelect } from '@/components/ui/FilterBar'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useToast } from '@/components/ui/Toast'
import { formatDateTime } from '@/lib/utils'
import { friendlyError } from '@/lib/errors/friendlyError'
import { businessDate } from '@/lib/business/timezone'
import { opnameDifference, parseCount } from '@/domain/stock/opname'
import { scanFeedback } from '@/lib/scanFeedback'

type Status = 'counting' | 'posted' | 'cancelled'
const STATUS_PILL: Record<Status, string> = {
  counting: 'bg-warning-bg text-warning',
  posted: 'bg-success-bg text-success',
  cancelled: 'bg-surface-muted text-muted',
}

const n = (value: number) => value.toLocaleString('id-ID')

function Difference({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted">—</span>
  const color = value > 0 ? 'text-success' : value < 0 ? 'text-danger' : 'text-muted'
  return <span className={`font-bold tabular-nums ${color}`}>{value > 0 ? `+${n(value)}` : n(value)}</span>
}

/**
 * Stock opname: count what is on the shelves of one outlet and set the stock to it. A count stays open while the
 * products are counted (the store keeps selling), each count is saved as it is typed, and posting sets every counted
 * product at once; products not counted keep their stock. Server: src/server/routers/stockOpname.ts, migration 089.
 */
export default function StockOpnamePage() {
  const { t } = useLanguage()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  return selectedId ? (
    <OpnameDetail id={selectedId} onBack={() => setSelectedId(null)} />
  ) : (
    <OpnameList onOpen={setSelectedId} title={t('opname.title')} />
  )
}

function OpnameList({ onOpen, title }: { onOpen: (id: string) => void; title: string }) {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [pickedOutletId, setOutletId] = useState('')
  const [starting, setStarting] = useState(false)
  const [note, setNote] = useState('')
  const { data: outletsResponse } = trpc.outlets.getAll.useQuery()
  const outlets = outletsResponse?.outlets || []
  // One outlet: nothing to pick.
  const outletId = pickedOutletId || (outlets.length === 1 ? outlets[0].id : '')
  const list = trpc.stockOpname.list.useQuery({ outletId: outletId || undefined })
  const open = trpc.stockOpname.open.useMutation()
  const counts = list.data ?? []
  const openHere = outletId ? counts.find((c) => c.status === 'counting') : undefined

  const start = async () => {
    try {
      const { id } = await open.mutateAsync({ outletId, note: note.trim() || undefined })
      setStarting(false)
      setNote('')
      onOpen(id)
    } catch (err) {
      showToast(friendlyError(err, t('opname.failed')), 'error')
      list.refetch()
    }
  }

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={title}
        subtitle={t('opname.subtitle')}
        action={
          openHere ? (
            <Button onClick={() => onOpen(openHere.id)} iconLeft={<ClipboardCheck className="h-4 w-4" aria-hidden />}>
              {t('opname.continue')}
            </Button>
          ) : (
            <Button
              onClick={() => setStarting(true)}
              disabled={!outletId}
              iconLeft={<ClipboardCheck className="h-4 w-4" aria-hidden />}
            >
              {t('opname.start')}
            </Button>
          )
        }
      />

      {outlets.length > 1 && (
        <FilterRow>
          <FilterSelect
            value={outletId}
            onChange={setOutletId}
            placeholder={t('opname.pickOutlet')}
            ariaLabel={t('inventory.col.outlet')}
            options={outlets.map((o) => ({ value: o.id, label: o.name }))}
            className="md:w-64"
          />
        </FilterRow>
      )}

      {list.error ? (
        <div className="rounded-xl border border-border bg-white">
          <ErrorState onRetry={() => list.refetch()} />
        </div>
      ) : !list.isLoading && counts.length === 0 ? (
        <div className="rounded-xl border border-border bg-white">
          <EmptyState icon={<ClipboardCheck />} title={t('opname.emptyTitle')} description={t('opname.emptyBody')} />
        </div>
      ) : (
        <DataTable
          rows={counts}
          rowKey={(c) => c.id}
          loading={list.isLoading}
          pageSize={25}
          title={t('opname.history')}
          onRowClick={(c) => onOpen(c.id)}
          columns={[
            {
              key: 'date',
              header: t('opname.col.started'),
              cell: (c) => <span className="whitespace-nowrap text-fg">{formatDateTime(c.createdAt)}</span>,
            },
            { key: 'outlet', header: t('inventory.col.outlet'), cell: (c) => c.outletName },
            {
              key: 'status',
              header: t('inventory.col.status'),
              cell: (c) => <Pill className={STATUS_PILL[c.status]}>{t(`opname.status.${c.status}`)}</Pill>,
            },
            {
              key: 'counted',
              header: t('opname.col.counted'),
              align: 'right',
              cell: (c) => (c.linesCount === null ? '—' : n(c.linesCount)),
            },
            {
              key: 'changed',
              header: t('opname.col.changed'),
              align: 'right',
              cell: (c) => (c.linesChanged === null ? '—' : n(c.linesChanged)),
            },
            {
              key: 'units',
              header: t('opname.col.units'),
              align: 'right',
              cell: (c) =>
                c.status === 'posted' ? (
                  <span className="whitespace-nowrap tabular-nums">
                    <span className="text-success">+{n(c.unitsIn ?? 0)}</span> /{' '}
                    <span className="text-danger">−{n(c.unitsOut ?? 0)}</span>
                  </span>
                ) : (
                  '—'
                ),
            },
            { key: 'by', header: t('opname.col.by'), cell: (c) => c.postedBy ?? c.createdBy ?? '—', from: 'lg' },
          ]}
          mobile={(c) => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-fg">{formatDateTime(c.createdAt)}</p>
                <p className="text-xs text-muted">{c.outletName}</p>
              </div>
              <Pill className={STATUS_PILL[c.status]}>{t(`opname.status.${c.status}`)}</Pill>
            </div>
          )}
        />
      )}

      <ConfirmModal
        isOpen={starting}
        onClose={() => setStarting(false)}
        onConfirm={start}
        title={t('opname.startTitle')}
        message={t('opname.startBody').replace('{outlet}', outlets.find((o) => o.id === outletId)?.name ?? '')}
        confirmLabel={t('opname.start')}
        loading={open.isPending}
      >
        <label className="block text-sm font-semibold text-fg" htmlFor="opname-note">
          {t('opname.note')}
        </label>
        <input
          id="opname-note"
          value={note}
          maxLength={300}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('opname.notePlaceholder')}
          className="mt-1 h-12 w-full rounded-lg border border-border bg-white px-3 text-base text-fg"
        />
      </ConfirmModal>
    </div>
  )
}

type Filter = 'all' | 'todo' | 'done' | 'diff'

function OpnameDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const detail = trpc.stockOpname.get.useQuery({ id })
  const opname = detail.data
  const counting = opname?.status === 'counting'
  const inventory = trpc.stock.getInventoryList.useQuery(
    { outletId: opname?.outletId },
    { enabled: Boolean(opname?.outletId) && counting },
  )
  const setCount = trpc.stockOpname.setCount.useMutation()
  const post = trpc.stockOpname.post.useMutation()
  const cancel = trpc.stockOpname.cancel.useMutation()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [confirm, setConfirm] = useState<'post' | 'cancel' | null>(null)
  const [exporting, setExporting] = useState(false)
  // What was typed for each product, kept here so the list answers at once; the server has the saved value.
  // onNotes: what the outlet's open service notes held of the product when it was counted (on motors, not on the shelf).
  const [counts, setCounts] = useState<
    Record<string, { counted: number; systemAtCount: number | null; onNotes: number }>
  >({})
  const [saving, setSaving] = useState<Record<string, 'saving' | 'error'>>({})
  const seeded = useRef<string | null>(null)

  useEffect(() => {
    if (!opname || seeded.current === opname.id) return
    seeded.current = opname.id
    setCounts(
      Object.fromEntries(
        opname.lines.map((l) => [
          l.productId,
          { counted: l.counted, systemAtCount: l.systemAtCount, onNotes: l.onNotesAtCount },
        ]),
      ),
    )
  }, [opname])

  if (detail.error) {
    return (
      <div className="rounded-xl border border-border bg-white">
        <ErrorState onRetry={() => detail.refetch()} />
      </div>
    )
  }
  if (!opname) return <div className="p-6 text-sm text-muted">{t('opname.loading')}</div>

  const save = async (productId: string, value: number | null) => {
    setSaving((s) => ({ ...s, [productId]: 'saving' }))
    try {
      const result = await setCount.mutateAsync({ opnameId: opname.id, productId, counted: value })
      setCounts((c) => {
        const next = { ...c }
        if (result.counted === null) delete next[productId]
        else
          next[productId] = {
            counted: result.counted,
            systemAtCount: result.systemAtCount,
            onNotes: result.onNotesAtCount,
          }
        return next
      })
      setSaving((s) => {
        const next = { ...s }
        delete next[productId]
        return next
      })
    } catch (err) {
      setSaving((s) => ({ ...s, [productId]: 'error' }))
      showToast(friendlyError(err, t('opname.saveFailed')), 'error')
      if (String((err as Error)?.message).includes('OPNAME_NOT_OPEN')) detail.refetch()
    }
  }

  const finish = async (kind: 'post' | 'cancel') => {
    try {
      if (kind === 'post') {
        const r = await post.mutateAsync({ opnameId: opname.id })
        showToast(
          t('opname.posted').replace('{count}', n(r.linesCount)).replace('{changed}', n(r.linesChanged)),
          'success',
        )
      } else {
        await cancel.mutateAsync({ opnameId: opname.id })
        showToast(t('opname.cancelled'), 'success')
      }
      setConfirm(null)
      await Promise.all([
        detail.refetch(),
        utils.stockOpname.list.invalidate(),
        utils.stock.getInventoryList.invalidate(),
      ])
    } catch (err) {
      showToast(friendlyError(err, t('opname.failed')), 'error')
      setConfirm(null)
      detail.refetch()
    }
  }

  const header = (
    <PageHeader
      title={`${t('opname.title')} · ${opname.outletName}`}
      subtitle={
        <>
          {t(`opname.status.${opname.status}`)} ·{' '}
          {t('opname.startedBy')
            .replace('{name}', opname.createdBy ?? '—')
            .replace('{at}', formatDateTime(opname.createdAt))}
          {opname.note ? ` · ${opname.note}` : ''}
        </>
      }
      action={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onBack}>
            {t('opname.back')}
          </Button>
          {counting ? (
            <>
              <Button variant="outline" onClick={() => setConfirm('cancel')}>
                {t('opname.cancel')}
              </Button>
              <Button onClick={() => setConfirm('post')} disabled={Object.keys(counts).length === 0}>
                {t('opname.finish')}
              </Button>
            </>
          ) : (
            <Button
              variant="outline"
              loading={exporting}
              disabled={opname.lines.length === 0}
              iconLeft={<FileSpreadsheet className="h-4 w-4" aria-hidden />}
              onClick={async () => {
                setExporting(true)
                try {
                  await exportResult(opname, t)
                } catch {
                  showToast(t('transactions.export.failed'), 'error')
                } finally {
                  setExporting(false)
                }
              }}
            >
              {t('transactions.export.xlsx')}
            </Button>
          )}
        </div>
      }
    />
  )

  if (!counting) {
    const rows = filter === 'diff' ? opname.lines.filter((l) => (l.difference ?? 0) !== 0) : opname.lines
    return (
      <div className="space-y-4 md:space-y-6">
        {header}
        {opname.status === 'posted' && (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              [t('opname.col.counted'), n(opname.linesCount ?? 0)],
              [t('opname.col.changed'), n(opname.linesChanged ?? 0)],
              [t('opname.unitsIn'), `+${n(opname.unitsIn ?? 0)}`],
              [t('opname.unitsOut'), `−${n(opname.unitsOut ?? 0)}`],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border border-border bg-white p-4">
                <p className="text-xs text-muted">{label}</p>
                <p className="mt-1 text-xl font-bold tabular-nums text-fg">{value}</p>
              </div>
            ))}
          </div>
        )}
        <SegmentedControl<Filter>
          value={filter === 'diff' ? 'diff' : 'all'}
          onChange={setFilter}
          label={t('opname.filterLabel')}
          options={[
            { value: 'all', label: t('opname.filter.all'), count: opname.lines.length },
            {
              value: 'diff',
              label: t('opname.filter.diff'),
              count: opname.lines.filter((l) => (l.difference ?? 0) !== 0).length,
            },
          ]}
        />
        <DataTable
          rows={rows}
          rowKey={(l) => l.productId}
          pageSize={50}
          empty={t('opname.noLines')}
          columns={[
            {
              key: 'name',
              header: t('inventory.col.product'),
              cell: (l) => <span className="font-semibold text-fg">{l.productName}</span>,
            },
            {
              key: 'sku',
              header: t('inventory.col.sku'),
              cell: (l) => l.sku,
              className: 'font-mono text-xs text-muted',
              from: 'lg',
            },
            {
              key: 'before',
              header: t('opname.col.before'),
              align: 'right',
              cell: (l) => (l.previousStock === null ? t('opname.notCounted') : n(l.previousStock)),
            },
            { key: 'counted', header: t('opname.col.result'), align: 'right', cell: (l) => n(l.counted) },
            {
              key: 'diff',
              header: t('opname.col.diff'),
              align: 'right',
              cell: (l) => <Difference value={l.difference} />,
            },
            {
              key: 'after',
              header: t('opname.col.after'),
              align: 'right',
              cell: (l) =>
                l.newStock === null ? (
                  '—'
                ) : (
                  <>
                    <span className="block tabular-nums">{n(l.newStock)}</span>
                    {l.newStock !== l.counted && (
                      <span className="block text-xs text-muted">
                        {t(l.newStock < l.counted ? 'opname.movedOut' : 'opname.movedIn').replace(
                          '{n}',
                          n(Math.abs(l.newStock - l.counted)),
                        )}
                      </span>
                    )}
                  </>
                ),
            },
            { key: 'by', header: t('opname.col.by'), cell: (l) => l.countedBy ?? '—', from: 'xl' },
          ]}
          mobile={(l) => (
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-fg">{l.productName}</p>
                <p className="text-xs text-muted">
                  {t('opname.col.result')} {n(l.counted)}
                  {l.previousStock !== null ? ` · ${t('opname.col.before')} ${n(l.previousStock)}` : ''}
                </p>
              </div>
              <Difference value={l.difference} />
            </div>
          )}
        />
      </div>
    )
  }

  const products = inventory.data ?? []
  const level = (p: (typeof products)[number]) => p.stockByOutlet.find((s) => s.outletId === opname.outletId)
  const term = search.trim().toLowerCase()
  const matched = term
    ? products.filter((p) => p.name.toLowerCase().includes(term) || (p.sku ?? '').toLowerCase().includes(term))
    : products
  const differs = (id: string) => {
    const c = counts[id]
    return c !== undefined && opnameDifference(c.counted, c.systemAtCount, c.onNotes) !== 0
  }
  const rows = matched.filter((p) =>
    filter === 'todo'
      ? !counts[p.id]
      : filter === 'done'
        ? Boolean(counts[p.id])
        : filter === 'diff'
          ? differs(p.id)
          : true,
  )
  // Parts on the outlet's open notes now (the field's own value once counted): the counter leaves them out of the
  // count, they are on motors.
  const onNotes = (id: string) => counts[id]?.onNotes ?? opname.onNotes[id] ?? 0
  const countedTotal = Object.keys(counts).length
  const changedTotal = Object.keys(counts).filter(differs).length

  // A scanned barcode or a typed code that names one product jumps to its count field. A scan made while the list
  // is still loading waits for it (the same request, not a second one) instead of being lost.
  const jumpToMatch = async () => {
    const code = term
    const list = inventory.data ?? (await utils.stock.getInventoryList.fetch({ outletId: opname.outletId }))
    if (!code) return
    const exact = list.filter((p) => (p.sku ?? '').toLowerCase() === code)
    const found = list.filter((p) => p.name.toLowerCase().includes(code) || (p.sku ?? '').toLowerCase().includes(code))
    const target = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : null
    // Several matches for a typed name is not a failed scan: only no match at all sounds wrong.
    if (target) scanFeedback('found')
    else if (found.length === 0) scanFeedback('unknown')
    if (!target) return
    setFilter('all')
    // The row may be drawn a few frames later (the list just arrived, the filter just changed). The table (desktop)
    // and the cards (phone) both draw the field; the one on screen takes the focus.
    const focus = (framesLeft: number) =>
      requestAnimationFrame(() => {
        const input = [...document.querySelectorAll<HTMLInputElement>(`input[data-count-for="${target.id}"]`)].find(
          (el) => el.offsetParent !== null,
        )
        if (input) {
          input.focus()
          input.select()
        } else if (framesLeft > 0) focus(framesLeft - 1)
      })
    focus(30)
  }

  return (
    <div className="space-y-4 md:space-y-6">
      {header}
      <Banner tone="info">{t('opname.howTo')}</Banner>
      {opname.unsent && (
        <Banner tone="warning">
          {t('opname.unsent')
            .replace('{devices}', n(opname.unsent.devices))
            .replace('{items}', n(opname.unsent.sales + opname.unsent.operations))}
        </Banner>
      )}
      <FilterRow>
        <div
          className="md:flex-1"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void jumpToMatch()
            }
          }}
        >
          <FilterSearch value={search} onChange={setSearch} placeholder={t('opname.searchPlaceholder')} />
        </div>
      </FilterRow>
      <SegmentedControl<Filter>
        value={filter}
        onChange={setFilter}
        label={t('opname.filterLabel')}
        options={[
          { value: 'all', label: t('opname.filter.all'), count: products.length },
          { value: 'todo', label: t('opname.filter.todo'), count: products.length - countedTotal },
          { value: 'done', label: t('opname.filter.done'), count: countedTotal },
          { value: 'diff', label: t('opname.filter.diff'), count: changedTotal },
        ]}
      />
      {inventory.error ? (
        <div className="rounded-xl border border-border bg-white">
          <ErrorState onRetry={() => inventory.refetch()} />
        </div>
      ) : (
        <DataTable
          rows={rows}
          rowKey={(p) => p.id}
          loading={inventory.isLoading}
          pageSize={50}
          empty={term ? t('table.noMatch').replace('{query}', search) : t('opname.noLines')}
          title={
            <span className="flex items-center gap-1.5">
              <ScanLine className="h-4 w-4 text-muted" aria-hidden />
              {t('opname.progress').replace('{counted}', n(countedTotal)).replace('{total}', n(products.length))}
            </span>
          }
          columns={[
            {
              key: 'name',
              header: t('inventory.col.product'),
              cell: (p) => <span className="font-semibold text-fg">{p.name}</span>,
            },
            {
              key: 'sku',
              header: t('inventory.col.sku'),
              cell: (p) => p.sku,
              className: 'font-mono text-xs text-muted',
              from: 'lg',
            },
            {
              key: 'category',
              header: t('inventory.col.category'),
              cell: (p) => p.category || '—',
              className: 'text-xs text-muted',
              from: 'xl',
            },
            {
              key: 'system',
              header: t('opname.col.system'),
              align: 'right',
              cell: (p) => {
                const l = level(p)
                return (
                  <>
                    {l ? (
                      <span className="tabular-nums">{n(l.stock)}</span>
                    ) : (
                      <span className="text-xs text-muted">{t('opname.notCounted')}</span>
                    )}
                    {onNotes(p.id) > 0 && (
                      <span className="block whitespace-nowrap text-xs text-warning-fg">
                        {t('opname.onNotes').replace('{n}', n(onNotes(p.id)))}
                      </span>
                    )}
                  </>
                )
              },
            },
            {
              key: 'count',
              header: t('opname.col.result'),
              align: 'right',
              cell: (p) => (
                <CountInput
                  productId={p.id}
                  productName={p.name}
                  value={counts[p.id]?.counted ?? null}
                  state={saving[p.id]}
                  onCommit={(v) => save(p.id, v)}
                />
              ),
            },
            {
              key: 'diff',
              header: t('opname.col.diff'),
              align: 'right',
              cell: (p) => {
                const c = counts[p.id]
                return <Difference value={c ? opnameDifference(c.counted, c.systemAtCount, c.onNotes) : null} />
              },
            },
          ]}
          mobile={(p) => {
            const l = level(p)
            const c = counts[p.id]
            return (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-fg">{p.name}</p>
                  <p className="text-xs text-muted">
                    {t('opname.col.system')} {l ? n(l.stock) : t('opname.notCounted')}
                    {c ? ' · ' : ''}
                    {c ? <Difference value={opnameDifference(c.counted, c.systemAtCount, c.onNotes)} /> : null}
                    {onNotes(p.id) > 0 && (
                      <span className="block text-warning-fg">
                        {t('opname.onNotes').replace('{n}', n(onNotes(p.id)))}
                      </span>
                    )}
                  </p>
                </div>
                <CountInput
                  productId={p.id}
                  productName={p.name}
                  value={c?.counted ?? null}
                  state={saving[p.id]}
                  onCommit={(v) => save(p.id, v)}
                />
              </div>
            )
          }}
        />
      )}

      <ConfirmModal
        isOpen={confirm === 'post'}
        onClose={() => setConfirm(null)}
        onConfirm={() => finish('post')}
        title={t('opname.finishTitle')}
        message={t('opname.finishBody')
          .replace('{counted}', n(countedTotal))
          .replace('{changed}', n(changedTotal))
          .replace('{untouched}', n(Math.max(products.length - countedTotal, 0)))}
        confirmLabel={t('opname.finish')}
        loading={post.isPending}
      />
      <ConfirmModal
        isOpen={confirm === 'cancel'}
        onClose={() => setConfirm(null)}
        onConfirm={() => finish('cancel')}
        title={t('opname.cancelTitle')}
        message={t('opname.cancelBody')}
        confirmLabel={t('opname.cancel')}
        cancelLabel={t('opname.keep')}
        danger
        loading={cancel.isPending}
      />
    </div>
  )
}

/** The counted quantity of one product, saved when the field is left or Enter is pressed; empty takes it out. */
function CountInput({
  productId,
  productName,
  value,
  state,
  onCommit,
}: {
  productId: string
  productName: string
  value: number | null
  state?: 'saving' | 'error'
  onCommit: (value: number | null) => void
}) {
  const { t } = useLanguage()
  const [text, setText] = useState(value === null ? '' : String(value))
  const [editing, setEditing] = useState(false)
  const shown = editing ? text : value === null ? '' : String(value)
  const commit = () => {
    setEditing(false)
    const next = parseCount(text)
    if (next === undefined) {
      setText(value === null ? '' : String(value))
      return
    }
    if (next !== value) onCommit(next)
  }
  return (
    <input
      data-count-for={productId}
      inputMode="numeric"
      aria-label={t('opname.countLabel').replace('{name}', productName)}
      value={shown}
      placeholder="—"
      onFocus={(e) => {
        setText(value === null ? '' : String(value))
        setEditing(true)
        e.currentTarget.select()
      }}
      onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setText(value === null ? '' : String(value))
          setEditing(false)
          e.currentTarget.blur()
        }
      }}
      className={`h-12 w-24 rounded-lg border bg-white px-3 text-right text-base font-semibold tabular-nums text-fg ${
        state === 'error' ? 'border-danger' : state === 'saving' ? 'border-warning' : 'border-border'
      }`}
    />
  )
}

type Detail = inferRouterOutputs<AppRouter>['stockOpname']['get']

async function exportResult(opname: Detail, t: (key: string) => string) {
  const { downloadXlsx } = await import('@/lib/exporters/sheet')
  const { exportWords } = await import('@/lib/exporters/transactions-exporter')
  type Line = Detail['lines'][number]
  await downloadXlsx(
    `stock-opname-${businessDate(new Date(opname.createdAt))}.xlsx`,
    {
      title: t('opname.title'),
      lines: [
        `${t('inventory.col.outlet')}: ${opname.outletName}`,
        `${t('inventory.col.status')}: ${t(`opname.status.${opname.status}`)}`,
        ...(opname.postedAt ? [`${t('opname.postedAt')}: ${formatDateTime(opname.postedAt)}`] : []),
        ...(opname.note ? [`${t('opname.note')}: ${opname.note}`] : []),
      ],
    },
    [
      {
        name: t('opname.title'),
        rows: opname.lines,
        columns: [
          { header: t('inventory.col.product'), value: (l: Line) => l.productName },
          { header: t('inventory.col.sku'), value: (l: Line) => l.sku },
          { header: t('inventory.col.category'), value: (l: Line) => l.category },
          { header: t('opname.col.before'), kind: 'number', value: (l: Line) => l.previousStock },
          { header: t('opname.col.result'), kind: 'number', value: (l: Line) => l.counted },
          { header: t('opname.col.diff'), kind: 'number', value: (l: Line) => l.difference, total: true },
          { header: t('opname.col.after'), kind: 'number', value: (l: Line) => l.newStock },
          { header: t('opname.col.by'), value: (l: Line) => l.countedBy },
          { header: t('opname.col.countedAt'), kind: 'datetime', value: (l: Line) => new Date(l.countedAt) },
        ],
      },
    ],
    exportWords(t),
  )
}
