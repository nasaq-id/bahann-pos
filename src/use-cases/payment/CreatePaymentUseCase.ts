import type { PaymentMethodRepository } from '@/domain/repositories/PaymentMethodRepository'
import { normalizeImageUpload } from '@/lib/security/imageUpload'
import { isValidQris } from '@/lib/payment/qrisPayload'
import { AppError } from '@/shared/exceptions/AppError'

interface BankTransferInput {
  bankName: string
  accountNumber: string
  accountHolder: string
  isActive?: boolean
}

interface EWalletInput {
  phone: string
  isActive?: boolean
}

interface QRISInput {
  imageBase64: string
  /**
   * The QRIS as text, read from the image in the browser; lets checkout fill in the amount (migration 074).
   * Left out: the stored one is kept (the image did not change). null: none (a new image that could not be read).
   */
  qrisPayload?: string | null
  merchantName?: string
  isActive?: boolean
}

export class CreatePaymentUseCase {
  constructor(private readonly paymentRepo: PaymentMethodRepository) {}

  async updateBankTransfer(tenantId: string, input: BankTransferInput): Promise<{ success: boolean }> {
    const accountDetails = {
      bankName: input.bankName,
      accountNumber: input.accountNumber,
      accountHolder: input.accountHolder,
    }
    await this.paymentRepo.saveForTenant(tenantId, 'bank_transfer', accountDetails, input.isActive ?? true)
    return { success: true }
  }

  async updateEWallet(tenantId: string, input: EWalletInput): Promise<{ success: boolean }> {
    await this.paymentRepo.saveForTenant(
      tenantId,
      'ewallet_manual',
      { phone: input.phone },
      input.isActive ?? true,
    )
    return { success: true }
  }

  async updateQRIS(tenantId: string, input: QRISInput): Promise<{ success: boolean }> {
    const qrisImage = normalizeImageUpload(input.imageBase64, {
      label: 'Gambar QRIS',
      maxBytes: 2 * 1024 * 1024,
    })

    let payload = input.qrisPayload === undefined ? null : input.qrisPayload?.trim() || null
    if (input.qrisPayload === undefined) {
      const [current] = await this.paymentRepo.findForTenant(tenantId, ['qris_static'])
      const stored = (current?.accountDetails as { qrisPayload?: unknown } | null)?.qrisPayload
      payload = typeof stored === 'string' && isValidQris(stored) ? stored : null
    }
    if (payload && !isValidQris(payload)) throw new AppError('QRIS_INVALID', 400)
    const accountDetails = {
      imageBase64: qrisImage.dataUrl,
      merchantName: input.merchantName ?? 'Laku POS',
      ...(payload ? { qrisPayload: payload } : {}),
    }
    await this.paymentRepo.saveForTenant(tenantId, 'qris_static', accountDetails, input.isActive ?? true)
    return { success: true }
  }
}
