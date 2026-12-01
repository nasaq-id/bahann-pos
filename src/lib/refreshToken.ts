/**
 * Refresh Token Management System
 *
 * Implements secure refresh token rotation for improved security.
 * Refresh tokens allow long-lived sessions while keeping access tokens short-lived.
 */

import { createHash, randomBytes } from 'crypto'
import { supabaseAdmin as supabase } from '@/infra/supabase/server'
import { signJWT, type JWTPayload } from './jwt'
import { logger } from './logger'

// Configuration
const REFRESH_TOKEN_EXPIRY_DAYS = 30
const ACCESS_TOKEN_EXPIRY = '15m' // Short-lived; matches JWT_EXPIRES_IN

export interface RefreshTokenData {
  id: string
  userId: string
  tokenHash: string
  expiresAt: Date
  createdAt: Date
  usedAt?: Date
  revokedAt?: Date
  deviceInfo?: Record<string, any>
  ipAddress?: string
}

/** Why a session may not be issued: the account itself, or the tenant it belongs to, is suspended. */
export type SuspensionReason = 'USER' | 'TENANT'

export class AccountSuspendedError extends Error {
  constructor(readonly reason: SuspensionReason) {
    super(reason === 'USER' ? 'Account suspended' : 'Tenant suspended')
    this.name = 'AccountSuspendedError'
  }
}

/**
 * A superadmin suspends a tenant by flagging its owner (users.id = tenant_id), so
 * staff are checked against the owner's flag as well as their own. A tenant_id with
 * no owner row (the superadmin's own account has one) has no owner flag to inherit.
 */
async function suspensionOf(user: { id: string; tenant_id: string | null; is_suspended: boolean | null }): Promise<SuspensionReason | null> {
  if (user.is_suspended) return 'USER'
  if (!user.tenant_id || user.tenant_id === user.id) return null
  const { data: owner, error } = await supabase.from('users').select('is_suspended').eq('id', user.tenant_id).maybeSingle()
  if (error) throw new Error(`Failed to check tenant suspension: ${error.message}`)
  return owner?.is_suspended ? 'TENANT' : null
}

/**
 * Generate a secure random refresh token
 *
 * @returns Cryptographically secure random token (hex string)
 */
function generateRefreshToken(): string {
  // Generate 32 bytes (256 bits) of random data
  return randomBytes(32).toString('hex')
}

/**
 * Hash a refresh token using SHA-256
 * NEVER store plain refresh tokens in database
 *
 * @param token - Plain refresh token
 * @returns SHA-256 hash of token
 */
function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * Create a new refresh token for a user
 *
 * @param userId - User ID
 * @param metadata - Optional device info and IP address
 * @returns Object containing refresh token and access token
 */
export async function createRefreshToken(
  userId: string,
  metadata?: {
    deviceInfo?: Record<string, any>
    ipAddress?: string
  }
): Promise<{ refreshToken: string; accessToken: string }> {
  try {
    // Get user data for JWT payload
    const { data: user, error: userError } = await supabase
      .from('users')
      .select('id, email, name, outlet_id, role, tenant_id, is_suspended')
      .eq('id', userId)
      .single()

    if (userError || !user) {
      throw new Error('User not found')
    }

    // Every session starts here, at login and at each refresh, so a suspension
    // ends open sessions within one access-token lifetime.
    const suspension = await suspensionOf(user)
    if (suspension) throw new AccountSuspendedError(suspension)

    // No server-side session record is created: the signed access token below is
    // the single source of truth, and this row in refresh_tokens is what makes
    // the session revocable.

    // Generate refresh token
    const refreshToken = generateRefreshToken()
    const tokenHash = hashToken(refreshToken)

    // Calculate expiry
    const expiresAt = new Date()
    expiresAt.setDate(expiresAt.getDate() + REFRESH_TOKEN_EXPIRY_DAYS)

    // Store refresh token in database
    const { error: insertError } = await supabase
      .from('refresh_tokens')
      .insert({
        user_id: userId,
        token_hash: tokenHash,
        expires_at: expiresAt.toISOString(),
        device_info: metadata?.deviceInfo || null,
        ip_address: metadata?.ipAddress || null,
      })

    if (insertError) {
      logger.error('Failed to store refresh token', insertError)

      // Provide helpful error message
      if (insertError.message?.includes('relation "refresh_tokens" does not exist')) {
        throw new Error(
          'Refresh tokens table not found. Please run migration 006_refresh_tokens.sql in Supabase Dashboard.\n' +
          'Location: supabase/migrations/006_refresh_tokens.sql'
        )
      }

      throw new Error(`Failed to create refresh token: ${insertError.message}`)
    }

    // Generate short-lived access token (30 min, not 7 days)
    const jwtPayload: JWTPayload = {
      userId: user.id,
      email: user.email,
      name: user.name,
      outletId: user.outlet_id || undefined,
      role: user.role || undefined,
      tenantId: user.tenant_id || undefined,
    }

    const accessToken = signJWT(jwtPayload, ACCESS_TOKEN_EXPIRY)

    logger.info('Refresh token created', { userId })

    return {
      refreshToken,
      accessToken,
    }
  } catch (error) {
    logger.error('Error creating refresh token', error)
    throw error
  }
}

/**
 * The refresh token itself is not accepted (unknown, expired, used before, revoked): the session is over and the
 * user must log in again. Other errors from rotation are failures of the server, not of the token.
 */
export class RefreshTokenRejectedError extends Error {
  constructor(readonly reason: 'unknown' | 'expired' | 'reused' | 'revoked') {
    super(`Refresh token rejected: ${reason}`)
    this.name = 'RefreshTokenRejectedError'
  }
}

/**
 * Rotate refresh token (generate new tokens and invalidate old one)
 * This implements refresh token rotation for security
 *
 * @param refreshToken - Current refresh token
 * @returns New refresh token and access token
 */
export async function rotateRefreshToken(
  refreshToken: string
): Promise<{ refreshToken: string; accessToken: string }> {
  try {
    const tokenHash = hashToken(refreshToken)

    // Find refresh token in database
    const { data: storedToken, error: fetchError } = await supabase
      .from('refresh_tokens')
      .select('*')
      .eq('token_hash', tokenHash)
      .single()

    // PGRST116: no row, the token is unknown. Any other error is the database failing, not the token.
    if (fetchError && fetchError.code !== 'PGRST116') throw new Error(`Failed to read refresh token: ${fetchError.message}`)
    if (!storedToken) {
      throw new RefreshTokenRejectedError('unknown')
    }

    // Check if token is expired
    if (new Date(storedToken.expires_at) < new Date()) {
      throw new RefreshTokenRejectedError('expired')
    }

    // Check if token was already used (prevents reuse attacks)
    if (storedToken.used_at) {
      logger.warn('Refresh token reuse detected', {
        userId: storedToken.user_id,
        tokenId: storedToken.id,
      })
      // Revoke all tokens for this user (possible security breach)
      await revokeAllUserTokens(storedToken.user_id)
      throw new RefreshTokenRejectedError('reused')
    }

    // Check if token was revoked
    if (storedToken.revoked_at) {
      throw new RefreshTokenRejectedError('revoked')
    }

    // Mark old token as used
    await supabase
      .from('refresh_tokens')
      .update({ used_at: new Date().toISOString() })
      .eq('id', storedToken.id)

    // Create new refresh token
    const newTokens = await createRefreshToken(storedToken.user_id, {
      deviceInfo: storedToken.device_info || undefined,
      ipAddress: storedToken.ip_address || undefined,
    })

    logger.info('Refresh token rotated', { userId: storedToken.user_id })

    return newTokens
  } catch (error) {
    if (error instanceof RefreshTokenRejectedError) logger.warn('Refresh token rejected', { reason: error.reason })
    else logger.error('Error rotating refresh token', error)
    throw error
  }
}

/**
 * Revoke a specific refresh token
 *
 * @param refreshToken - Refresh token to revoke
 */
export async function revokeRefreshToken(refreshToken: string): Promise<void> {
  try {
    const tokenHash = hashToken(refreshToken)

    const { error } = await supabase
      .from('refresh_tokens')
      .update({ revoked_at: new Date().toISOString() })
      .eq('token_hash', tokenHash)

    if (error) {
      logger.error('Failed to revoke refresh token', error)
      throw new Error('Failed to revoke refresh token')
    }

    logger.info('Refresh token revoked')
  } catch (error) {
    logger.error('Error revoking refresh token', error)
    throw error
  }
}

/**
 * Revoke all refresh tokens for a user
 * Use when: password change, security breach detected, user logout from all devices
 *
 * @param userId - User ID
 */
export async function revokeAllUserTokens(userId: string): Promise<void> {
  try {
    const { error } = await supabase
      .from('refresh_tokens')
      .update({ revoked_at: new Date().toISOString() })
      .eq('user_id', userId)
      .is('revoked_at', null)

    if (error) {
      logger.error('Failed to revoke all user tokens', error)
      throw new Error('Failed to revoke all user tokens')
    }

    logger.info('All refresh tokens revoked for user', { userId })
  } catch (error) {
    logger.error('Error revoking all user tokens', error)
    throw error
  }
}

/**
 * Get all active refresh tokens for a user
 * Useful for showing "active sessions" to users
 *
 * @param userId - User ID
 * @returns Array of active refresh tokens (without actual token values)
 */
export async function getUserActiveTokens(userId: string): Promise<RefreshTokenData[]> {
  try {
    const { data, error } = await supabase
      .from('refresh_tokens')
      .select('*')
      .eq('user_id', userId)
      .is('revoked_at', null)
      .is('used_at', null)
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false })

    if (error) {
      logger.error('Failed to fetch user tokens', error)
      throw new Error('Failed to fetch user tokens')
    }

    return (data || []).map((token) => ({
      id: token.id,
      userId: token.user_id,
      tokenHash: token.token_hash,
      expiresAt: new Date(token.expires_at),
      createdAt: new Date(token.created_at),
      usedAt: token.used_at ? new Date(token.used_at) : undefined,
      revokedAt: token.revoked_at ? new Date(token.revoked_at) : undefined,
      deviceInfo: token.device_info || undefined,
      ipAddress: token.ip_address || undefined,
    }))
  } catch (error) {
    logger.error('Error fetching user tokens', error)
    throw error
  }
}

/**
 * Cleanup expired and used refresh tokens
 * Should be run periodically (e.g., daily via cron job)
 */
export async function cleanupExpiredTokens(): Promise<void> {
  try {
    const { error } = await supabase.rpc('cleanup_expired_refresh_tokens')

    if (error) {
      logger.error('Failed to cleanup expired tokens', error)
    } else {
      logger.info('Expired tokens cleaned up successfully')
    }
  } catch (error) {
    logger.error('Error cleaning up expired tokens', error)
  }
}
