/**
 * Which payment methods a store can offer at the counter, and which it has switched on.
 *
 * The same rules decide the owner's switches (Pengaturan → Pembayaran), the superadmin's switches on the tenant page,
 * the cashier's method tiles (payments.getActiveMethods) and what checkout accepts (runCheckout).
 *
 * Rows with tenant_id NULL are platform templates (name, type, icon, order, never account details); a store's own row
 * overrides its template. Methods that pay into the store's own account (QRIS, transfer, e-wallet) are only ready from
 * the store's own row, never from a template.
 */

/** Why a method cannot be switched on yet. */
export type MethodMissing =
  /** QRIS without the store's QRIS image. */
  | 'qris_image'
  /** Bank transfer without bank name, account number and account holder. */
  | 'bank_account'
  /** E-wallet without the store's number. */
  | 'ewallet_phone'
  /** A code the cashier screens do not know how to take. */
  | 'unsupported'

/** Something to know about a ready method that does not stop it. */
export type MethodWarning =
  /** QRIS image saved but its text could not be read: the customer types the amount. */
  'qris_no_payload'

export interface MethodRowLike {
  code: string
  name: string
  is_active: boolean | null
  tenant_id: string | null
  account_details?: unknown
  display_order?: number | null
}

export interface StoreMethod<R extends MethodRowLike = MethodRowLike> {
  code: string
  name: string
  /** The store could take money this way now. */
  ready: boolean
  missing: MethodMissing | null
  warning: MethodWarning | null
  /** Offered at the counter: ready and switched on. */
  active: boolean
  /** Cash: always offered, its switch cannot be turned off. */
  alwaysOn: boolean
  /** The row that applies (the store's own, else the template); null for cash made up when no row exists. */
  row: R | null
  displayOrder: number
}

export const CASH_CODE = 'cash'

/** Methods that pay into the store's own account and need its settings first. */
export const STORE_ACCOUNT_CODES: ReadonlySet<string> = new Set(['qris_static', 'bank_transfer', 'ewallet_manual'])

/** Methods that need no setup: the money is counted or goes through the store's own EDC machine. */
const NO_SETUP_CODES: ReadonlySet<string> = new Set([CASH_CODE, 'debit_card', 'credit_card'])

function details(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function filled(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Whether a method is ready, from its code and the account details on the store's own row (null when the store has
 * no row of its own).
 */
export function methodReadiness(
  code: string,
  ownAccountDetails: unknown,
): { ready: boolean; missing: MethodMissing | null; warning: MethodWarning | null } {
  if (NO_SETUP_CODES.has(code)) return { ready: true, missing: null, warning: null }
  const d = details(ownAccountDetails)
  if (code === 'qris_static') {
    if (!filled(d.imageBase64)) return { ready: false, missing: 'qris_image', warning: null }
    return { ready: true, missing: null, warning: filled(d.qrisPayload) ? null : 'qris_no_payload' }
  }
  if (code === 'bank_transfer') {
    const ok = filled(d.bankName) && filled(d.accountNumber) && filled(d.accountHolder)
    return ok ? { ready: true, missing: null, warning: null } : { ready: false, missing: 'bank_account', warning: null }
  }
  if (code === 'ewallet_manual') {
    return filled(d.phone)
      ? { ready: true, missing: null, warning: null }
      : { ready: false, missing: 'ewallet_phone', warning: null }
  }
  return { ready: false, missing: 'unsupported', warning: null }
}

/**
 * One entry per method the platform or the store knows (templates and the store's own rows), in display order, cash
 * first. Cash is always there and always on, even without a row or with a row switched off.
 */
export function resolveStoreMethods<R extends MethodRowLike>(rows: R[], tenantId: string): StoreMethod<R>[] {
  const codes: string[] = []
  for (const row of rows) {
    if ((row.tenant_id === null || row.tenant_id === tenantId) && !codes.includes(row.code)) codes.push(row.code)
  }
  if (!codes.includes(CASH_CODE)) codes.unshift(CASH_CODE)

  const methods = codes.map((code): StoreMethod<R> => {
    const own = rows.find((r) => r.code === code && r.tenant_id === tenantId) ?? null
    const template = rows.find((r) => r.code === code && r.tenant_id === null) ?? null
    const row = own ?? template
    const alwaysOn = code === CASH_CODE
    const readiness = methodReadiness(code, own?.account_details ?? null)
    return {
      code,
      name: row?.name ?? 'Tunai',
      ...readiness,
      active: alwaysOn || (readiness.ready && row?.is_active === true),
      alwaysOn,
      row,
      displayOrder: row?.display_order ?? 0,
    }
  })

  return methods.sort((a, b) => {
    if (a.alwaysOn !== b.alwaysOn) return a.alwaysOn ? -1 : 1
    return a.displayOrder - b.displayOrder
  })
}

/**
 * Why a switch change is refused, in plain Indonesian for the owner, or null when it may go through.
 */
export function switchRefusal(
  method: Pick<StoreMethod, 'code' | 'name' | 'ready' | 'missing' | 'alwaysOn'> | null,
  active: boolean,
): string | null {
  if (!method) return 'Metode pembayaran ini tidak dikenal.'
  if (method.alwaysOn) {
    return active ? null : 'Tunai selalu tersedia di kasir (juga saat offline) dan tidak bisa dimatikan.'
  }
  if (active && !method.ready) return `${method.name} belum bisa diaktifkan: ${missingText(method.missing)}`
  return null
}

/** What is missing, in Indonesian, for server errors (the UI uses the locale files). */
export function missingText(missing: MethodMissing | null): string {
  switch (missing) {
    case 'qris_image':
      return 'gambar QRIS toko belum diupload. Upload di Pengaturan → Pembayaran.'
    case 'bank_account':
      return 'nama bank, nomor rekening dan nama pemilik rekening belum lengkap. Isi di Pengaturan → Pembayaran.'
    case 'ewallet_phone':
      return 'nomor e-wallet toko belum diisi. Isi di Pengaturan → Pembayaran.'
    case 'unsupported':
      return 'metode ini belum didukung di layar kasir.'
    default:
      return 'pengaturannya belum lengkap.'
  }
}
