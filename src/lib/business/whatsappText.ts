/**
 * The words of the store's WhatsApp messages (migration 073, docs/WHATSAPP.md).
 *
 * Messages go out as WhatsApp templates approved by Meta: the fixed text lives at Meta, and these functions fill in
 * its variables ({{1}}, {{2}}, …) in order. The same receipt also exists as plain text, for sending from the
 * cashier's own WhatsApp when the store has no WhatsApp Business number yet.
 *
 * The messages are in Indonesian, like the stores and their customers.
 */

import { BUSINESS_TIMEZONE } from './timezone'

/** 08…, +62 8…, 62…, 8… with spaces or dashes → 62…; anything else → null. Same as wa_normalize_number in SQL. */
export function normalizeWaNumber(raw: string | null | undefined): string | null {
  const d = (raw ?? '').replace(/\D/g, '')
  if (/^62\d{8,13}$/.test(d)) return d
  if (/^0\d{8,13}$/.test(d)) return `62${d.slice(1)}`
  if (/^8\d{7,12}$/.test(d)) return `62${d}`
  return null
}

/** 6281234567890 → 0812-3456-7890, for showing a number back to a person. */
export function formatWaNumber(number: string): string {
  const local = number.startsWith('62') ? `0${number.slice(2)}` : number
  return local.replace(/^(\d{4})(\d{4})(\d+)$/, '$1-$2-$3')
}

/** Meta refuses variables with new lines, tabs or more than four spaces in a row, and empty ones. */
export function templateParam(value: string | null | undefined, max = 300): string {
  const text = (value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!text) return '-'
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function rupiah(value: number): string {
  return `Rp ${Math.round(value).toLocaleString('id-ID')}`
}

export function waDateTime(at: string | Date): string {
  const parts = new Intl.DateTimeFormat('id-ID', {
    timeZone: BUSINESS_TIMEZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(at))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('day')} ${get('month')} ${get('year')} ${get('hour')}.${get('minute')} WIB`
}

const ACTION_LABEL: Record<string, string> = { void: 'VOID', refund: 'REFUND', exchange: 'TUKAR BARANG' }

const METHOD_LABEL: Record<string, string> = {
  cash: 'tunai',
  qris: 'QRIS',
  bank_transfer: 'transfer bank',
  transfer: 'transfer bank',
  debit: 'kartu debit',
  credit_card: 'kartu kredit',
  card: 'kartu',
  ewallet: 'e-wallet',
  e_wallet: 'e-wallet',
  split: 'beberapa cara bayar',
}

export function paymentMethodLabel(code: string | null | undefined): string {
  if (!code) return '-'
  return METHOD_LABEL[code.toLowerCase()] ?? code
}

/** What the outbox trigger stores for a void, refund or exchange (migration 073). */
export interface CorrectionPayload {
  store: string
  action: 'void' | 'refund' | 'exchange'
  saleNumber: string
  amount: number
  reason?: string | null
  at: string
  actor?: string | null
  outlet?: string | null
  direct?: boolean
  approvedBy?: string | null
  returned?: number
  newTotal?: number
  newNumber?: string | null
}

/**
 * Template lakupos_koreksi:
 * "Laporan kasir {{1}}: {{2}} pada nota {{3}} sebesar {{4}}. Dilakukan oleh {{5}} di {{6}}, {{7}}. Alasan: {{8}}.
 *  Rincian lengkap ada di menu Tembusan Kasir Laku POS."
 */
export function correctionParams(p: CorrectionPayload): string[] {
  const amount =
    p.action === 'exchange'
      ? `selisih ${rupiah(p.amount)} (barang kembali ${rupiah(p.returned ?? 0)}, barang baru ${rupiah(p.newTotal ?? 0)}${p.newNumber ? `, nota baru ${p.newNumber}` : ''})`
      : rupiah(p.amount)
  const who = `${p.actor || 'kasir'}${p.direct ? ' (langsung, tanpa PIN)' : p.approvedBy ? ` (disetujui ${p.approvedBy})` : ''}`
  return [
    templateParam(p.store, 60),
    ACTION_LABEL[p.action] ?? p.action.toUpperCase(),
    templateParam(p.saleNumber, 60),
    templateParam(amount, 200),
    templateParam(who, 120),
    templateParam(p.outlet || 'toko', 80),
    waDateTime(p.at),
    templateParam(p.reason, 200),
  ]
}

export interface ReceiptData {
  store: string
  saleNumber: string
  at: string
  items: { name: string; quantity: number; lineTotal: number }[]
  discount: number
  total: number
  paymentMethod: string | null
  amountPaid?: number | null
  change?: number | null
}

function itemLines(r: ReceiptData): string[] {
  return r.items.map((i) => `${i.name} ${i.quantity}x ${rupiah(i.lineTotal)}`)
}

/** The items in one line, shortened to fit a template variable: "Oli 2x Rp 20.000; Jasa 1x Rp 50.000; dan 3 item lain". */
export function receiptItemsLine(r: ReceiptData, max = 600): string {
  const lines = itemLines(r)
  if (r.discount > 0) lines.push(`diskon ${rupiah(r.discount)}`)
  let out = ''
  for (let i = 0; i < lines.length; i++) {
    const next = out ? `${out}; ${lines[i]}` : lines[i]
    const rest = lines.length - i - 1
    if (next.length > max - (rest > 0 ? 22 : 0)) {
      return out ? `${out}; dan ${lines.length - i} item lain` : templateParam(lines[i], max)
    }
    out = next
  }
  return out
}

/**
 * Template lakupos_nota:
 * "Terima kasih telah berbelanja di {{1}}. Nota {{2}} tanggal {{3}} sudah lunas. Rincian: {{4}}. Total {{5}},
 *  dibayar dengan {{6}}. Simpan pesan ini sebagai bukti pembayaran."
 */
export function receiptParams(r: ReceiptData): string[] {
  return [
    templateParam(r.store, 60),
    templateParam(r.saleNumber, 60),
    waDateTime(r.at),
    templateParam(receiptItemsLine(r), 620),
    rupiah(r.total),
    paymentMethodLabel(r.paymentMethod),
  ]
}

/** The same receipt as a message typed into WhatsApp, with one line per item. */
export function receiptPlainText(r: ReceiptData): string {
  const lines = [
    `*${r.store}*`,
    `Nota ${r.saleNumber}`,
    waDateTime(r.at),
    '',
    ...itemLines(r),
    ...(r.discount > 0 ? [`Diskon -${rupiah(r.discount)}`] : []),
    '',
    `*Total ${rupiah(r.total)}*`,
    `Dibayar dengan ${paymentMethodLabel(r.paymentMethod)}${r.amountPaid ? ` ${rupiah(r.amountPaid)}` : ''}`,
    ...(r.change && r.change > 0 ? [`Kembali ${rupiah(r.change)}`] : []),
    '',
    'LUNAS. Terima kasih!',
  ]
  return lines.join('\n')
}

export function waMeLink(number: string, text: string): string {
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`
}
