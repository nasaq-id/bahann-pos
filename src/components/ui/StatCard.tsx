import { type ReactNode } from 'react'

/**
 * The colour of the icon ring. The names are the ones pages already pass; each maps to the dashboard's
 * palette (Laku teal, amber, coral, a slate blue), so every stat card in the app reads like the dashboard's.
 */
type StatCardColor = 'gray' | 'blue' | 'green' | 'yellow' | 'red' | 'purple' | 'orange' | 'cyan' | 'pink' | 'indigo'

interface StatCardProps {
  icon: ReactNode
  label: string
  value: string | number
  color?: StatCardColor
  sub?: ReactNode
  loading?: boolean
  /** Makes the card a button (a filter): pressed while `active`. */
  onClick?: () => void
  active?: boolean
}

const RING = {
  neutral: 'bg-fg/[0.06] text-muted ring-fg/10',
  brand: 'bg-primary/10 text-primary ring-primary/20',
  teal: 'bg-cat-teal/15 text-cat-teal-fg ring-cat-teal/30',
  amber: 'bg-cat-gold/15 text-cat-gold-fg ring-cat-gold/30',
  coral: 'bg-cat-coral/15 text-cat-coral-fg ring-cat-coral/30',
  danger: 'bg-red-500/10 text-red-700 ring-red-500/20',
  slate: 'bg-cat-slate/10 text-cat-slate ring-cat-slate/20',
} as const

const colorRing: Record<StatCardColor, string> = {
  gray: RING.neutral,
  blue: RING.brand,
  cyan: RING.brand,
  green: RING.teal,
  yellow: RING.amber,
  orange: RING.amber,
  red: RING.danger,
  pink: RING.coral,
  purple: RING.slate,
  indigo: RING.slate,
}

/** A stat in the dashboard's style: label, big number, an icon in a soft coloured ring, an optional note. */
export function StatCard({ icon, label, value, color = 'gray', sub, loading, onClick, active }: StatCardProps) {
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick, 'aria-pressed': !!active } : {})}
      className={`glass-panel flex flex-col justify-between rounded-xl p-3.5 text-left md:p-4 ${
        onClick
          ? 'cursor-pointer outline-offset-[-2px] transition hover:outline-2 hover:outline-primary/30 focus-visible:outline-2 focus-visible:outline-primary'
          : ''
      } ${active ? 'outline-2 outline-primary' : ''}`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-[13px] font-semibold leading-snug text-muted md:text-sm">{label}</p>
        <span
          className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ring-4 md:h-10 md:w-10 ${colorRing[color]} [&>svg]:h-4 [&>svg]:w-4 md:[&>svg]:h-[18px] md:[&>svg]:w-[18px] [&>svg]:stroke-[2]`}
        >
          {icon}
        </span>
      </div>
      {loading ? (
        <div className="mt-1 h-7 w-20 animate-pulse rounded-md bg-fg/[0.06]" />
      ) : (
        <p className="mt-1 text-lg font-bold tracking-tight text-fg tabular-nums md:text-2xl">{value}</p>
      )}
      {sub && <p className="mt-1 line-clamp-2 text-xs text-muted">{sub}</p>}
    </Tag>
  )
}
