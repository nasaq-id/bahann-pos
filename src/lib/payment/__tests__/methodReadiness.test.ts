import { methodReadiness, resolveStoreMethods, switchRefusal, type MethodRowLike } from '../methodReadiness'

const STORE = 'store-1'
const OTHER = 'store-2'

const template = (code: string, name: string, order: number, isActive = true): MethodRowLike => ({
  code,
  name,
  is_active: isActive,
  tenant_id: null,
  account_details: null,
  display_order: order,
})
const own = (code: string, details: unknown, isActive = true, tenant = STORE): MethodRowLike => ({
  code,
  name: `${code} (own)`,
  is_active: isActive,
  tenant_id: tenant,
  account_details: details,
  display_order: 50,
})

const templates = [
  template('cash', 'Cash', 1),
  template('qris_static', 'QRIS', 2),
  template('bank_transfer', 'Transfer Bank', 3),
  template('ewallet_manual', 'E-Wallet', 4),
  template('debit_card', 'Kartu Debit', 5),
  template('credit_card', 'Kartu Kredit', 6),
]

describe('methodReadiness', () => {
  it('needs no setup for cash, debit and credit', () => {
    for (const code of ['cash', 'debit_card', 'credit_card']) {
      expect(methodReadiness(code, null)).toEqual({ ready: true, missing: null, warning: null })
    }
  })

  it('needs the QRIS image; a missing QRIS text is only a warning', () => {
    expect(methodReadiness('qris_static', null)).toMatchObject({ ready: false, missing: 'qris_image' })
    expect(methodReadiness('qris_static', { imageBase64: '  ' })).toMatchObject({ ready: false })
    expect(methodReadiness('qris_static', { imageBase64: 'data:image/png;base64,AAA' })).toEqual({
      ready: true,
      missing: null,
      warning: 'qris_no_payload',
    })
    expect(methodReadiness('qris_static', { imageBase64: 'data:x', qrisPayload: '000201...' })).toEqual({
      ready: true,
      missing: null,
      warning: null,
    })
  })

  it('needs bank name, account number and holder for a transfer', () => {
    expect(methodReadiness('bank_transfer', { bankName: 'BCA', accountNumber: '123' })).toMatchObject({
      ready: false,
      missing: 'bank_account',
    })
    expect(
      methodReadiness('bank_transfer', { bankName: 'BCA', accountNumber: '123', accountHolder: 'Toko' }).ready,
    ).toBe(true)
  })

  it('needs the e-wallet number', () => {
    expect(methodReadiness('ewallet_manual', {})).toMatchObject({ ready: false, missing: 'ewallet_phone' })
    expect(methodReadiness('ewallet_manual', { phone: '0812' }).ready).toBe(true)
  })

  it('treats an unknown code as not ready', () => {
    expect(methodReadiness('crypto_usdt', { anything: 'x' })).toMatchObject({ ready: false, missing: 'unsupported' })
  })

  it('ignores details that are not an object', () => {
    expect(methodReadiness('ewallet_manual', ['0812']).ready).toBe(false)
    expect(methodReadiness('ewallet_manual', 'phone').ready).toBe(false)
  })
})

describe('resolveStoreMethods', () => {
  it('offers only cash and the card methods to a store that set nothing up', () => {
    const methods = resolveStoreMethods(templates, STORE)
    expect(methods.map((m) => m.code)).toEqual([
      'cash',
      'qris_static',
      'bank_transfer',
      'ewallet_manual',
      'debit_card',
      'credit_card',
    ])
    expect(methods.filter((m) => m.active).map((m) => m.code)).toEqual(['cash', 'debit_card', 'credit_card'])
    expect(methods.find((m) => m.code === 'qris_static')).toMatchObject({ ready: false, missing: 'qris_image' })
  })

  it('never takes account details from a template or another store', () => {
    const rows = [
      ...templates,
      own('bank_transfer', { bankName: 'BCA', accountNumber: '1', accountHolder: 'X' }, true, OTHER),
    ]
    const bank = resolveStoreMethods(rows, STORE).find((m) => m.code === 'bank_transfer')!
    expect(bank).toMatchObject({ ready: false, active: false })
    expect(bank.row?.tenant_id).toBeNull()
  })

  it("uses the store's own row over the template and follows its switch", () => {
    const rows = [
      ...templates,
      own('qris_static', { imageBase64: 'data:x', qrisPayload: 'p' }),
      own('debit_card', null, false),
      own('ewallet_manual', { phone: '0812' }, false),
    ]
    const methods = resolveStoreMethods(rows, STORE)
    expect(methods.find((m) => m.code === 'qris_static')).toMatchObject({ ready: true, active: true })
    expect(methods.find((m) => m.code === 'debit_card')).toMatchObject({ ready: true, active: false })
    expect(methods.find((m) => m.code === 'ewallet_manual')).toMatchObject({ ready: true, active: false })
  })

  it('keeps a method that is not ready off even when its row says active', () => {
    const rows = [...templates, own('bank_transfer', { bankName: 'BCA' }, true)]
    expect(resolveStoreMethods(rows, STORE).find((m) => m.code === 'bank_transfer')).toMatchObject({
      ready: false,
      active: false,
    })
  })

  it('keeps cash on and first, with no row or a row switched off', () => {
    const noCash = resolveStoreMethods(templates.slice(1), STORE)
    expect(noCash[0]).toMatchObject({ code: 'cash', active: true, alwaysOn: true, row: null })

    const cashOff = resolveStoreMethods([...templates, own('cash', null, false)], STORE)
    expect(cashOff[0]).toMatchObject({ code: 'cash', active: true, alwaysOn: true })
  })

  it('shows an unknown template code as not ready and off', () => {
    const rows = [...templates, template('crypto_usdt', 'USDT', 9)]
    expect(resolveStoreMethods(rows, STORE).find((m) => m.code === 'crypto_usdt')).toMatchObject({
      ready: false,
      missing: 'unsupported',
      active: false,
    })
  })
})

describe('switchRefusal', () => {
  const [cash, qris, , , debit] = resolveStoreMethods(templates, STORE)

  it('refuses cash off and allows cash on', () => {
    expect(switchRefusal(cash, false)).toMatch(/Tunai/)
    expect(switchRefusal(cash, true)).toBeNull()
  })

  it('refuses turning on a method that is not ready, but allows turning it off', () => {
    expect(switchRefusal(qris, true)).toMatch(/belum bisa diaktifkan/)
    expect(switchRefusal(qris, false)).toBeNull()
  })

  it('allows a ready method either way', () => {
    expect(switchRefusal(debit, false)).toBeNull()
    expect(switchRefusal(debit, true)).toBeNull()
  })

  it('refuses an unknown method', () => {
    expect(switchRefusal(null, true)).toMatch(/tidak dikenal/)
  })
})
