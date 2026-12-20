import { z } from 'zod'

/**
 * The largest amount a money input accepts: far above any real sale or drawer, and below what the database's
 * numeric(15,2) columns hold, so an absurd number is refused as bad input instead of failing in the database.
 */
export const MONEY_MAX = 1_000_000_000_000

/**
 * A whole-rupiah amount from 0 to `max`. Rupiah has no smaller unit in cash, so a drawer count can never match a
 * fraction; prices, discounts, cash given, refunds and expenses are all whole.
 */
export function rupiahAmount(max: number = MONEY_MAX) {
  return z.number().int('Amount must be whole rupiah').min(0).max(max)
}
