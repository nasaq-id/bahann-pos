import { businessDate } from './timezone'

/** A span of WIB business days, YYYY-MM-DD, both ends included. */
export interface DateSpan {
  from: string
  to: string
}

/** A report period: the last N business days (0: all time), or a span chosen on the page. */
export type ReportPeriod = number | DateSpan

/** The query fields for a period: `days`, or `from`/`to`. */
export function periodInput(period: ReportPeriod): { days: number } | DateSpan {
  return typeof period === 'number' ? { days: period } : { from: period.from, to: period.to }
}

/** The first day of this month up to today: what "Pilih tanggal" starts with. */
export function defaultSpan(today = businessDate()): DateSpan {
  return { from: `${today.slice(0, 8)}01`, to: today }
}

const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`

/** Short label for a stat card: "30 hari", "Semua waktu", or "01/11/2026 – 30/11/2026". */
export function periodLabel(period: ReportPeriod, t: (key: string) => string): string {
  if (typeof period !== 'number')
    return period.from === period.to ? dmy(period.from) : `${dmy(period.from)} – ${dmy(period.to)}`
  return period === 0 ? t('period.allTime') : t('period.days').replace('{n}', String(period))
}
