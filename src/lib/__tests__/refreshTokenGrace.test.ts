/** @jest-environment node */
import {
  REFRESH_REUSE_GRACE_MS,
  RefreshTokenRejectedError,
  refreshTokenDecision,
  rotateRefreshToken,
} from '../refreshToken'
import { createHash } from 'crypto'

type TokenRow = {
  id: string
  user_id: string
  token_hash: string
  expires_at: string
  used_at: string | null
  revoked_at: string | null
}

const tokens: TokenRow[] = []
let nextId = 0

const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
const agoMs = (ms: number) => new Date(Date.now() - ms).toISOString()

/** A small in-memory refresh_tokens table, with the query shapes refreshToken.ts uses. */
function refreshTokensTable() {
  return {
    select: () => ({
      eq: (_column: string, value: string) => ({
        single: async () => {
          const row = tokens.find((t) => t.token_hash === value)
          return row ? { data: { ...row }, error: null } : { data: null, error: { code: 'PGRST116', message: 'none' } }
        },
      }),
    }),
    insert: async (row: Omit<TokenRow, 'id' | 'used_at' | 'revoked_at'>) => {
      tokens.push({ ...row, id: `t${++nextId}`, used_at: null, revoked_at: null })
      return { error: null }
    },
    update: (patch: Partial<TokenRow>) => {
      const filters: Array<(t: TokenRow) => boolean> = []
      const apply = () => {
        const hit = tokens.filter((t) => filters.every((f) => f(t)))
        hit.forEach((t) => Object.assign(t, patch))
        return hit
      }
      const chain = {
        eq: (column: keyof TokenRow, value: unknown) => {
          filters.push((t) => t[column] === value)
          return chain
        },
        is: (column: keyof TokenRow, value: null) => {
          filters.push((t) => t[column] === value)
          return chain
        },
        select: async () => ({ data: apply().map((t) => ({ id: t.id })), error: null }),
        then: (resolve: (v: { error: null }) => void) => {
          apply()
          resolve({ error: null })
        },
      }
      return chain
    },
  }
}

jest.mock('@/infra/supabase/server', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'refresh_tokens') return refreshTokensTable()
      return {
        select: () => ({
          eq: (_column: string, id: string) => ({
            single: async () => ({
              data: { id, email: 'c@example.com', name: 'c', outlet_id: null, role: 'user', tenant_id: id },
              error: null,
            }),
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }
    },
  },
}))
jest.mock('../jwt', () => ({ signJWT: () => 'signed-access-token' }))

function addToken(plain: string, row: Partial<TokenRow> = {}) {
  tokens.push({
    id: `t${++nextId}`,
    user_id: 'cashier',
    token_hash: hash(plain),
    expires_at: inDays(30),
    used_at: null,
    revoked_at: null,
    ...row,
  })
}

const live = () => tokens.filter((t) => !t.revoked_at && !t.used_at)

beforeEach(() => {
  tokens.length = 0
  nextId = 0
})

describe('refreshTokenDecision', () => {
  const now = new Date('2026-12-20T08:33:24.721Z')
  const base = { expires_at: '2027-01-19T00:00:00Z', used_at: null, revoked_at: null }

  it('rotates an unused token', () => {
    expect(refreshTokenDecision(base, now)).toBe('rotate')
  })

  it('accepts a token rotated within the grace window (two tabs renewing together)', () => {
    expect(refreshTokenDecision({ ...base, used_at: '2026-12-20T08:33:24.554Z' }, now)).toBe('grace')
    const edge = new Date(now.getTime() - REFRESH_REUSE_GRACE_MS).toISOString()
    expect(refreshTokenDecision({ ...base, used_at: edge }, now)).toBe('grace')
  })

  it('treats a token rotated before the grace window as reuse', () => {
    const old = new Date(now.getTime() - REFRESH_REUSE_GRACE_MS - 1).toISOString()
    expect(refreshTokenDecision({ ...base, used_at: old }, now)).toBe('reused')
  })

  it('gives no grace to a used token that was revoked', () => {
    expect(
      refreshTokenDecision(
        { ...base, used_at: '2026-12-20T08:33:24.554Z', revoked_at: '2026-12-20T08:33:24.600Z' },
        now,
      ),
    ).toBe('reused')
  })

  it('refuses expired and revoked tokens', () => {
    expect(refreshTokenDecision({ ...base, expires_at: '2026-12-01T00:00:00Z' }, now)).toBe('expired')
    expect(refreshTokenDecision({ ...base, revoked_at: '2026-12-20T08:00:00Z' }, now)).toBe('revoked')
  })
})

describe('rotateRefreshToken', () => {
  it('rotates once and marks the old token used', async () => {
    addToken('old')
    const next = await rotateRefreshToken('old')
    expect(next.accessToken).toBe('signed-access-token')
    expect(tokens.find((t) => t.token_hash === hash('old'))?.used_at).not.toBeNull()
    expect(tokens.find((t) => t.token_hash === hash(next.refreshToken))?.used_at).toBeNull()
  })

  it('lets a second tab presenting the same token right after the rotation in, without revoking anything', async () => {
    addToken('old')
    const first = await rotateRefreshToken('old')
    const second = await rotateRefreshToken('old')
    expect(second.refreshToken).not.toBe(first.refreshToken)
    expect(tokens.some((t) => t.revoked_at)).toBe(false)
    // Both tabs' new tokens are live sessions.
    expect(live().map((t) => t.token_hash)).toEqual(
      expect.arrayContaining([hash(first.refreshToken), hash(second.refreshToken)]),
    )
  })

  it('handles two renewals racing on the same unused token', async () => {
    addToken('old')
    const [a, b] = await Promise.all([rotateRefreshToken('old'), rotateRefreshToken('old')])
    expect(a.accessToken).toBe('signed-access-token')
    expect(b.accessToken).toBe('signed-access-token')
    expect(tokens.some((t) => t.revoked_at)).toBe(false)
  })

  it('still revokes every token of the user when an old rotated token comes back after the grace window', async () => {
    addToken('stolen', { used_at: agoMs(REFRESH_REUSE_GRACE_MS + 5_000) })
    addToken('current')
    addToken('other-device')
    await expect(rotateRefreshToken('stolen')).rejects.toEqual(new RefreshTokenRejectedError('reused'))
    expect(tokens.every((t) => t.revoked_at)).toBe(true)
  })

  it('refuses a logged-out (revoked) token and an unknown one', async () => {
    addToken('logged-out', { revoked_at: agoMs(1_000) })
    await expect(rotateRefreshToken('logged-out')).rejects.toEqual(new RefreshTokenRejectedError('revoked'))
    await expect(rotateRefreshToken('nope')).rejects.toEqual(new RefreshTokenRejectedError('unknown'))
  })
})
