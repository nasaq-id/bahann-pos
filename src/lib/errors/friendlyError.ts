import idText from '@/locales/id.json'
import enText from '@/locales/en.json'
import {
  DOMAIN_ERROR_MESSAGES_EN,
  DOMAIN_ERROR_MESSAGES_ID,
  type DomainErrorCode,
} from '@/domain/errors/DomainException'

type Language = 'id' | 'en'
type ErrorKey =
  'noPermission' | 'sessionExpired' | 'offline' | 'tooManyRequests' | 'invalidInput' | 'notFound' | 'generic'

const TEXT = { id: idText, en: enText } as const

// Server errors are written in English for developers (guards, Supabase, Zod). These words mark such a message;
// the Indonesian words mark one already written for the user, which is shown as it is.
const ENGLISH =
  /\b(you|your|the|not|must|is|are|failed|invalid|error|permission|required|cannot|unable|denied|found|only|already|unexpected|violates|duplicate)\b/i
const INDONESIAN = /\b(tidak|gagal|silakan|belum|sudah|anda|kamu|dengan|untuk|yang|akun|harus|masih|coba)\b/i

// English server messages that say something specific, in plain Indonesian.
const SERVER_MESSAGES_ID: Record<string, string> = {
  'Shift is not open': 'Shift kasir sudah tidak aktif. Buka shift baru lalu ulangi.',
  'Shift is not in open status': 'Shift kasir sudah tidak aktif. Buka shift baru lalu ulangi.',
  'Shift not found': 'Shift kasir tidak ditemukan. Buka shift baru lalu ulangi.',
  'Shift does not belong to this outlet': 'Shift ini milik outlet lain. Buka shift di outlet ini.',
  'Shift does not belong to this device': 'Shift ini dibuka di perangkat lain. Buka shift di perangkat ini.',
  'This device is not registered for this outlet':
    'Perangkat kasir ini belum terdaftar untuk outlet ini. Minta pemilik toko mendaftarkannya.',
  'Shift is not pending approval': 'Shift ini tidak sedang menunggu persetujuan.',
  'Only the shift cashier can submit this shift': 'Hanya kasir pemilik shift yang bisa menutup shift ini.',
  'Only the active shift cashier can checkout this sale':
    'Hanya kasir yang membuka shift ini yang bisa menerima pembayaran.',
  'Can only request approval for completed transactions':
    'Hanya transaksi yang sudah selesai yang bisa dibatalkan atau di-refund.',
  'A pending approval request already exists for this transaction':
    'Permintaan untuk transaksi ini sudah dikirim dan masih menunggu persetujuan.',
  'Approval request is not pending': 'Permintaan ini sudah diproses sebelumnya.',
  'Refund amount must be positive and cannot exceed transaction total':
    'Jumlah refund harus lebih dari 0 dan tidak boleh melebihi total transaksi.',
  'Refund amount cannot exceed transaction total': 'Jumlah refund tidak boleh melebihi total transaksi.',
  'Payment method is not active': 'Metode pembayaran ini sedang tidak aktif. Pilih metode lain.',
  'Vouchers are redeemed on service notes': 'Voucher dipakai di Nota Servis, bukan di Kasir.',
  'Outlet is already a member of this group': 'Outlet ini sudah ada di grup tersebut.',
  'A device with this code already exists': 'Kode perangkat ini sudah dipakai. Gunakan kode lain.',
  'Business profile not found. Complete the setup first.':
    'Profil usaha belum dibuat. Selesaikan pengaturan awal dulu.',
  'A business profile already exists. Use update to change it.':
    'Profil usaha sudah ada. Ubah lewat Pengaturan → Usaha.',
  'Not available while impersonating a tenant. Exit impersonation first.':
    'Tidak bisa saat sedang masuk sebagai tenant. Keluar dari mode tenant dulu.',
  IMPERSONATION_ENDED:
    'Sesi impersonate sudah berakhir. Kamu dikembalikan ke akunmu sendiri; tidak ada yang tersimpan.',
  'Not available while impersonating: this belongs to the account holder.':
    'Tidak bisa saat impersonate: ini urusan pemilik akunnya sendiri (sandi, sesi, profil, PIN).',
  'That account is not an active owner, admin, store manager or cashier of this tenant':
    'Akun itu bukan pemilik, admin, kepala toko atau kasir aktif di toko ini.',
  'A promo discount needs its promo code': 'Diskon promo harus memakai kode promo. Terapkan ulang kodenya lalu bayar.',
  'Promotion usage limit reached': 'Kuota promo ini sudah habis. Hapus promonya lalu bayar.',
  'Payment has expired': 'Waktu pembayaran ini sudah habis. Buat pembayaran baru.',
  'Payment is not pending': 'Pembayaran ini sudah tidak menunggu konfirmasi (sudah dibatalkan atau dibayar).',
  'Can only refund completed transactions': 'Hanya transaksi yang sudah selesai yang bisa direfund.',
  'Can only void completed transactions': 'Hanya transaksi yang sudah selesai yang bisa di-void.',
}

const CODE_TO_KEY: Record<string, ErrorKey> = {
  UNAUTHORIZED: 'sessionExpired',
  FORBIDDEN: 'noPermission',
  TOO_MANY_REQUESTS: 'tooManyRequests',
  NOT_FOUND: 'notFound',
  BAD_REQUEST: 'invalidInput',
  PARSE_ERROR: 'invalidInput',
}

function currentLanguage(): Language {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('language') === 'en' ? 'en' : 'id'
  } catch {
    return 'id'
  }
}

function text(key: ErrorKey, language: Language): string {
  return TEXT[language][`errors.${key}` as keyof (typeof TEXT)[Language]] as string
}

function word(key: string, language: Language): string {
  return TEXT[language][key as keyof (typeof TEXT)[Language]] as string
}

const rupiah = (value: string) => `Rp ${Number(value).toLocaleString('id-ID')}`

/** Codes raised by the void, refund and exchange functions (064, 069), with their numbers, in the reader's language. */
function approvalCode(message: string, language: Language): string | null {
  const m = message.trim()
  if (m.startsWith('Product not found')) return word('errors.productGone', language)
  if (m === 'VOID_WINDOW_CLOSED') return word('errors.voidWindowClosed', language)
  if (m === 'VOID_AFTER_REFUND') return word('errors.voidAfterRefund', language)
  if (m === 'VOID_EXCHANGE_SALE') return word('errors.voidExchangeSale', language)
  if (m === 'EXCHANGE_NEEDS_APPROVAL' || m === 'EXCHANGE_NO_APPROVAL_NEEDED')
    return word('errors.exchangeChanged', language)
  if (m === 'EXCHANGE_SALE_NOT_COMPLETED') return word('errors.exchangeSaleNotCompleted', language)
  if (m === 'EXCHANGE_NOTHING_RETURNED') return word('errors.exchangeNothingReturned', language)
  if (m === 'EXCHANGE_NOTHING_NEW') return word('errors.exchangeNothingNew', language)
  if (m === 'EXCHANGE_PAYMENT_METHOD') return word('errors.exchangePaymentMethod', language)
  if (m === 'Insufficient payment amount') return word('errors.paymentShort', language)
  if (m === 'REFUND_NOTHING_LEFT') return word('errors.refundNothingLeft', language)
  if (m === 'REFUND_ITEM_NOT_IN_SALE') return word('errors.refundItemNotInSale', language)
  if (m === 'REFUND_NEEDS_OPEN_SHIFT') return word('errors.refundNeedsOpenShift', language)
  if (m === 'PAYMENT_CANCELLED') return word('errors.paymentCancelled', language)
  let match = /^QRIS_ALREADY_CONFIRMED:(.+)$/.exec(m)
  if (match) return word('errors.qrisAlreadyConfirmed', language).replace('{reference}', match[1])
  match = /^REFUND_TOO_LARGE:(-?[\d.]+)$/.exec(m)
  if (match) return word('errors.refundTooLarge', language).replace('{left}', rupiah(match[1]))
  match = /^REFUND_ITEM_TOO_MANY:(.+):(-?\d+)$/.exec(m)
  if (match) return word('errors.refundItemTooMany', language).replace('{name}', match[1]).replace('{left}', match[2])
  return null
}

/** Business rules the server states in English (use cases, promotions, stock), in the reader's language. */
const RULE_KEYS: Record<string, string> = {
  OPNAME_ALREADY_OPEN: 'errors.opnameAlreadyOpen',
  OPNAME_NOT_OPEN: 'errors.opnameNotOpen',
  OPNAME_EMPTY: 'errors.opnameEmpty',
  'Invalid promotion code': 'errors.promoInvalid',
  'Promotion has not started yet': 'errors.promoNotStarted',
  'Promotion has expired': 'errors.promoExpired',
  'You have reached the usage limit for this promotion': 'errors.promoCustomerLimit',
  'Enter how many units come in or go out': 'errors.stockMoveEmpty',
  'An adjustment needs a reason': 'errors.adjustmentNeedsReason',
  'Final stock does not match calculation: initial + in - out': 'errors.stockMismatch',
  'Transaction ID conflict': 'errors.saleConflict',
  'There is already an open cash session for this outlet': 'errors.cashSessionOpen',
  'Session already closed': 'errors.cashSessionClosed',
}

function businessRule(message: string, language: Language): string | null {
  const m = message.trim()
  if (RULE_KEYS[m]) return word(RULE_KEYS[m], language)
  let match = /^Minimum purchase of (\d+(?:\.\d+)?) required$/.exec(m)
  if (match) return word('errors.promoMinPurchase', language).replace('{amount}', rupiah(match[1]))
  match = /^Cannot delete "(.+)" — it has \d+ transaction record/.exec(m)
  if (match) return word('errors.productHasSales', language).replace('{name}', match[1])
  if (m.startsWith('Payment method template not found')) return word('errors.paymentMethodMissing', language)
  return null
}

/** A server fault: the server sends only INTERNAL_ERROR:<ref>; the reference matches its log line. */
function internalRef(message: string): string | null {
  return /^INTERNAL_ERROR:([A-Z0-9]{4,12})$/.exec(message.trim())?.[1] ?? null
}

/** InsufficientStockError's message, in the reader's language. */
function insufficientStock(message: string, language: Language): string | null {
  const match = /^Insufficient stock for "(.+)": (-?\d+) available, (\d+) requested$/.exec(message.trim())
  if (!match) return null
  return (TEXT[language]['errors.insufficientStock' as keyof (typeof TEXT)[Language]] as string)
    .replace('{name}', match[1])
    .replace('{available}', match[2])
    .replace('{requested}', match[3])
}

function isNetworkFailure(message: string): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed/i.test(message)
}

/** Whether a message reads as an English developer message rather than text written for the user. */
export function isDeveloperMessage(message: string): boolean {
  const trimmed = message.trim()
  if (!trimmed) return true
  // Zod issues arrive as a JSON array; machine codes like PLAN_LIMIT_REACHED are upper case.
  if (trimmed.startsWith('[') || trimmed.startsWith('{') || /^[A-Z0-9_]+$/.test(trimmed)) return true
  return ENGLISH.test(trimmed) && !INDONESIAN.test(trimmed)
}

/**
 * Text for the user from any error: tRPC errors by their code, domain error codes by the
 * domain tables, network failures, and English server messages replaced by plain Indonesian.
 * A message the server already wrote for the user (in Indonesian) is kept.
 * `fallback` is what the screen would say about the failed action ("Gagal menyimpan produk…").
 */
export function friendlyError(err: unknown, fallback?: string, language: Language = currentLanguage()): string {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  const code = (err as { data?: { code?: string } } | null)?.data?.code

  if (isNetworkFailure(message)) return text('offline', language)

  const ref = internalRef(message)
  if (ref) {
    const base = fallback && !isDeveloperMessage(fallback) ? fallback : text('generic', language)
    return `${base} ${word('errors.reference', language).replace('{ref}', ref)}`
  }

  const domainTable = language === 'en' ? DOMAIN_ERROR_MESSAGES_EN : DOMAIN_ERROR_MESSAGES_ID
  if (message in domainTable) return domainTable[message as DomainErrorCode]
  const stock =
    insufficientStock(message, language) ?? approvalCode(message, language) ?? businessRule(message, language)
  if (stock) return stock

  if (!isDeveloperMessage(message)) return message
  if (language === 'id' && SERVER_MESSAGES_ID[message.trim()]) return SERVER_MESSAGES_ID[message.trim()]

  const key = code ? CODE_TO_KEY[code] : undefined
  if (key) return text(key, language)
  // English readers get the server's own words when no code explains it better.
  if (language === 'en' && message && !/^[[{]/.test(message.trim()) && !/^[A-Z0-9_]+$/.test(message.trim()))
    return message
  return fallback && !isDeveloperMessage(fallback) ? fallback : text('generic', language)
}

/** For a toast that only has the message string: replaces English developer messages. */
export function friendlyMessage(message: string, language: Language = currentLanguage()): string {
  if (isNetworkFailure(message)) return text('offline', language)
  const ref = internalRef(message)
  if (ref) return `${text('generic', language)} ${word('errors.reference', language).replace('{ref}', ref)}`
  const known =
    insufficientStock(message, language) ?? approvalCode(message, language) ?? businessRule(message, language)
  if (known) return known
  if (language === 'en' || !isDeveloperMessage(message)) return message
  if (SERVER_MESSAGES_ID[message.trim()]) return SERVER_MESSAGES_ID[message.trim()]
  if (/permission|forbidden|admin role|not allowed|access denied/i.test(message)) return text('noPermission', language)
  if (/logged in|login required|unauthori[sz]ed|session/i.test(message)) return text('sessionExpired', language)
  if (/too many/i.test(message)) return text('tooManyRequests', language)
  if (/not found/i.test(message)) return text('notFound', language)
  if (message.trim().startsWith('[') || /invalid|required|expected/i.test(message))
    return text('invalidInput', language)
  return text('generic', language)
}
