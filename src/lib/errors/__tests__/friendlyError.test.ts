/** @jest-environment node */
import { friendlyError, friendlyMessage, isDeveloperMessage } from '../friendlyError'
import idText from '@/locales/id.json'

/** What a TRPCClientError looks like to the screens: an Error with data.code. */
function trpcError(code: string, message: string) {
  return Object.assign(new Error(message), { data: { code } })
}

describe('friendlyError', () => {
  it('replaces the English admin-only message with plain Indonesian', () => {
    const err = trpcError('FORBIDDEN', 'You do not have permission to access this resource. Admin role required.')
    expect(friendlyError(err, 'Gagal menghapus produk.', 'id')).toBe(idText['errors.noPermission'])
  })

  it('keeps a message the server already wrote for the user', () => {
    const err = trpcError('FORBIDDEN', 'Akun bisnis Anda telah dinonaktifkan. Hubungi pemilik.')
    expect(friendlyError(err, undefined, 'id')).toBe('Akun bisnis Anda telah dinonaktifkan. Hubungi pemilik.')
  })

  it('explains an expired session and a lost connection', () => {
    expect(
      friendlyError(trpcError('UNAUTHORIZED', 'You must be logged in to access this resource'), undefined, 'id'),
    ).toBe(idText['errors.sessionExpired'])
    expect(friendlyError(new TypeError('Failed to fetch'), 'Gagal menyimpan.', 'id')).toBe(idText['errors.offline'])
  })

  it('translates specific server messages', () => {
    expect(friendlyError(trpcError('BAD_REQUEST', 'Shift is not open'), undefined, 'id')).toBe(
      'Shift kasir sudah tidak aktif. Buka shift baru lalu ulangi.',
    )
  })

  it('turns validation issues into one sentence', () => {
    const zod = trpcError('BAD_REQUEST', '[{"code":"too_small","path":["name"],"message":"Too small"}]')
    expect(friendlyError(zod, undefined, 'id')).toBe(idText['errors.invalidInput'])
  })

  it('uses the screen fallback for an unexplained server failure', () => {
    const err = trpcError('INTERNAL_SERVER_ERROR', 'duplicate key value violates unique constraint "products_sku_key"')
    expect(friendlyError(err, 'Gagal menyimpan produk. Periksa data dan coba lagi.', 'id')).toBe(
      'Gagal menyimpan produk. Periksa data dan coba lagi.',
    )
    expect(friendlyError(err, undefined, 'id')).toBe(idText['errors.generic'])
  })

  it('leaves English messages readable for English users', () => {
    expect(friendlyError(trpcError('CONFLICT', 'Outlet is already a member of this group'), undefined, 'en')).toBe(
      'Outlet is already a member of this group',
    )
  })
})

describe('friendlyMessage (toast safety net)', () => {
  it('rewrites raw English permission text and keeps Indonesian text', () => {
    expect(friendlyMessage('Permission denied: pos.refund.approve', 'id')).toBe(idText['errors.noPermission'])
    expect(friendlyMessage('Produk dihapus', 'id')).toBe('Produk dihapus')
  })

  it('treats machine codes as developer text', () => {
    expect(isDeveloperMessage('PLAN_LIMIT_REACHED')).toBe(true)
    expect(isDeveloperMessage('Gagal menyimpan stok')).toBe(false)
  })
})

describe('friendlyError: insufficient stock', () => {
  it('says which product is short, in Indonesian', () => {
    const err = Object.assign(new Error('Insufficient stock for "Oli MPX2": 1 available, 3 requested'), {
      data: { code: 'BAD_REQUEST' },
    })
    expect(friendlyError(err, undefined, 'id')).toBe('Stok "Oli MPX2" tidak cukup: sisa 1, diminta 3.')
  })
})

describe('friendlyError: void and refund codes', () => {
  const asError = (message: string) => Object.assign(new Error(message), { data: { code: 'BAD_REQUEST' } })
  it('explains the void window and refund limits in Indonesian', () => {
    expect(friendlyError(asError('VOID_WINDOW_CLOSED'), undefined, 'id')).toMatch(/^Void hanya bisa di hari yang sama/)
    expect(friendlyError(asError('REFUND_TOO_LARGE:50000.00'), undefined, 'id')).toBe(
      'Refund melebihi sisa transaksi. Yang masih bisa direfund Rp 50.000.',
    )
    expect(friendlyError(asError('REFUND_ITEM_TOO_MANY:Busi NGK:1'), undefined, 'id')).toBe(
      '"Busi NGK" yang masih bisa direfund tinggal 1.',
    )
  })
})

describe('friendlyMessage: a refused offline sale', () => {
  it('says the product is gone instead of asking to reload', () => {
    expect(friendlyMessage('Product not found: 00000000-0000-4000-8000-000000000000', 'id')).toMatch(
      /^Ada barang di penjualan ini yang sudah tidak ada di katalog/,
    )
  })
})

describe('friendlyError: server faults and business rules found in the checkout load test', () => {
  const asError = (code: string, message: string) => Object.assign(new Error(message), { data: { code } })

  it('shows the screen text with the log reference for a server fault, never its own text', () => {
    expect(
      friendlyError(asError('INTERNAL_SERVER_ERROR', 'INTERNAL_ERROR:K3F9Q2'), 'Gagal mencatat penjualan', 'id'),
    ).toBe('Gagal mencatat penjualan Kode laporan: K3F9Q2')
    expect(friendlyMessage('INTERNAL_ERROR:K3F9Q2', 'id')).toBe(`${idText['errors.generic']} Kode laporan: K3F9Q2`)
  })

  it('explains short cash, promo rules and stock forms in plain Indonesian', () => {
    expect(friendlyError(asError('BAD_REQUEST', 'Insufficient payment amount'), undefined, 'id')).toBe(
      idText['errors.paymentShort'],
    )
    expect(friendlyError(asError('BAD_REQUEST', 'Invalid promotion code'), undefined, 'id')).toBe(
      idText['errors.promoInvalid'],
    )
    expect(friendlyError(asError('BAD_REQUEST', 'Minimum purchase of 30000 required'), undefined, 'id')).toBe(
      'Promo ini berlaku untuk belanja minimal Rp 30.000.',
    )
    expect(friendlyError(asError('BAD_REQUEST', 'Enter how many units come in or go out'), undefined, 'id')).toBe(
      idText['errors.stockMoveEmpty'],
    )
    expect(
      friendlyError(
        asError('INTERNAL_SERVER_ERROR', 'Payment method template not found: bank_transfer'),
        undefined,
        'id',
      ),
    ).toBe(idText['errors.paymentMethodMissing'])
  })

  it('explains the refund shift rule and the QRIS confirmation and cancellation codes', () => {
    expect(friendlyError(asError('BAD_REQUEST', 'REFUND_NEEDS_OPEN_SHIFT'), undefined, 'id')).toBe(
      idText['errors.refundNeedsOpenShift'],
    )
    expect(idText['errors.refundNeedsOpenShift']).toMatch(/^Buka shift dulu/)
    expect(friendlyError(asError('CONFLICT', 'QRIS_ALREADY_CONFIRMED:REF123'), undefined, 'id')).toBe(
      'Pembayaran QRIS ini sudah dikonfirmasi dengan kode referensi REF123.',
    )
    expect(friendlyError(asError('BAD_REQUEST', 'PAYMENT_CANCELLED'), undefined, 'en')).toBe(
      'This payment was cancelled before it was paid. Start a new payment.',
    )
    expect(friendlyMessage('PAYMENT_CANCELLED', 'id')).toBe(idText['errors.paymentCancelled'])
  })
})
