'use client'

import { ChevronDown, Search, X } from 'lucide-react'

interface PillOption {
  value: number
  label: string
}

interface OutletOption {
  value: string
  label: string
}

// Every filter control is 40px tall, white with a light border, fully rounded (globals.css), so a row of them lines up.
const CONTROL = 'h-10 w-full border border-[#E4E6E7] bg-white text-sm text-[#17201D] transition-colors focus:border-[#0F5F56] focus:outline-none focus:ring-2 focus:ring-[#8ECFC2]/35 disabled:opacity-50'

/** A dropdown filter with its own arrow. */
export function FilterSelect({ value, onChange, options, placeholder, ariaLabel, className = '' }: {
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
  placeholder: string
  ariaLabel?: string
  className?: string
}) {
  return (
    <div className={`relative min-w-0 ${className}`}>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={ariaLabel ?? placeholder}
        className={`${CONTROL} appearance-none truncate pl-4 pr-9 font-medium`}>
        <option value="">{placeholder}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F675F]" />
    </div>
  )
}

/** A search box for a filter row, with a clear button. */
export function FilterSearch({ value, onChange, placeholder, className = '' }: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  className?: string
}) {
  return (
    <div className={`relative min-w-0 ${className}`}>
      <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F675F]" />
      <input type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        className={`${CONTROL} pl-10 pr-9 placeholder:text-[#8A9188]`} />
      {value && (
        <button type="button" onClick={() => onChange('')} aria-label="Hapus pencarian"
          className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-[#5F675F] hover:bg-[#F3F4F4]">
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

/** The period as one strip of pills; on a narrow screen the strip scrolls sideways instead of overflowing. */
export function PeriodPills({ value, onChange, options = DEFAULT_PERIOD_OPTIONS, className = '' }: {
  value: number
  onChange: (value: number) => void
  options?: PillOption[]
  className?: string
}) {
  return (
    <div role="group" aria-label="Periode"
      className={`flex h-10 min-w-0 items-center gap-0.5 overflow-x-auto rounded-full border border-[#E4E6E7] bg-white p-1 [scrollbar-width:none] ${className}`}>
      {options.map((opt) => (
        <button key={opt.value} type="button" onClick={() => onChange(opt.value)} aria-pressed={value === opt.value}
          className={`h-full min-w-0 flex-1 whitespace-nowrap px-1.5 text-xs font-semibold transition-colors sm:flex-none sm:px-3 ${
            value === opt.value ? 'bg-[#0F5F56] text-white' : 'text-[#5F675F] hover:bg-[#F3F4F4] hover:text-[#17201D]'}`}>
          {opt.label}
        </button>
      ))}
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
}

const DEFAULT_PERIOD_OPTIONS: PillOption[] = [
  { value: 1,  label: 'Hari Ini' },
  { value: 7,  label: '7 Hari' },
  { value: 14, label: '14 Hari' },
  { value: 30, label: '30 Hari' },
  { value: 0,  label: 'Semua' },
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
}: FilterBarProps) {
  return (
    <div className="flex min-w-0 flex-col items-stretch gap-2 sm:flex-row sm:items-center">
      {outlets && onOutletChange && (
        <FilterSelect value={outletValue} onChange={onOutletChange} options={outlets} placeholder={outletPlaceholder} className="sm:w-52" />
      )}
      <PeriodPills value={periodValue} onChange={onPeriodChange} options={periodOptions} />
    </div>
  )
}
