import { activityAction, activityEntry, sanitizeInput } from '@/server/lib/activityLog'

const who = { userId: '11111111-1111-4111-8111-111111111111', email: 'owner@store.test' }
const base = { input: {}, ok: true, durationMs: 12, ownEntries: 0 }

describe('activity log', () => {
  it('hides secrets, shortens bulky values and long lists', () => {
    const out = sanitizeInput({
      email: 'a@b.test',
      password: 'rahasia',
      pin: '123456',
      newPin: '654321',
      refreshToken: 'abc',
      logoBase64: 'x'.repeat(500),
      note: 'y'.repeat(400),
      rows: Array.from({ length: 25 }, (_, i) => ({ row: i })),
    }) as Record<string, unknown>
    expect(out.email).toBe('a@b.test')
    expect(out.password).toBe('[hidden]')
    expect(out.pin).toBe('[hidden]')
    expect(out.newPin).toBe('[hidden]')
    expect(out.refreshToken).toBe('[hidden]')
    expect(out.logoBase64).toBe('[500 chars]')
    expect((out.note as string).length).toBe(301)
    expect(out.rows).toMatchObject({ count: 25 })
    expect((out.rows as { first: unknown[] }).first).toHaveLength(20)
  })

  it('names the action from the procedure', () => {
    expect(activityAction('stock.receive')).toBe('CREATE')
    expect(activityAction('products.importCatalog')).toBe('CREATE')
    expect(activityAction('products.delete')).toBe('DELETE')
    expect(activityAction('transactions.void')).toBe('DELETE')
    expect(activityAction('shifts.close')).toBe('UPDATE')
    expect(activityAction('shifts.submit')).toBe('UPDATE')
    expect(activityAction('businessProfile.setDisplayName')).toBe('UPDATE')
  })

  it('logs a success only when the procedure wrote no entry of its own', () => {
    expect(activityEntry(who, { ...base, path: 'stock.receive', ownEntries: 1 })).toBeNull()
    const entry = activityEntry(who, {
      ...base,
      path: 'stock.receive',
      input: { productId: '22222222-2222-4222-8222-222222222222', quantity: 3 },
    })!
    expect(entry).toMatchObject({
      action: 'CREATE',
      entityType: 'stock',
      entityId: '22222222-2222-4222-8222-222222222222',
      metadata: { source: 'activity', procedure: 'stock.receive', ok: true, input: { quantity: 3 } },
    })
  })

  it('logs a refused change even when the procedure wrote entries, with the reason', () => {
    const entry = activityEntry(who, {
      ...base,
      path: 'transactions.void',
      ok: false,
      ownEntries: 1,
      error: { code: 'FORBIDDEN', message: 'PIN salah' },
    })!
    expect(entry.action).toBe('FAILED')
    expect(entry.metadata).toMatchObject({ ok: false, error: { code: 'FORBIDDEN', message: 'PIN salah' } })
  })

  it('skips heartbeats and sync reports', () => {
    expect(activityEntry(who, { ...base, path: 'posDevices.heartbeat' })).toBeNull()
    expect(activityEntry(who, { ...base, path: 'posDevices.reportSync' })).toBeNull()
  })
})
