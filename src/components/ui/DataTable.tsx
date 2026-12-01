'use client'

/**
 * The app's one table look (from Riwayat Pergerakan Stok): a bordered card, a grey header bar with small upper-case
 * column names, divided rows that light up on hover, and a footer with the row count. On phones each row becomes a
 * small card: `mobile` draws it, or the first column is the title and the others are label/value lines.
 */

import type { ReactNode } from 'react'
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
}

const ALIGN = { left: 'text-left', center: 'text-center', right: 'text-right' } as const
const FROM = { lg: 'hidden lg:table-cell', xl: 'hidden xl:table-cell' } as const

export const tableHeadClass = 'text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300'

export function DataTable<T>({
  rows, columns, rowKey, mobile, loading, loadingText, empty,
  title, actions, footer, footerActions, onRowClick, rowClassName, totals, mobileTotals, maxHeight, bare, className = '',
}: DataTableProps<T>) {
  const { t } = useLanguage()
  const clickable = onRowClick ? 'cursor-pointer' : ''
  const state = loading ? loadingText ?? t('table.loading') : rows.length === 0 ? empty ?? t('table.empty') : null
  const autoMobile = (row: T, index: number) => {
    const [first, ...rest] = columns.filter((c) => !c.hideOnMobile)
    return (
      <div className="space-y-1.5">
        <div className="text-sm font-medium text-gray-900 dark:text-gray-100">{first?.cell(row, index)}</div>
        {rest.map((c) => (
          <div key={c.key} className="flex items-start justify-between gap-3 text-xs">
            <span className="shrink-0 text-gray-600 dark:text-gray-400">{c.header}</span>
            <span className="min-w-0 text-right text-gray-800 dark:text-gray-200">{c.cell(row, index)}</span>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className={`${bare ? '' : 'glass-surface overflow-hidden rounded-xl border-2 border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800'} ${className}`}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-gray-200 px-4 py-3 dark:border-gray-700">
          <div className="min-w-0 text-sm font-semibold text-gray-900 dark:text-white">{title}</div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}

      {/* Desktop */}
      <div className={`hidden overflow-x-auto md:block ${maxHeight ? `${maxHeight} overflow-y-auto` : ''}`}>
        <table className="w-full">
          <thead className={maxHeight ? 'sticky top-0 z-[1]' : ''}>
            <tr className="border-b-2 border-gray-200 bg-gray-100 dark:border-gray-600 dark:bg-gray-700">
              {columns.map((c) => (
                <th key={c.key} scope="col" className={`whitespace-nowrap px-4 py-3 ${tableHeadClass} ${ALIGN[c.align ?? 'left']} ${c.from ? FROM[c.from] : ''}`}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
            {state ? (
              <tr><td colSpan={columns.length} className="py-12 text-center text-sm text-gray-600 dark:text-gray-400">{state}</td></tr>
            ) : rows.map((row, i) => (
              <tr key={rowKey(row)} onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={`transition-colors hover:bg-gray-50 dark:hover:bg-gray-700/50 ${clickable} ${rowClassName?.(row) ?? ''}`}>
                {columns.map((c) => (
                  <td key={c.key} className={`px-4 py-3 align-middle text-sm text-gray-700 dark:text-gray-300 ${ALIGN[c.align ?? 'left']} ${c.from ? FROM[c.from] : ''} ${c.className ?? ''}`}>
                    {c.cell(row, i)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {totals && !state && (
            <tfoot>
              <tr className="border-t-2 border-gray-200 bg-gray-100 dark:border-gray-600 dark:bg-gray-700">
                {columns.map((c) => (
                  <td key={c.key} className={`px-4 py-3 text-sm font-bold text-gray-900 dark:text-gray-100 ${ALIGN[c.align ?? 'left']} ${c.from ? FROM[c.from] : ''}`}>
                    {totals[c.key]}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {/* Phone */}
      <ul className={`divide-y divide-gray-100 dark:divide-gray-700 md:hidden ${maxHeight ? `${maxHeight} overflow-y-auto` : ''}`}>
        {state ? (
          <li className="py-12 text-center text-sm text-gray-600 dark:text-gray-400">{state}</li>
        ) : rows.map((row, i) => (
          <li key={rowKey(row)} onClick={onRowClick ? () => onRowClick(row) : undefined}
            className={`px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-700/50 ${clickable} ${rowClassName?.(row) ?? ''}`}>
            {(mobile ?? autoMobile)(row, i)}
          </li>
        ))}
        {mobileTotals && !state && (
          <li className="bg-gray-100 px-4 py-3 text-sm font-bold text-gray-900 dark:bg-gray-700 dark:text-gray-100">{mobileTotals}</li>
        )}
      </ul>

      {(footer || footerActions) && !loading && rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 bg-gray-50 px-4 py-2 dark:border-gray-700 dark:bg-gray-700/50">
          <p className="text-xs text-gray-600 dark:text-gray-400">{footer}</p>
          {footerActions}
        </div>
      )}
    </div>
  )
}

/** A rounded status pill, as in the stock history. */
export function Pill({ className, children }: { className: string; children: ReactNode }) {
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ${className}`}>{children}</span>
}
