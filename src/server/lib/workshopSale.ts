// Ties workshop service notes and the stamp card to the normal checkout path
// (payments.startCheckout / confirmCheckout, which write through pos_checkout and
// pos_confirm_payment) and to voids and refunds.
//
// The note, its prices, its customer and any voucher discount are read on the
// server: a note checkout never trusts items or a discount sent by the client.
import { TRPCError } from '@trpc/server'
import { supabaseAdmin } from '@/infra/supabase/server'
import { container } from '@/infra/container'
import { DomainException, DomainErrorCode } from '@/domain/errors/DomainException'
import { voucherDiscount } from '@/domain/workshop/rules'
import type { VoucherReward } from '@/domain/entities/Workshop'
import type { DiscountJustification, ManualDiscount } from '@/domain/sales/manualDiscount'

export interface NoteCheckout {
  serviceOrderId: string
  customerId: string | null
  vehicleId: string
  items: {
    productId: string
    productName: string
    productSku: string
    quantity: number
    agreedUnitPrice: number
    agreedReason: DiscountJustification | null
  }[]
  subtotal: number
  voucher: { id: string; code: string; discount: number } | null
  /** The cashier's amount off the whole note, with its reason. */
  manualDiscount: ManualDiscount | null
}

const VOUCHER_ERRORS: Record<string, DomainErrorCode> = {
  VOUCHER_NOT_FOUND: DomainErrorCode.VOUCHER_NOT_FOUND,
  VOUCHER_OTHER_CUSTOMER: DomainErrorCode.VOUCHER_OTHER_CUSTOMER,
  VOUCHER_NOT_AVAILABLE: DomainErrorCode.VOUCHER_NOT_AVAILABLE,
  VOUCHER_EXPIRED: DomainErrorCode.VOUCHER_EXPIRED,
}

function domainError(code: DomainErrorCode): never {
  throw new TRPCError({ code: 'BAD_REQUEST', message: code })
}

/** A voucher or note error raised inside pos_checkout, as the screens expect it. */
export function workshopCheckoutError(message: string): TRPCError | null {
  if (message in VOUCHER_ERRORS) return new TRPCError({ code: 'BAD_REQUEST', message: VOUCHER_ERRORS[message] })
  if (message === 'SERVICE_ORDER_NOT_FOUND') return new TRPCError({ code: 'BAD_REQUEST', message: DomainErrorCode.SERVICE_ORDER_NOT_FOUND })
  if (message === 'SERVICE_ORDER_NOT_OPEN') return new TRPCError({ code: 'BAD_REQUEST', message: DomainErrorCode.SERVICE_ORDER_NOT_OPEN })
  return null
}

/**
 * Reads an open note into checkout items at their agreed prices and, when a voucher code is given, checks the
 * voucher and works out its discount. Nothing is written: pos_checkout claims the voucher, and cancels the note's
 * earlier unpaid checkouts, in the same database transaction as the sale.
 */
export async function readNoteCheckout(
  tenantId: string,
  outletId: string,
  serviceOrderId: string,
  voucherCode: string | undefined,
): Promise<NoteCheckout> {
  const order = await container.workshopRepo().getServiceOrder(tenantId, serviceOrderId)
  if (!order) domainError(DomainErrorCode.SERVICE_ORDER_NOT_FOUND)
  if (order.status !== 'open') domainError(DomainErrorCode.SERVICE_ORDER_NOT_OPEN)
  if (order.outletId !== outletId) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Service note belongs to another outlet' })
  }
  if (order.items.length === 0) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Service note has no items' })
  }

  const items = order.items.map((i) => ({
    productId: i.productId,
    productName: i.productName,
    productSku: i.productSku,
    quantity: i.quantity,
    agreedUnitPrice: i.unitPrice ?? i.listPrice,
    agreedReason: i.priceReason ? { reason: i.priceReason, note: i.priceNote } : null,
  }))
  const subtotal = items.reduce((s, i) => s + i.agreedUnitPrice * i.quantity, 0)

  let voucher: NoteCheckout['voucher'] = null
  if (voucherCode?.trim()) {
    if (!order.customer?.isMember) domainError(DomainErrorCode.NOT_A_MEMBER)
    const code = voucherCode.trim().toUpperCase()
    const { data: found, error } = await supabaseAdmin
      .from('member_vouchers')
      .select('id, code, customer_id, status, expires_at, reward')
      .eq('tenant_id', tenantId)
      .eq('code', code)
      .maybeSingle()
    if (error) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: error.message })
    // The same checks claim_member_voucher repeats under its lock.
    if (!found) domainError(DomainErrorCode.VOUCHER_NOT_FOUND)
    if (found.customer_id !== order.customer.id) domainError(DomainErrorCode.VOUCHER_OTHER_CUSTOMER)
    if (found.status !== 'issued') domainError(DomainErrorCode.VOUCHER_NOT_AVAILABLE)
    if (found.expires_at && new Date(found.expires_at).getTime() < Date.now()) domainError(DomainErrorCode.VOUCHER_EXPIRED)
    try {
      const lines = order.items.map((i) => ({ itemType: i.itemType, unitPrice: i.unitPrice ?? i.listPrice, quantity: i.quantity }))
      voucher = { id: found.id, code: found.code, discount: voucherDiscount(found.reward as unknown as VoucherReward, lines) }
    } catch (err) {
      if (err instanceof DomainException) domainError(err.code)
      throw err
    }
  }

  return {
    serviceOrderId, customerId: order.customer?.id ?? null, vehicleId: order.vehicle.id, items, subtotal, voucher,
    manualDiscount: order.manualDiscount,
  }
}

/**
 * After a sale is voided or refunded: takes back its stamp, voids a reward it
 * triggered if unused, and returns a voucher it used. A voided note sale also
 * closes its note as cancelled, so the motor can get a new note and the void
 * does not count as a service.
 */
export async function reverseWorkshopSale(tenantId: string, transactionId: string, kind: 'void' | 'refund') {
  const { data: tx } = await supabaseAdmin
    .from('transactions')
    .select('id, customer_id, service_order_id, voucher_id')
    .eq('id', transactionId)
    .eq('tenant_id', tenantId)
    .maybeSingle()
  if (!tx || (!tx.customer_id && !tx.service_order_id && !tx.voucher_id)) return

  const { error } = await supabaseAdmin.rpc('loyalty_reverse_sale', { p_transaction_id: tx.id })
  if (error) console.error('[workshop] loyalty reversal failed', { transactionId, error: error.message })

  if (kind === 'void' && tx.service_order_id) {
    await supabaseAdmin
      .from('service_orders')
      .update({ status: 'cancelled', cancel_reason: 'Penjualan nota di-void', closed_at: new Date().toISOString() })
      .eq('id', tx.service_order_id)
      .eq('tenant_id', tenantId)
      .eq('status', 'paid')
  }
}
