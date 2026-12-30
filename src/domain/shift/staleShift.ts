import { businessDate } from '@/lib/business/timezone'

/**
 * How many store days (WIB) ago a shift still open was opened: 0 for a shift opened today. A shift left open
 * overnight mixes two days' cash in one count, so the top bar and the shift modal ask for it to be closed.
 */
export function shiftOpenDays(openedAt: string | Date, now: Date = new Date()): number {
  const opened = Date.parse(`${businessDate(new Date(openedAt))}T00:00:00Z`)
  const today = Date.parse(`${businessDate(now)}T00:00:00Z`)
  return Math.max(0, Math.round((today - opened) / 86_400_000))
}
