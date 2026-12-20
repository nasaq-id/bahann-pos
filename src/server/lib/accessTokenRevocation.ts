import { createHash } from 'node:crypto'
import { supabaseAdmin } from '@/infra/supabase/server'
import { logger } from '@/lib/logger'

/**
 * Access tokens ended by a logout (migration 085). A token is checked against the table at most every
 * NOT_REVOKED_TTL_MS per server instance; a revoked one is remembered until it expires. When the database cannot
 * be read the token is accepted: an unreachable store must never lock users out (see src/lib/redis-upstash.ts).
 */
const NOT_REVOKED_TTL_MS = 10_000
const MAX_ENTRIES = 5_000
const cache = new Map<string, { revoked: boolean; until: number }>()

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex')

function remember(hash: string, revoked: boolean, until: number) {
  if (cache.size >= MAX_ENTRIES) {
    const now = Date.now()
    for (const [key, entry] of cache) if (entry.until <= now) cache.delete(key)
    if (cache.size >= MAX_ENTRIES) cache.clear()
  }
  cache.set(hash, { revoked, until })
}

export async function isAccessTokenRevoked(token: string, expiresAtSec?: number): Promise<boolean> {
  const hash = hashOf(token)
  const known = cache.get(hash)
  if (known && known.until > Date.now()) return known.revoked
  const { data, error } = await supabaseAdmin
    .from('revoked_access_tokens')
    .select('token_hash')
    .eq('token_hash', hash)
    .maybeSingle()
  if (error) {
    logger.error('Failed to check revoked access tokens', { error: error.message })
    return false
  }
  const revoked = !!data
  const tokenEnd = expiresAtSec ? expiresAtSec * 1000 : Date.now() + 15 * 60_000
  remember(hash, revoked, revoked ? tokenEnd : Math.min(Date.now() + NOT_REVOKED_TTL_MS, tokenEnd))
  return revoked
}

export async function revokeAccessToken(token: string, userId: string | null, expiresAtSec?: number): Promise<void> {
  const hash = hashOf(token)
  const expiresAt = new Date(expiresAtSec ? expiresAtSec * 1000 : Date.now() + 15 * 60_000)
  remember(hash, true, expiresAt.getTime())
  const { error } = await supabaseAdmin
    .from('revoked_access_tokens')
    .upsert({ token_hash: hash, user_id: userId, expires_at: expiresAt.toISOString() }, { onConflict: 'token_hash' })
  if (error) throw new Error(`Failed to revoke the access token: ${error.message}`)
  // Rows past their token's expiry are no longer needed.
  await supabaseAdmin.from('revoked_access_tokens').delete().lt('expires_at', new Date().toISOString())
}
