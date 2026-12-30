import { shiftOpenDays } from '../staleShift'

describe('shiftOpenDays', () => {
  const now = new Date('2026-12-30T10:00:00+07:00')

  it('is 0 for a shift opened today in WIB, even early in the morning', () => {
    expect(shiftOpenDays('2026-12-30T00:30:00+07:00', now)).toBe(0)
  })

  it('counts store days, not 24-hour periods', () => {
    // Opened late last night (WIB): already yesterday's shift.
    expect(shiftOpenDays('2026-12-29T23:30:00+07:00', now)).toBe(1)
    expect(shiftOpenDays('2026-12-27T08:00:00+07:00', now)).toBe(3)
  })

  it('reads a UTC time in the store day it fell on', () => {
    // 29 Dec 18:00 UTC is 30 Dec 01:00 WIB.
    expect(shiftOpenDays('2026-12-29T18:00:00Z', now)).toBe(0)
  })
})
