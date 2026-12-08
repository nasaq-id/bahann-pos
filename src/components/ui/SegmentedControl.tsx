'use client'

export interface Segment<T extends string> {
  value: T
  label: string
  count?: number
}

/** A pill group for switching one view (Semua / Menunggu / Disetujui), 40px tall like the filter controls. */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  label,
  className = '',
}: {
  value: T
  onChange: (value: T) => void
  options: Segment<T>[]
  label: string
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`flex h-10 min-w-0 items-center gap-0.5 overflow-x-auto rounded-full border border-border bg-white p-1 [scrollbar-width:none] ${className}`}
    >
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={`inline-flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-semibold transition-colors ${
              on ? 'bg-primary text-white' : 'text-muted hover:bg-surface-soft hover:text-fg'
            }`}
          >
            {o.label}
            {o.count != null && (
              <span className={`tabular-nums ${on ? 'text-white/80' : 'text-muted-soft'}`}>{o.count}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
