'use client'

/**
 * The app's one table look (from Riwayat Pergerakan Stok): a bordered card, a grey header bar with small upper-case
 * column names, divided rows that light up on hover, and a footer with the row count. On phones each row becomes a
 * small card: `mobile` draws it, or the first column is the title and the others are label/value lines.
 */

import { useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useLanguage } from '@/lib/i18n/LanguageContext'

export interface DataColumn<T> {
  key: string
  header: ReactNode
  cell: (row: T, index: number) => ReactNode
  align?: 'left' | 'center' | 'right'
  /** Extra classes for this column's cells (width, font). */
  className?: string
  /** Shown from this breakpoint up on desktop, for less important columns. */
  from?: 'lg' | 'xl'
  /** Left out of the automatic phone card (actions, things already in the title). */
  hideOnMobile?: boolean
}

export interface DataTableProps<T> {
  rows: T[]
  columns: DataColumn<T>[]
  rowKey: (row: T) => string
  /** Phone layout of one row; default: first column as title, the rest as label/value lines. */
  mobile?: (row: T, index: number) => ReactNode
  loading?: boolean
  loadingText?: ReactNode
  empty?: ReactNode
  /** Toolbar above the header: a title (with count) on the left, actions on the right. */
  title?: ReactNode
  actions?: ReactNode
  /** Footer text, e.g. "24 transaksi"; footerActions sits on its right (e.g. "Muat lebih banyak"). */
  footer?: ReactNode
  footerActions?: ReactNode
  onRowClick?: (row: T) => void
  rowClassName?: (row: T) => string
  /** A totals row under the body, by column key; on phones `mobileTotals` instead. */
  totals?: Partial<Record<string, ReactNode>>
  mobileTotals?: ReactNode
  /** Cap the body height and scroll it under a sticky header. */
  maxHeight?: string
  /** Without the outer card, for a table inside a card that already has one. */
  bare?: boolean
  className?: string
  /**
   * Split `rows` into pages of this size (25 by default when set; the reader can pick 25/50/100). For lists the
   * page has already loaded in full: products, inventory, per-product sales.
   */
  pageSize?: number
  /** Pages kept by the server: `rows` is the current page only and `total` counts every row (transactions, stock history). */
  serverPage?: {
    page: number
    pageSize: number
    total: number
    onPageChange: (page: number) => void
    onPageSizeChange?: (size: number) => void
  }
}

export const PAGE_SIZES = [25, 50, 100] as const

/** Page numbers to show: the first, the last, and two either side of the current one, with gaps as null. */
function pageList(page: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((p) => p >= 1 && p <= pages))
  const sorted = [...keep].sort((a, b) => a - b)
  const out: (number | null)[] = []
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push(null)
    out.push(p)
  })
  return out
}

/** "1–25 dari 577", page numbers and rows per page, under a table. */
export function Pager({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}: {
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
  onPageSizeChange?: (size: number) => void
}) {
  const { t } = useLanguage()
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1
  const to = Math.min(total, page * pageSize)
  const btn =
    'flex h-8 min-w-8 items-center justify-center px-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40'
  // On phones the scan button floats bottom right: keep the page buttons clear of it.
  return (
    <div
      data-testid="pager"
      className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 bg-gray-50 py-2 pl-3 pr-16 sm:px-4"
    >
      <div className="flex items-center gap-3">
        <p className="text-xs text-gray-600 tabular-nums">
          {t('table.range')
            .replace('{from}', from.toLocaleString('id-ID'))
            .replace('{to}', to.toLocaleString('id-ID'))
            .replace('{total}', total.toLocaleString('id-ID'))}
        </p>
        {onPageSizeChange && (
          <label className="hidden items-center gap-1.5 text-xs text-gray-600 sm:flex">
            {t('table.perPage')}
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="h-8 border border-border bg-white px-2 text-xs font-semibold text-fg focus:border-primary focus:outline-none"
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {pages > 1 && (
        <nav aria-label={t('table.pages')} className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onPageChange(page - 1)}
            disabled={page <= 1}
            aria-label={t('table.previous')}
            className={`${btn} border border-border bg-white text-muted hover:bg-surface-soft`}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          {pageList(page, pages).map((p, i) =>
            p === null ? (
              <span key={`gap-${i}`} className="px-1 text-xs text-gray-500">
                …
              </span>
            ) : (
              <button
                key={p}
                type="button"
                onClick={() => onPageChange(p)}
                aria-current={p === page ? 'page' : undefined}
                className={`${btn} ${p === page ? 'bg-primary text-white' : 'border border-border bg-white text-muted hover:bg-surface-soft'}`}
              >
                {p}
              </button>
            ),
          )}
          <button
            type="button"
            onClick={() => onPageChange(page + 1)}
            disabled={page >= pages}
            aria-label={t('table.next')}
            className={`${btn} border border-border bg-white text-muted hover:bg-surface-soft`}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </nav>
      )}
    </div>
  )
}

const ALIGN = { left: 'text-left', center: 'text-center', right: 'text-right' } as const
const FROM = { lg: 'hidden lg:table-cell', xl: 'hidden xl:table-cell' } as const

export const tableHeadClass = 'text-xs font-bold uppercase tracking-wider text-gray-600'

export function DataTable<T>({
  rows: allRows,
  columns,
  rowKey,
  mobile,
  loading,
  loadingText,
  empty,
  title,
  actions,
  footer,
  footerActions,
  onRowClick,
  rowClassName,
  totals,
  mobileTotals,
  maxHeight,
  bare,
  className = '',
  pageSize: initialPageSize,
  serverPage,
}: DataTableProps<T>) {
  const { t } = useLanguage()
  // Client pages: back to page 1 whenever the list itself changes (a search, a filter), so a page never runs empty.
  const [size, setSize] = useState(initialPageSize ?? 0)
  // Compared by key, not identity: pages often rebuild their rows on every render.
  const firstKey = allRows.length ? rowKey(allRows[0]) : ''
  const [pageState, setPageState] = useState({ page: 1, count: allRows.length, first: firstKey })
  const listChanged = pageState.count !== allRows.length || pageState.first !== firstKey
  const clientPage = listChanged ? 1 : pageState.page
  if (listChanged) setPageState({ page: 1, count: allRows.length, first: firstKey })
  const paged = !serverPage && size > 0 && allRows.length > size
  const lastPage = paged ? Math.ceil(allRows.length / size) : 1
  const page = Math.min(clientPage, lastPage)
  const rows = paged ? allRows.slice((page - 1) * size, page * size) : allRows
  const offset = paged ? (page - 1) * size : serverPage ? (serverPage.page - 1) * serverPage.pageSize : 0
  const clickable = onRowClick ? 'cursor-pointer' : ''
  const state = loading ? (loadingText ?? t('table.loading')) : rows.length === 0 ? (empty ?? t('table.empty')) : null
  const autoMobile = (row: T, index: number) => {
    const [first, ...rest] = columns.filter((c) => !c.hideOnMobile)
    return (
      <div className="space-y-1.5">
        <div className="text-sm font-medium text-gray-900">{first?.cell(row, index)}</div>
        {rest.map((c) => (
          <div key={c.key} className="flex items-start justify-between gap-3 text-xs">
            <span className="shrink-0 text-gray-600">{c.header}</span>
            <span className="min-w-0 text-right text-gray-800">{c.cell(row, index)}</span>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div
      className={`${bare ? '' : 'glass-surface overflow-hidden rounded-xl border-2 border-gray-200 bg-white'} ${className}`}
    >
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-gray-200 px-4 py-3">
          <div className="min-w-0 text-sm font-semibold text-gray-900">{title}</div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}

      {/* Desktop */}
      <div className={`hidden overflow-x-auto md:block ${maxHeight ? `${maxHeight} overflow-y-auto` : ''}`}>
        <table className="w-full">
          <thead className={maxHeight ? 'sticky top-0 z-[1]' : ''}>
            <tr className="border-b-2 border-gray-200 bg-gray-100">
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className={`whitespace-nowrap px-4 py-3 ${tableHeadClass} ${ALIGN[c.align ?? 'left']} ${c.from ? FROM[c.from] : ''}`}
                >
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {state ? (
              <tr>
                <td colSpan={columns.length} className="py-12 text-center text-sm text-gray-600">
                  {state}
                </td>
              </tr>
            ) : (
              rows.map((row, i) => (
                <tr
                  key={rowKey(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={`transition-colors hover:bg-gray-50 ${clickable} ${rowClassName?.(row) ?? ''}`}
                >
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={`px-4 py-3 align-middle text-sm text-gray-700 ${ALIGN[c.align ?? 'left']} ${c.from ? FROM[c.from] : ''} ${c.className ?? ''}`}
                    >
                      {c.cell(row, offset + i)}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
          {totals && !state && (
            <tfoot>
              <tr className="border-t-2 border-gray-200 bg-gray-100">
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={`px-4 py-3 text-sm font-bold text-gray-900 ${ALIGN[c.align ?? 'left']} ${c.from ? FROM[c.from] : ''}`}
                  >
                    {totals[c.key]}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Phone */}
      <ul className={`divide-y divide-gray-100 md:hidden ${maxHeight ? `${maxHeight} overflow-y-auto` : ''}`}>
        {state ? (
          <li className="py-12 text-center text-sm text-gray-600">{state}</li>
        ) : (
          rows.map((row, i) => (
            <li
              key={rowKey(row)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={`px-4 py-3 hover:bg-gray-50 ${clickable} ${rowClassName?.(row) ?? ''}`}
            >
              {(mobile ?? autoMobile)(row, offset + i)}
            </li>
          ))
        )}
        {mobileTotals && !state && (
          <li className="bg-gray-100 px-4 py-3 text-sm font-bold text-gray-900">{mobileTotals}</li>
        )}
      </ul>

      {paged && !state && (
        <Pager
          page={page}
          pageSize={size}
          total={allRows.length}
          onPageChange={(p) => setPageState((s) => ({ ...s, page: p }))}
          onPageSizeChange={(n) => {
            setSize(n)
            setPageState((s) => ({ ...s, page: 1 }))
          }}
        />
      )}
      {serverPage && !state && (
        <Pager
          page={serverPage.page}
          pageSize={serverPage.pageSize}
          total={serverPage.total}
          onPageChange={serverPage.onPageChange}
          onPageSizeChange={serverPage.onPageSizeChange}
        />
      )}
      {(footer || footerActions) && !loading && rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 bg-gray-50 px-4 py-2">
          <p className="text-xs text-gray-600">{footer}</p>
          {footerActions}
        </div>
      )}
    </div>
  )
}

/** A rounded status pill, as in the stock history. */
export function Pill({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${className}`}
    >
      {children}
    </span>
  )
}
