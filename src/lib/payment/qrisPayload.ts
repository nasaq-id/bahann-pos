/**
 * A store's static QRIS, as text, and the same QRIS with the amount of one sale filled in.
 *
 * A static QRIS (the printed one a bank or e-wallet gives a store) lets the customer type the amount. The same code
 * with tag 01 = "12" (dynamic) and tag 54 = the amount makes the customer's app show the amount instead, so it cannot
 * be mistyped; the money still goes to the store's own account. Format: EMVCo merchant-presented QR, tags as
 * id (2 digits) + length (2 digits) + value, ending with tag 63, a CRC16-CCITT of everything before its value.
 */

export interface QrisTag {
  id: string
  value: string
}

/** CRC16-CCITT (polynomial 0x1021, initial 0xFFFF), four upper-case hex digits. */
export function qrisCrc(data: string): string {
  let crc = 0xffff
  for (let i = 0; i < data.length; i++) {
    crc ^= data.charCodeAt(i) << 8
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

/** The top-level tags, or null when the text is not a well-formed QR payload. */
export function parseQrisTags(payload: string): QrisTag[] | null {
  const tags: QrisTag[] = []
  let i = 0
  while (i < payload.length) {
    const id = payload.slice(i, i + 2)
    const len = Number(payload.slice(i + 2, i + 4))
    if (!/^\d{2}$/.test(id) || !/^\d{2}$/.test(payload.slice(i + 2, i + 4)) || i + 4 + len > payload.length) return null
    tags.push({ id, value: payload.slice(i + 4, i + 4 + len) })
    i += 4 + len
  }
  return tags
}

const encode = (tags: QrisTag[]) =>
  tags.map((t) => `${t.id}${String(t.value.length).padStart(2, '0')}${t.value}`).join('')

/** A QRIS this app can use: Indonesian, in rupiah, with a merchant account and a correct checksum. */
export function isValidQris(payload: string): boolean {
  const text = payload.trim()
  const tags = parseQrisTags(text)
  if (!tags || tags[0]?.id !== '00' || tags[0].value !== '01') return false
  const crc = tags[tags.length - 1]
  if (crc.id !== '63' || crc.value.length !== 4) return false
  if (qrisCrc(text.slice(0, -4)).toUpperCase() !== crc.value.toUpperCase()) return false
  const get = (id: string) => tags.find((t) => t.id === id)?.value
  return get('53') === '360' && get('58') === 'ID' && tags.some((t) => Number(t.id) >= 26 && Number(t.id) <= 51)
}

/** Merchant name, city and NMID (national merchant id, tag 51 sub-tag 02) for showing back to the owner. */
export function qrisMerchant(payload: string): { name: string | null; city: string | null; nmid: string | null } {
  const tags = parseQrisTags(payload.trim()) ?? []
  const get = (id: string) => tags.find((t) => t.id === id)?.value ?? null
  const t51 = get('51')
  const nmid = t51 ? ((parseQrisTags(t51) ?? []).find((t) => t.id === '02')?.value ?? null) : null
  return { name: get('59'), city: get('60'), nmid }
}

/**
 * The store's QRIS with an amount: tag 01 becomes "12", tag 54 holds the whole rupiah amount, tip prompts (55–57)
 * are dropped, the checksum is recomputed. Tags keep the order the specification gives (by id).
 */
export function qrisWithAmount(payload: string, amount: number): string {
  if (!isValidQris(payload)) throw new Error('QRIS_INVALID')
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('QRIS_AMOUNT')
  const tags = (parseQrisTags(payload.trim()) ?? [])
    .filter((t) => !['54', '55', '56', '57', '63'].includes(t.id))
    .map((t) => (t.id === '01' ? { id: '01', value: '12' } : t))
  if (!tags.some((t) => t.id === '01')) tags.splice(1, 0, { id: '01', value: '12' })
  tags.push({ id: '54', value: String(Math.round(amount)) })
  tags.sort((a, b) => Number(a.id) - Number(b.id))
  const body = `${encode(tags)}6304`
  return body + qrisCrc(body)
}

/**
 * Rupiah to add so this sale's QRIS amount differs from every QRIS payment still waiting, so a payment notification
 * points at one sale. 0 when no waiting payment has the same amount (the usual case), else the smallest 1–999 free.
 */
export function pickUniqueCode(total: number, waitingAmounts: number[]): number {
  const taken = new Set(waitingAmounts.map((a) => Math.round(a)))
  if (!taken.has(Math.round(total))) return 0
  for (let k = 1; k <= 999; k++) if (!taken.has(Math.round(total) + k)) return k
  return 0
}

/** A reference typed from a payment notification: letters and digits only, upper case. */
export function normalizeReference(raw: string | null | undefined): string {
  return (raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}
