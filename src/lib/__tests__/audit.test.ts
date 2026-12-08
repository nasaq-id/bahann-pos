const inserts: Record<string, unknown[]> = {}
const answers: Record<string, { error: { code?: string; message?: string } | null }[]> = {}

jest.mock('@/infra/supabase/server', () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      insert: async (row: unknown) => {
        ;(inserts[table] ??= []).push(row)
        return answers[table]?.shift() ?? { error: null }
      },
    }),
  },
}))
jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn(), debug: jest.fn(), warn: jest.fn() } }))

import { createAuditLog, insertAuditRow, isTransientAuditError, withUuidEntity, type AuditRow } from '@/lib/audit'
import { logger } from '@/lib/logger'

const USER = '00000000-0000-4000-8000-000000000001'
const ENTITY = '00000000-0000-4000-8000-0000000000e1'

beforeEach(() => {
  for (const k of Object.keys(inserts)) delete inserts[k]
  for (const k of Object.keys(answers)) delete answers[k]
  jest.clearAllMocks()
})

describe('withUuidEntity', () => {
  it('keeps a uuid reference', () => {
    expect(withUuidEntity({ entity_id: ENTITY, metadata: null })).toEqual({ entity_id: ENTITY, metadata: null })
  })

  it("moves a reference that is not a uuid ('bulk', 'all') to metadata", () => {
    expect(withUuidEntity({ entity_id: 'bulk', metadata: { count: 3 } })).toEqual({
      entity_id: null,
      metadata: { count: 3, entityRef: 'bulk' },
    })
  })
})

describe('isTransientAuditError', () => {
  it('tries again after a dropped connection', () => {
    expect(isTransientAuditError({ message: 'TypeError: fetch failed' })).toBe(true)
    expect(isTransientAuditError({ code: '57014', message: 'canceling statement due to statement timeout' })).toBe(true)
  })

  it('does not try again a value the database refuses', () => {
    expect(isTransientAuditError({ code: '22P02', message: 'invalid input syntax for type uuid' })).toBe(false)
    expect(isTransientAuditError({ code: '23502', message: 'null value in column' })).toBe(false)
    expect(isTransientAuditError({ code: 'PGRST204', message: 'column not found' })).toBe(false)
  })
})

describe('insertAuditRow', () => {
  const row = { id: ENTITY } as AuditRow

  it('tries a transient failure again until it is written', async () => {
    const insert = jest
      .fn()
      .mockResolvedValueOnce({ error: { message: 'fetch failed' } })
      .mockResolvedValueOnce({ error: null })
    await expect(insertAuditRow(row, insert, [0, 0])).resolves.toEqual({ error: null, attempts: 2 })
  })

  it('counts a duplicate id as written: an earlier try got through though its answer was lost', async () => {
    const insert = jest
      .fn()
      .mockResolvedValueOnce({ error: { message: 'fetch failed' } })
      .mockResolvedValueOnce({ error: { code: '23505', message: 'duplicate key' } })
    await expect(insertAuditRow(row, insert, [0, 0])).resolves.toEqual({ error: null, attempts: 2 })
  })

  it('stops after three tries', async () => {
    const insert = jest.fn().mockResolvedValue({ error: { message: 'fetch failed' } })
    const result = await insertAuditRow(row, insert, [0, 0])
    expect(result.attempts).toBe(3)
    expect(result.error?.message).toBe('fetch failed')
  })

  it('does not try a refused value again', async () => {
    const insert = jest.fn().mockResolvedValue({ error: { code: '23503', message: 'foreign key' } })
    const result = await insertAuditRow(row, insert, [0, 0])
    expect(result.attempts).toBe(1)
  })
})

describe('createAuditLog', () => {
  const data = { userId: USER, userEmail: 'a@b.c', action: 'UPDATE' as const, entityType: 'product' as const }

  it("writes an entry whose reference is not a uuid instead of losing it (products 'bulk')", async () => {
    await createAuditLog({ ...data, entityId: 'bulk', metadata: { count: 2 } })
    const [written] = inserts.audit_logs as AuditRow[]
    expect(written).toMatchObject({ entity_id: null, metadata: { count: 2, entityRef: 'bulk' } })
    expect(written.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(inserts.audit_log_failures).toBeUndefined()
  })

  it('keeps a refused entry whole in audit_log_failures, under the same id', async () => {
    answers.audit_logs = [{ error: { code: '23503', message: 'violates foreign key constraint' } }]
    await createAuditLog({ ...data, entityId: ENTITY })
    const [tried] = inserts.audit_logs as AuditRow[]
    const [kept] = inserts.audit_log_failures as {
      audit_id: string
      entry: AuditRow
      error_code: string
      attempts: number
    }[]
    expect(kept).toMatchObject({ audit_id: tried.id, entry: tried, error_code: '23503', attempts: 1 })
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('kept in audit_log_failures'),
      expect.anything(),
      expect.anything(),
    )
  })

  it('reports the whole entry when it cannot be kept either, and never throws', async () => {
    answers.audit_logs = [{ error: { code: '23503', message: 'foreign key' } }]
    answers.audit_log_failures = [{ error: { message: 'down' } }]
    await expect(createAuditLog({ ...data, entityId: ENTITY })).resolves.toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('exists only in this report'),
      expect.anything(),
      expect.objectContaining({ auditRow: expect.objectContaining({ entity_id: ENTITY }) }),
    )
  })
})
