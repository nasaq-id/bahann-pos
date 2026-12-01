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
}

const RING = {
  neutral: 'bg-[#17201D]/[0.06] text-[#3F4A44] ring-[#17201D]/10',
  brand: 'bg-[#0F5F56]/10 text-[#0F5F56] ring-[#0F5F56]/20',
  teal: 'bg-[#3FB3A3]/15 text-[#0E6B60] ring-[#3FB3A3]/30',
  amber: 'bg-[#E9A23B]/15 text-[#9A5B05] ring-[#E9A23B]/30',
  coral: 'bg-[#E3734B]/15 text-[#A3401C] ring-[#E3734B]/30',
  danger: 'bg-red-500/10 text-red-700 ring-red-500/20',
  slate: 'bg-[#3B5FB0]/10 text-[#3B5FB0] ring-[#3B5FB0]/20',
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
export function StatCard({ icon, label, value, color = 'gray', sub, loading }: StatCardProps) {
  return (
    <div className="glass-panel flex flex-col justify-between rounded-xl p-3.5 md:p-4">
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-[13px] font-semibold leading-snug text-[#2F3A35] md:text-sm">{label}</p>
        <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ring-4 md:h-10 md:w-10 ${colorRing[color]} [&>svg]:h-4 [&>svg]:w-4 md:[&>svg]:h-[18px] md:[&>svg]:w-[18px] [&>svg]:stroke-[2]`}>
          {icon}
        </span>
      </div>
      {loading ? (
        <div className="mt-1 h-7 w-20 animate-pulse rounded-md bg-[#17201D]/[0.06]" />
      ) : (
        <p className="mt-1 text-lg font-bold tracking-tight text-[#17201D] tabular-nums md:text-2xl">{value}</p>
      )}
      {sub && <p className="mt-1 line-clamp-2 text-xs text-[#5F675F]">{sub}</p>}
    </div>
  )
}
