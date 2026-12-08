import {
  daysUntil,
  fillReminderMessage,
  nextServiceDue,
  PERSONAL_MAX_DAYS,
  PERSONAL_MIN_DAYS,
} from '../ServiceReminder'

const rule = { storeDays: 60, kmInterval: 2000 }

describe('nextServiceDue', () => {
  it('has nothing to say without a visit', () => {
    expect(nextServiceDue([], rule)).toBeNull()
  })

  it("uses the store's interval for a motor seen once", () => {
    expect(nextServiceDue([{ day: '2026-11-01', km: null }], rule)).toEqual({
      lastDay: '2026-11-01',
      dueDay: '2026-12-31',
      intervalDays: 60,
      basis: 'store',
    })
  })

  it("follows the motor's own rhythm, the median gap, ignoring returns within a week", () => {
    const due = nextServiceDue(
      [
        { day: '2026-05-01', km: null },
        { day: '2026-06-15', km: null }, // 45
        { day: '2026-06-18', km: null }, // 3: a fix, ignored
        { day: '2026-08-02', km: null }, // 45
        { day: '2026-10-01', km: null }, // 60
      ],
      rule,
    )
    expect(due).toMatchObject({ lastDay: '2026-10-01', intervalDays: 45, basis: 'rhythm', dueDay: '2026-11-15' })
  })

  it('prefers the mileage when two visits have the odometer', () => {
    // 3,000 km in 60 days = 50 km a day → 2,000 km in 40 days
    const due = nextServiceDue(
      [
        { day: '2026-09-01', km: 10_000 },
        { day: '2026-10-31', km: 13_000 },
      ],
      rule,
    )
    expect(due).toMatchObject({ basis: 'mileage', intervalDays: 40, dueDay: '2026-12-10' })
  })

  it('keeps a personal interval between three weeks and four months', () => {
    const heavy = nextServiceDue(
      [
        { day: '2026-10-01', km: 1_000 },
        { day: '2026-10-31', km: 10_000 },
      ],
      rule,
    )
    expect(heavy?.intervalDays).toBe(PERSONAL_MIN_DAYS)
    const rare = nextServiceDue(
      [
        { day: '2025-01-01', km: null },
        { day: '2026-01-01', km: null },
      ],
      rule,
    )
    expect(rare?.intervalDays).toBe(PERSONAL_MAX_DAYS)
  })

  it('ignores an odometer that went backwards and falls back to the rhythm', () => {
    const due = nextServiceDue(
      [
        { day: '2026-08-01', km: 9_000 },
        { day: '2026-10-01', km: 8_000 },
      ],
      rule,
    )
    expect(due).toMatchObject({ basis: 'rhythm', intervalDays: 61 })
  })
})

describe('daysUntil', () => {
  it('counts days to the due day, negative once past', () => {
    expect(daysUntil('2026-12-10', '2026-12-04')).toBe(6)
    expect(daysUntil('2026-12-01', '2026-12-04')).toBe(-3)
  })
})

describe('fillReminderMessage', () => {
  it('fills the default text', () => {
    const text = fillReminderMessage(null, {
      name: 'Andi',
      plate: 'B1234ABC',
      motor: 'Honda Beat',
      lastDay: '2026-10-01',
      store: 'Mr Bengkel',
    })
    expect(text).toContain(
      'Halo Andi, kami dari Mr Bengkel. Motor B1234ABC terakhir servis di tempat kami tanggal 1 Oktober 2026.',
    )
  })

  it("fills the store's own text", () => {
    expect(
      fillReminderMessage('{nama} · {motor} · {plat}', {
        name: 'Siti',
        plate: 'B5678XYZ',
        motor: null,
        lastDay: '2026-10-01',
        store: 'X',
      }),
    ).toBe('Siti · B5678XYZ · B5678XYZ')
  })
})
