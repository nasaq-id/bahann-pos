import { TRPCError } from '@trpc/server'
import { checkRateLimit, getRemainingAttempts, RateLimitPresets } from '@/lib/security/rateLimiter'

/**
 * Checks a user's approval PIN. Only wrong PINs count: after five in 15 minutes the account's PIN is refused until the
 * window passes, so a four-digit PIN cannot be guessed at the counter, and an owner approving many voids is never held up.
 */
export async function assertPin(userId: string, pin: string, pinHash: string): Promise<void> {
  const key = `pin:${userId}`
  if ((await getRemainingAttempts(key, RateLimitPresets.PIN)) <= 0) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'PIN salah terlalu sering. Coba lagi dalam 15 menit.' })
  }
  const bcrypt = await import('bcryptjs')
  if (!(await bcrypt.compare(pin, pinHash))) {
    await checkRateLimit(key, RateLimitPresets.PIN)
    // Not UNAUTHORIZED: that means "session expired" to the client (src/lib/trpc/authFetch.ts), which would refresh
    // the session and send the same wrong PIN again, counting it twice.
    throw new TRPCError({ code: 'FORBIDDEN', message: 'PIN salah' })
  }
}
