'use client'

import { CalendarDays, ChevronDown, Search, X } from 'lucide-react'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { businessDate } from '@/lib/business/timezone'
import { defaultSpan, type DateSpan } from '@/lib/business/reportPeriod'

interface PillOption {
  value: number
  label: string
}

interface OutletOption {
  value: string
  label: string
}

// Every filter control is 40px tall, white with a light border, fully rounded (globals.css), so a row of them lines up.
const CONTROL =
  'h-10 w-full border border-border bg-white text-sm text-fg transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/35 disabled:opacity-50'

/** A dropdown filter with its own arrow. */
export function FilterSelect({
  value,
  onChange,
  options,
  placeholder,
  ariaLabel,
  className = '',
}: {
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  placeholder: string
  ariaLabel?: string
  className?: string
}) {
  return (
    <div className={`relative min-w-0 ${className}`}>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={ariaLabel ?? placeholder}
        className={`${CONTROL} appearance-none truncate pl-4 pr-9 font-medium`}
      >
        <option value="">{placeholder}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
      />
    </div>
  )
}

/** A search box for a filter row, with a clear button. */
export function FilterSearch({
  value,
  onChange,
  placeholder,
  className = '',
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  className?: string
}) {
  return (
    <div className={`relative min-w-0 ${className}`}>
      <Search
        aria-hidden
        className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
      />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className={`${CONTROL} pl-10 pr-9 placeholder:text-muted-soft`}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Hapus pencarian"
          className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-muted hover:bg-surface-soft"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

/**
 * A row of filters for the top of a page: stacked full width on a phone, one line from md up, every control 40px.
 * Give the search `className="md:flex-1"` so it takes the room left and the rest keep their own width.
 */
export function FilterRow({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex min-w-0 flex-col gap-2 md:flex-row md:flex-wrap md:items-center ${className}`}>
      {children}
    </div>
  )
}

/** A from–to pair of dates, either end optional, at the same height as the other filters. */
export function FilterDateRange({
  from,
  to,
  onChange,
  className = '',
}: {
  from?: string
  to?: string
  onChange: (range: { from?: string; to?: string }) => void
  className?: string
}) {
  const { t } = useLanguage()
  const box = `${CONTROL} min-w-0 flex-1 px-3 md:w-[9.5rem] md:flex-none`
  return (
    <div className={`flex min-w-0 items-center gap-1.5 ${className}`}>
      <input
        type="date"
        aria-label={t('period.from')}
        value={from ?? ''}
        max={to || undefined}
        onChange={(e) => onChange({ from: e.target.value || undefined, to })}
        className={box}
      />
      <span aria-hidden="true" className="text-xs text-muted">
        –
      </span>
      <input
        type="date"
        aria-label={t('period.to')}
        value={to ?? ''}
        min={from || undefined}
        onChange={(e) => onChange({ from, to: e.target.value || undefined })}
        className={box}
      />
    </div>
  )
}

/**
 * The period as one strip of pills; on a narrow screen the strip scrolls sideways instead of overflowing. With
 * `onSpanChange`, a last pill "Pilih tanggal" opens a from–to pair of dates (WIB days, both ends included).
 */
export function PeriodPills({
  value,
  onChange,
  options = DEFAULT_PERIOD_OPTIONS,
  className = '',
  span,
  onSpanChange,
}: {
  value: number
  onChange: (value: number) => void
  options?: PillOption[]
  className?: string
  span?: DateSpan | null
  onSpanChange?: (span: DateSpan | null) => void
}) {
  const { t } = useLanguage()
  const today = businessDate()
  const pill = (on: boolean) =>
    `h-full min-w-0 flex-1 whitespace-nowrap px-1.5 text-xs font-semibold transition-colors sm:flex-none sm:px-3 ${
      on ? 'bg-primary text-white' : 'text-muted hover:bg-surface-soft hover:text-fg'
    }`
  const dateBox = `${CONTROL} min-w-0 flex-1 px-3 sm:w-[9.5rem] sm:flex-none`
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-2 ${className}`}>
      <div
        role="group"
        aria-label={t('period.label')}
        className="flex h-10 min-w-0 flex-1 items-center gap-0.5 overflow-x-auto rounded-full border border-border bg-white p-1 [scrollbar-width:none] sm:flex-none"
      >
        {options.map((opt) => (
          <button
            key={opt.value}
            type="button"
            aria-pressed={!span && value === opt.value}
            className={pill(!span && value === opt.value)}
            onClick={() => {
              onChange(opt.value)
              onSpanChange?.(null)
            }}
          >
            {opt.label}
          </button>
        ))}
        {onSpanChange && (
          <button
            type="button"
            aria-pressed={!!span}
            aria-label={t('period.custom')}
            title={t('period.custom')}
            className={`${pill(!!span)} inline-flex items-center justify-center gap-1`}
            onClick={() => onSpanChange(span ?? defaultSpan(today))}
          >
            {/* On a phone the calendar icon alone, so the pills fit a 390px screen without being cut off. */}
            <CalendarDays className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="hidden sm:inline">{t('period.custom')}</span>
          </button>
        )}
      </div>
      {span && onSpanChange && (
        <div className="flex w-full items-center gap-1.5 sm:w-auto" data-testid="period-span">
          <input
            type="date"
            aria-label={t('period.from')}
            value={span.from}
            max={span.to}
            onChange={(e) => e.target.value && onSpanChange({ ...span, from: e.target.value })}
            className={dateBox}
          />
          <span className="text-xs text-muted">–</span>
          <input
            type="date"
            aria-label={t('period.to')}
            value={span.to}
            min={span.from}
            max={today}
            onChange={(e) => e.target.value && onSpanChange({ ...span, to: e.target.value })}
            className={dateBox}
          />
        </div>
      )}
    </div>
  )
}

interface FilterBarProps {
  /** Period pill buttons */
  periodValue: number
  onPeriodChange: (value: number) => void
  periodOptions?: PillOption[]
  /** Outlet select — omit to hide */
  outlets?: OutletOption[]
  outletValue?: string
  onOutletChange?: (value: string) => void
  outletPlaceholder?: string
  /** A chosen span of dates, shown instead of the pills' period when set. */
  span?: DateSpan | null
  onSpanChange?: (span: DateSpan | null) => void
}

const DEFAULT_PERIOD_OPTIONS: PillOption[] = [
  { value: 1, label: 'Hari Ini' },
  { value: 7, label: '7 Hari' },
  { value: 14, label: '14 Hari' },
  { value: 30, label: '30 Hari' },
  { value: 0, label: 'Semua' },
]

/** Outlet and period side by side; stacked on a phone, each full width. */
export function FilterBar({
  periodValue,
  onPeriodChange,
  periodOptions = DEFAULT_PERIOD_OPTIONS,
  outlets,
  outletValue = '',
  onOutletChange,
  outletPlaceholder = 'Semua Outlet',
  span,
  onSpanChange,
}: FilterBarProps) {
  return (
    <div className="flex min-w-0 flex-col items-stretch gap-2 sm:flex-row sm:items-center">
      {outlets && onOutletChange && (
        <FilterSelect
          value={outletValue}
          onChange={onOutletChange}
          options={outlets}
          placeholder={outletPlaceholder}
          className="sm:w-52"
        />
      )}
      <PeriodPills
        value={periodValue}
        onChange={onPeriodChange}
        options={periodOptions}
        span={span}
        onSpanChange={onSpanChange}
      />
    </div>
  )
}
