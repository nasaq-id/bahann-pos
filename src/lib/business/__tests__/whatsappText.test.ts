import {
  correctionParams,
  formatWaNumber,
  normalizeWaNumber,
  receiptItemsLine,
  receiptParams,
  receiptPlainText,
  templateParam,
  waDateTime,
  type ReceiptData,
} from '../whatsappText'

const receipt: ReceiptData = {
  store: 'Mr Bengkel',
  saleNumber: 'TRX-001',
  at: '2026-11-30T07:05:00Z',
  items: [
    { name: 'Oli', quantity: 2, lineTotal: 20000 },
    { name: 'Jasa servis', quantity: 1, lineTotal: 50000 },
  ],
  discount: 5000,
  total: 65000,
  paymentMethod: 'cash',
  amountPaid: 100000,
  change: 35000,
}

describe('whatsappText', () => {
  it('turns Indonesian numbers into 62… and refuses junk', () => {
    expect(normalizeWaNumber('0812-3456-7890')).toBe('6281234567890')
    expect(normalizeWaNumber('+62 812 3456 7890')).toBe('6281234567890')
    expect(normalizeWaNumber('81234567890')).toBe('6281234567890')
    expect(normalizeWaNumber('12345')).toBeNull()
    expect(normalizeWaNumber(null)).toBeNull()
    expect(formatWaNumber('6281234567890')).toBe('0812-3456-7890')
  })

  it('keeps template variables on one line and never empty', () => {
    expect(templateParam('a\nb\t\tc     d')).toBe('a b c d')
    expect(templateParam('')).toBe('-')
    expect(templateParam('x'.repeat(10), 5)).toBe('xxxx…')
  })

  it('writes the time in WIB', () => {
    expect(waDateTime('2026-11-30T07:05:00Z')).toBe('30 Nov 2026 14.05 WIB')
  })

  it('fills the correction template: a direct void', () => {
    expect(
      correctionParams({
        store: 'Mr Bengkel',
        action: 'void',
        saleNumber: 'TRX-9',
        amount: 150000,
        reason: 'salah\ninput',
        at: '2026-11-30T07:05:00Z',
        actor: 'Andi',
        outlet: 'Cabang 1',
        direct: true,
      }),
    ).toEqual([
      'Mr Bengkel',
      'VOID',
      'TRX-9',
      'Rp 150.000',
      'Andi (langsung, tanpa PIN)',
      'Cabang 1',
      '30 Nov 2026 14.05 WIB',
      'salah input',
    ])
  })

  it('fills the correction template: an exchange approved with a PIN', () => {
    const p = correctionParams({
      store: 'Mr Bengkel',
      action: 'exchange',
      saleNumber: 'TRX-9',
      amount: 20000,
      at: '2026-11-30T07:05:00Z',
      actor: 'Andi',
      approvedBy: 'Bu Mayang',
      returned: 50000,
      newTotal: 70000,
      newNumber: 'TRX-10',
    })
    expect(p[1]).toBe('TUKAR BARANG')
    expect(p[3]).toBe('selisih Rp 20.000 (barang kembali Rp 50.000, barang baru Rp 70.000, nota baru TRX-10)')
    expect(p[4]).toBe('Andi (disetujui Bu Mayang)')
    expect(p[7]).toBe('-')
  })

  it('fills the receipt template', () => {
    expect(receiptParams(receipt)).toEqual([
      'Mr Bengkel',
      'TRX-001',
      '30 Nov 2026 14.05 WIB',
      'Oli 2x Rp 20.000; Jasa servis 1x Rp 50.000; diskon Rp 5.000',
      'Rp 65.000',
      'tunai',
    ])
  })

  it('shortens a long item list', () => {
    const many = {
      ...receipt,
      discount: 0,
      items: Array.from({ length: 40 }, (_, i) => ({ name: `Barang nomor ${i}`, quantity: 1, lineTotal: 10000 })),
    }
    const line = receiptItemsLine(many)
    expect(line.length).toBeLessThanOrEqual(600)
    expect(line).toMatch(/; dan \d+ item lain$/)
  })

  it('writes the plain receipt with one line per item', () => {
    const text = receiptPlainText(receipt)
    expect(text).toContain('*Mr Bengkel*')
    expect(text).toContain('Oli 2x Rp 20.000\nJasa servis 1x Rp 50.000\nDiskon -Rp 5.000')
    expect(text).toContain('*Total Rp 65.000*')
    expect(text).toContain('Dibayar dengan tunai Rp 100.000\nKembali Rp 35.000')
    expect(text).toContain('LUNAS')
  })
})
