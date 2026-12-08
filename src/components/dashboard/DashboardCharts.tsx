'use client'

// Recharts is heavy, so the dashboard loads this file lazily.
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { formatCurrency } from '@/lib/utils'
import type { DashboardOverview } from '@/domain/dashboard/overview'
import { CHART_PALETTE, CHART_SERIES } from '@/components/charts/palette'

export const CHART = {
  brand: CHART_PALETTE.primary,
  brandLight: CHART_PALETTE.primaryLight,
  amber: CHART_PALETTE.amber,
  grid: CHART_PALETTE.grid,
  axis: CHART_PALETTE.axis,
  series: CHART_SERIES,
}

/** "Rp 1,2 jt" / "Rp 250 rb" for axes, where full amounts do not fit. */
export function compactRupiah(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jt`
  if (Math.abs(n) >= 1_000) return `${Math.round(n / 1_000).toLocaleString('id-ID')} rb`
  return n.toLocaleString('id-ID')
}

const tooltipStyle = {
  contentStyle: {
    borderRadius: 10,
    border: `1px solid ${CHART_PALETTE.border}`,
    boxShadow: '0 4px 16px rgba(23,32,29,0.08)',
    fontSize: 12,
  },
  labelStyle: { color: CHART_PALETTE.fg, fontWeight: 600, marginBottom: 4 },
  cursor: { fill: 'rgba(15,95,86,0.06)' },
}

/** Tiny bars for a KPI card: the shape of the period, no axes. */
export function Sparkline({ values, color = CHART.brand }: { values: number[]; color?: string }) {
  const data = values.map((v, i) => ({ i, v }))
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }} barCategoryGap={2}>
        <Bar
          dataKey="v"
          fill={color}
          radius={[3, 3, 3, 3]}
          isAnimationActive
          animationDuration={500}
          minPointSize={2}
        />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function DailySalesChart({
  daily,
  labels,
}: {
  daily: DashboardOverview['daily']
  labels: { goods: string; services: string }
}) {
  const many = daily.length > 14
  const data = daily.map((d) => ({
    ...d,
    label: new Date(`${d.date}T00:00:00`).toLocaleDateString(
      'id-ID',
      many ? { day: 'numeric', month: 'short' } : { weekday: 'short', day: 'numeric' },
    ),
  }))
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={many ? '18%' : '28%'}>
        <CartesianGrid vertical={false} stroke={CHART.grid} />
        <XAxis
          dataKey="label"
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 12, fill: CHART.axis }}
          interval="preserveStartEnd"
          minTickGap={12}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 12, fill: CHART.axis }}
          tickFormatter={compactRupiah}
          width={56}
        />
        <Tooltip
          {...tooltipStyle}
          formatter={(v, name) => [formatCurrency(Number(v)), name === 'goods' ? labels.goods : labels.services]}
        />
        {/* Goods in teal, services in amber on top, as in the legend above the chart */}
        <Bar dataKey="goods" stackId="s" fill={CHART.brand} radius={[0, 0, 6, 6]} animationDuration={600} />
        <Bar dataKey="services" stackId="s" fill={CHART.amber} radius={[6, 6, 0, 0]} animationDuration={600} />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function HourlyChart({
  hours,
  labels,
}: {
  hours: DashboardOverview['hourlyToday']
  labels: { revenue: string; transactions: string }
}) {
  // Opening hours with a margin: 07:00–21:00, widened to any hour that had a sale.
  const sold = hours.filter((h) => h.transactions > 0).map((h) => h.hour)
  const first = Math.min(7, ...sold),
    last = Math.max(21, ...sold)
  const data = hours
    .filter((h) => h.hour >= first && h.hour <= last)
    .map((h) => ({ ...h, label: `${String(h.hour).padStart(2, '0')}:00` }))
  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="hourFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={CHART.brand} stopOpacity={0.22} />
            <stop offset="100%" stopColor={CHART.brand} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke={CHART.grid} />
        <XAxis
          dataKey="label"
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 12, fill: CHART.axis }}
          interval="preserveStartEnd"
          minTickGap={16}
        />
        <YAxis
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 12, fill: CHART.axis }}
          tickFormatter={compactRupiah}
          width={56}
        />
        <Tooltip
          {...tooltipStyle}
          cursor={{ stroke: CHART.brandLight, strokeDasharray: '4 4' }}
          formatter={(v, _n, item) => [
            `${formatCurrency(Number(v))} · ${(item.payload as { transactions: number }).transactions} ${labels.transactions}`,
            labels.revenue,
          ]}
        />
        <Area
          type="monotone"
          dataKey="revenue"
          stroke={CHART.brand}
          strokeWidth={2}
          fill="url(#hourFill)"
          animationDuration={700}
          dot={false}
          activeDot={{ r: 4, fill: CHART.brand, stroke: '#fff', strokeWidth: 2 }}
        />
      </AreaChart>
    </ResponsiveContainer>
  )
}

/** A ring of shares, one colour per slice; the total sits in the middle (drawn by the page). */
export function ShareDonut({ slices }: { slices: { name: string; value: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <PieChart>
        <Pie
          data={slices}
          dataKey="value"
          nameKey="name"
          innerRadius="62%"
          outerRadius="96%"
          paddingAngle={slices.length > 1 ? 3 : 0}
          cornerRadius={6}
          stroke="none"
          animationDuration={700}
        >
          {slices.map((_, i) => (
            <Cell key={i} fill={CHART.series[i % CHART.series.length]} />
          ))}
        </Pie>
        <Tooltip {...tooltipStyle} formatter={(v) => formatCurrency(Number(v))} />
      </PieChart>
    </ResponsiveContainer>
  )
}
