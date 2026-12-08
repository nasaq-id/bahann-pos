/**
 * When a motor is due for its next service, for the reminder a workshop sends from its own WhatsApp (migration 080).
 *
 * Makers schedule a service every 4,000 km or 4 months (Honda's KPB, Yamaha Gear 125), and their mechanics advise an
 * oil change every 2,000 km in city traffic; some scooters (NMAX, Mio M3) every 3,000 km or 3 months. One interval does
 * not fit every rider, so the motor's own record decides, in this order:
 *
 * 1. Mileage: two visits with the odometer written down give the kilometres a day; the motor is due when it should
 *    have done the store's kilometres (2,000 by default) since its last visit.
 * 2. Rhythm: two visits or more without that give the usual gap between them (the median, ignoring returns within a
 *    week, which are fixes rather than services).
 * 3. The store's interval (60 days by default, about 2,000 km at a daily rider's 30–35 km a day).
 *
 * The first two are kept between 3 weeks and 4 months, so one odd reading cannot push a reminder out of sight.
 */

export interface ServiceVisit {
  /** The business day (WIB, YYYY-MM-DD) the note was paid. */
  day: string
  /** The odometer written on the note, when it was. */
  km: number | null
}

export interface ReminderRule {
  /** Days between services for a motor with no record of its own. */
  storeDays: number
  /** Kilometres between services. */
  kmInterval: number
}

export type DueBasis = 'mileage' | 'rhythm' | 'store'

export interface ServiceDue {
  /** The last visit's day. */
  lastDay: string
  /** The day the next service is due (WIB, YYYY-MM-DD). */
  dueDay: string
  intervalDays: number
  basis: DueBasis
}

export const PERSONAL_MIN_DAYS = 21
export const PERSONAL_MAX_DAYS = 120
/** A return within this many days is a fix of the last job, not a service of its own. */
const RETURN_DAYS = 7

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000)
const fromDayNumber = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10)
const clamp = (n: number) => Math.min(PERSONAL_MAX_DAYS, Math.max(PERSONAL_MIN_DAYS, Math.round(n)))

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** The next service of a motor from its paid visits (any order); null without any. */
export function nextServiceDue(visits: ServiceVisit[], rule: ReminderRule): ServiceDue | null {
  if (visits.length === 0) return null
  const byDay = [...visits].sort((a, b) => dayNumber(a.day) - dayNumber(b.day))
  const last = byDay[byDay.length - 1]

  let intervalDays = rule.storeDays
  let basis: DueBasis = 'store'

  const withKm = byDay.filter((v): v is ServiceVisit & { km: number } => v.km !== null && v.km > 0)
  const first = withKm[0]
  const latest = withKm[withKm.length - 1]
  const kmDays = withKm.length >= 2 ? dayNumber(latest.day) - dayNumber(first.day) : 0
  const kmDone = withKm.length >= 2 ? latest.km - first.km : 0

  if (kmDays >= RETURN_DAYS && kmDone > 0) {
    intervalDays = clamp(rule.kmInterval / (kmDone / kmDays))
    basis = 'mileage'
  } else {
    const gaps: number[] = []
    for (let i = 1; i < byDay.length; i++) {
      const gap = dayNumber(byDay[i].day) - dayNumber(byDay[i - 1].day)
      if (gap >= RETURN_DAYS) gaps.push(gap)
    }
    const recent = gaps.slice(-5)
    if (recent.length > 0) {
      intervalDays = clamp(median(recent))
      basis = 'rhythm'
    }
  }

  return { lastDay: last.day, dueDay: fromDayNumber(dayNumber(last.day) + intervalDays), intervalDays, basis }
}

/** Days from `today` to the due day: negative when it is past. */
export function daysUntil(dueDay: string, today: string): number {
  return dayNumber(dueDay) - dayNumber(today)
}

/** The default WhatsApp text; {nama}, {plat}, {motor}, {terakhir}, {toko} are filled in. */
export const DEFAULT_REMINDER_MESSAGE =
  'Halo {nama}, kami dari {toko}. Motor {plat} terakhir servis di tempat kami tanggal {terakhir}. ' +
  'Sudah waktunya servis berkala lagi supaya tetap enak dipakai dan awet. ' +
  'Kalau mau, balas pesan ini untuk atur jadwal servisnya. Terima kasih.'

export function fillReminderMessage(
  template: string | null | undefined,
  values: { name: string; plate: string; motor: string | null; lastDay: string; store: string },
): string {
  const [y, m, d] = values.lastDay.split('-').map(Number)
  const last = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
  return (template?.trim() || DEFAULT_REMINDER_MESSAGE)
    .replaceAll('{nama}', values.name)
    .replaceAll('{plat}', values.plate)
    .replaceAll('{motor}', values.motor ?? values.plate)
    .replaceAll('{terakhir}', last)
    .replaceAll('{toko}', values.store)
}
