const rows = new Set<string>()
let failReads = false
let reads = 0

jest.mock('@/infra/supabase/server', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: (_column: string, hash: string) => ({
          maybeSingle: async () => {
            reads++
            if (failReads) return { data: null, error: { message: 'down' } }
            return { data: rows.has(hash) ? { token_hash: hash } : null, error: null }
          },
        }),
      }),
      upsert: async (row: { token_hash: string }) => {
        rows.add(row.token_hash)
        return { error: null }
      },
      delete: () => ({ lt: async () => ({ error: null }) }),
    }),
  },
}))
jest.mock('@/lib/logger', () => ({ logger: { error: jest.fn() } }))

import { isAccessTokenRevoked, revokeAccessToken } from '../accessTokenRevocation'

const inFiveMinutes = () => Math.floor(Date.now() / 1000) + 300

describe('access token revocation', () => {
  beforeEach(() => {
    failReads = false
    reads = 0
  })

  it('accepts a token nobody logged out, and checks the table again only after a few seconds', async () => {
    expect(await isAccessTokenRevoked('token-a', inFiveMinutes())).toBe(false)
    expect(await isAccessTokenRevoked('token-a', inFiveMinutes())).toBe(false)
    expect(reads).toBe(1)
  })

  it('refuses a token at once after its logout, on this instance and on another', async () => {
    await revokeAccessToken('token-b', 'user-1', inFiveMinutes())
    expect(await isAccessTokenRevoked('token-b', inFiveMinutes())).toBe(true)
    expect(rows.size).toBe(1)
  })

  it('a revoked token read from the table stays refused', async () => {
    const { createHash } = await import('node:crypto')
    rows.add(createHash('sha256').update('token-c').digest('hex'))
    expect(await isAccessTokenRevoked('token-c', inFiveMinutes())).toBe(true)
  })

  it('accepts the token when the table cannot be read, so nobody is locked out', async () => {
    failReads = true
    expect(await isAccessTokenRevoked('token-d', inFiveMinutes())).toBe(false)
  })
})
