/**
 * How a sale was paid, for lists, receipts and the dashboard.
 *
 * A sale stores only a broad kind (`cash`, `card`, `transfer`, `ewallet`): a QRIS payment is kept as `ewallet` and a
 * debit or credit card as `card`. Its payment row knows the method it used (`payment_methods.code`), so that code
 * names the method when it is one the broad kind hides.
 */
export type SaleMethod = 'cash' | 'card' | 'transfer' | 'ewallet' | 'qris' | 'debit' | 'credit'

const DETAIL_BY_CODE: Record<string, SaleMethod> = {
  qris_static: 'qris',
  debit_card: 'debit',
  credit_card: 'credit',
}

export interface SalePaymentCode {
  code: string | null | undefined
  status?: string | null
}

/** The method to show for a sale: the detail its payment gives (paid first), else the stored kind. */
export function saleMethod(stored: string | null | undefined, payments: SalePaymentCode[] = []): string | null {
  const paid = payments.filter((p) => p.status === 'paid')
  for (const p of [...paid, ...payments]) {
    const detail = p.code ? DETAIL_BY_CODE[p.code] : undefined
    if (detail) return detail
  }
  return stored ?? null
}

/** Stored kinds whose payment row may name a more precise method. */
export const REFINABLE_KINDS: ReadonlySet<string> = new Set(['card', 'ewallet'])
