import {
  isValidQris,
  normalizeReference,
  parseQrisTags,
  pickUniqueCode,
  qrisCrc,
  qrisMerchant,
  qrisWithAmount,
} from '../qrisPayload'

// A made-up static QRIS built the way issuers build them (merchant account in tag 26, NMID in tag 51).
function staticQris(): string {
  const tlv = (id: string, v: string) => `${id}${String(v.length).padStart(2, '0')}${v}`
  const body =
    tlv('00', '01') +
    tlv('01', '11') +
    tlv(
      '26',
      tlv('00', 'ID.CO.EXAMPLE.WWW') + tlv('01', '936000000000000001') + tlv('02', '000000000001') + tlv('03', 'UMI'),
    ) +
    tlv('51', tlv('00', 'ID.CO.QRIS.WWW') + tlv('02', 'ID1020000000001') + tlv('03', 'UMI')) +
    tlv('52', '5531') +
    tlv('53', '360') +
    tlv('58', 'ID') +
    tlv('59', 'BENGKEL UJI') +
    tlv('60', 'TANGERANG') +
    tlv('61', '15111') +
    '6304'
  return body + qrisCrc(body)
}

describe('qrisPayload', () => {
  it('computes the CRC16-CCITT the QRIS spec uses', () => {
    expect(qrisCrc('123456789')).toBe('29B1')
  })

  it('accepts a well-formed static QRIS and reads the merchant', () => {
    const q = staticQris()
    expect(isValidQris(q)).toBe(true)
    expect(qrisMerchant(q)).toEqual({ name: 'BENGKEL UJI', city: 'TANGERANG', nmid: 'ID1020000000001' })
  })

  it('refuses a QRIS with a wrong checksum, a foreign currency, or plain text', () => {
    const q = staticQris()
    expect(isValidQris(q.slice(0, -1) + (q.endsWith('0') ? '1' : '0'))).toBe(false)
    expect(isValidQris(q.replace('5303360', '5303840'))).toBe(false)
    expect(isValidQris('https://example.com')).toBe(false)
  })

  it('fills in the amount: dynamic, tag 54 in order, valid checksum, merchant unchanged', () => {
    const q = qrisWithAmount(staticQris(), 65017)
    expect(isValidQris(q)).toBe(true)
    const tags = parseQrisTags(q)!
    expect(tags.find((t) => t.id === '01')!.value).toBe('12')
    expect(tags.find((t) => t.id === '54')!.value).toBe('65017')
    const ids = tags.map((t) => Number(t.id))
    expect(ids).toEqual([...ids].sort((a, b) => a - b))
    expect(qrisMerchant(q).nmid).toBe('ID1020000000001')
  })

  it('replaces an amount already there instead of adding a second one', () => {
    const q = qrisWithAmount(qrisWithAmount(staticQris(), 1000), 2500)
    expect(
      parseQrisTags(q)!
        .filter((t) => t.id === '54')
        .map((t) => t.value),
    ).toEqual(['2500'])
  })

  it('refuses an invalid QRIS or a zero amount', () => {
    expect(() => qrisWithAmount('nope', 1000)).toThrow('QRIS_INVALID')
    expect(() => qrisWithAmount(staticQris(), 0)).toThrow('QRIS_AMOUNT')
  })

  it('adds a unique code only when a waiting payment has the same amount', () => {
    expect(pickUniqueCode(65000, [])).toBe(0)
    expect(pickUniqueCode(65000, [50000, 70000])).toBe(0)
    expect(pickUniqueCode(65000, [65000])).toBe(1)
    expect(pickUniqueCode(65000, [65000, 65001, 65002])).toBe(3)
  })

  it('normalizes a typed reference', () => {
    expect(normalizeReference(' ref-12a b9 ')).toBe('REF12AB9')
    expect(normalizeReference(null)).toBe('')
  })
})
