// Rules for a sale made on an offline client and sent later. The client says when it happened and that it was
// already paid, so the server relaxes some checks (stock, an open shift). These bounds keep that from being a way
// around them: the time must be plausible, inside its shift, and the plan limit still applies with some headroom.
import { DomainException, DomainErrorCode } from '@/domain/errors/DomainException'

/** How old an offline sale may be when it reaches the server. */
export const OFFLINE_SALE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

/** Allowed difference between the client's clock and the server's. */
export const OFFLINE_CLOCK_SKEW_MS = 10 * 60 * 1000

/** Offline sales may go this far past a monthly plan limit (the customer already paid), but no further. */
export function offlinePlanCeiling(limit: number): number {
  return limit + Math.max(10, Math.ceil(limit * 0.2))
}

/**
 * Refuses an offline sale whose time is in the future, too old, or outside the shift it claims.
 * A refused sale stays on the device for the owner to see (migration 067).
 */
export function checkOfflineSaleTime(
  occurredAt: Date,
  now: Date,
  shift?: { openedAt: Date | null; closedAt: Date | null } | null,
): void {
  const at = occurredAt.getTime()
  if (!Number.isFinite(at)) {
    throw new DomainException(DomainErrorCode.OFFLINE_SALE_TIME_INVALID, 'Invalid offline sale time')
  }
  if (at > now.getTime() + OFFLINE_CLOCK_SKEW_MS) {
    throw new DomainException(DomainErrorCode.OFFLINE_SALE_TIME_INVALID, 'An offline sale cannot be in the future')
  }
  if (at < now.getTime() - OFFLINE_SALE_MAX_AGE_MS) {
    throw new DomainException(
      DomainErrorCode.OFFLINE_SALE_TIME_INVALID,
      'This offline sale is too old to record automatically',
    )
  }
  if (shift?.openedAt && at < shift.openedAt.getTime() - OFFLINE_CLOCK_SKEW_MS) {
    throw new DomainException(
      DomainErrorCode.OFFLINE_SALE_TIME_INVALID,
      'The offline sale is dated before its shift opened',
    )
  }
  if (shift?.closedAt && at > shift.closedAt.getTime() + OFFLINE_CLOCK_SKEW_MS) {
    throw new DomainException(
      DomainErrorCode.OFFLINE_SALE_TIME_INVALID,
      'The offline sale is dated after its shift closed',
    )
  }
}
