'use client'

import { forwardRef } from 'react'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import './receipt.css'

export interface ReceiptItem {
  name: string
  sku: string
  quantity: number
  unitPrice: number
  total: number
  /** The normal price, printed when the line was sold below it. */
  listPrice?: number
}

export interface ReceiptData {
  transactionId: string
  date: string
  time: string
  cashier: string
  /** The store printed at the top (tenant display name or name, and logo); never the cashier's own details. */
  store?: { name: string; logoUrl?: string | null }
  outlet: {
    name: string
    address: string
    /** The store's or outlet's own contact, left out when there is none. */
    phone?: string
    email?: string
  }
  items: ReceiptItem[]
  subtotal: number
  tax?: number
  discount?: number
  total: number
  payment: {
    method: string // 'cash', 'card', 'transfer', etc.
    amount: number
    change: number
  }
  notes?: string
  /** Workshop service note details, printed when the sale paid a note. */
  workshop?: ReceiptWorkshop
  /** The member of a quick-cashier sale and their stamp card (a service note carries it in `workshop`). */
  member?: ReceiptMember
}

export interface ReceiptMember {
  name: string
  code: string | null
  stamps?: { balance: number; required: number }
  newVouchers?: string[]
}

/** The receipt's name for a payment method code (the PaymentModal's and the sale's codes). */
const METHOD_KEYS: Record<string, string> = {
  cash: 'receipt.method.cash',
  qris: 'receipt.method.qris',
  bank_transfer: 'receipt.method.transfer',
  transfer: 'receipt.method.transfer',
  debit: 'receipt.method.debit',
  credit: 'receipt.method.credit',
  credit_card: 'receipt.method.credit',
  card: 'receipt.method.card',
  ewallet: 'receipt.method.ewallet',
  e_wallet: 'receipt.method.ewallet',
}

export interface ReceiptWorkshop {
  plate: string
  vehicle?: string
  mechanic?: string
  odometerKm?: number | null
  member?: { name: string; code: string | null }
  voucherUsed?: { code: string; discount: number }
  stamps?: { balance: number; required: number }
  newVouchers?: string[]
}

interface PrintReceiptProps {
  data: ReceiptData
}

export const PrintReceipt = forwardRef<HTMLDivElement, PrintReceiptProps>(({ data }, ref) => {
  const { t } = useLanguage()
  const methodKey = METHOD_KEYS[data.payment.method.toLowerCase()]
  const methodLabel = methodKey ? t(methodKey) : data.payment.method
  const storeName = data.store?.name || data.outlet.name
  // A service note's member block, else a quick-cashier member.
  const loyalty = data.workshop?.member
    ? {
        member: data.workshop.member,
        voucherUsed: data.workshop.voucherUsed,
        stamps: data.workshop.stamps,
        newVouchers: data.workshop.newVouchers,
      }
    : data.member
      ? {
          member: { name: data.member.name, code: data.member.code },
          voucherUsed: undefined,
          stamps: data.member.stamps,
          newVouchers: data.member.newVouchers,
        }
      : null
  return (
    <div ref={ref} className="receipt-container">
      <div className="receipt">
        {/* Header */}
        <div className="receipt-header">
          <div className="receipt-logo">
            {data.store?.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- printed through a plain HTML document
              <img src={data.store.logoUrl} alt="" className="receipt-logo-img" />
            )}
            <h1>{storeName}</h1>
          </div>
          <div className="receipt-outlet-info">
            {data.outlet.name && data.outlet.name !== storeName && <h2>{data.outlet.name}</h2>}
            {data.outlet.address && <p>{data.outlet.address}</p>}
            {data.outlet.phone && <p>Tel: {data.outlet.phone}</p>}
            {data.outlet.email && <p>Email: {data.outlet.email}</p>}
          </div>
        </div>

        <div className="receipt-divider"></div>

        {/* Transaction Info */}
        <div className="receipt-transaction-info">
          <div className="receipt-row">
            <span className="receipt-label">{t('receipt.label.number')}:</span>
            <span className="receipt-value">{data.transactionId}</span>
          </div>
          <div className="receipt-row">
            <span className="receipt-label">{t('receipt.label.date')}:</span>
            <span className="receipt-value">{data.date}</span>
          </div>
          <div className="receipt-row">
            <span className="receipt-label">{t('receipt.label.time')}:</span>
            <span className="receipt-value">{data.time}</span>
          </div>
          <div className="receipt-row">
            <span className="receipt-label">{t('receipt.label.cashier')}:</span>
            <span className="receipt-value">{data.cashier}</span>
          </div>
        </div>

        <div className="receipt-divider"></div>

        {data.workshop && (
          <>
            <div className="receipt-row">
              <span className="receipt-label">{t('receipt.label.plate')}:</span>
              <span className="receipt-value">
                {data.workshop.plate}
                {data.workshop.vehicle ? ` · ${data.workshop.vehicle}` : ''}
              </span>
            </div>
            {data.workshop.mechanic && (
              <div className="receipt-row">
                <span className="receipt-label">{t('receipt.label.mechanic')}:</span>
                <span className="receipt-value">{data.workshop.mechanic}</span>
              </div>
            )}
            {data.workshop.odometerKm != null && (
              <div className="receipt-row">
                <span className="receipt-label">{t('receipt.label.odometer')}:</span>
                <span className="receipt-value">{data.workshop.odometerKm.toLocaleString('id-ID')}</span>
              </div>
            )}
            <div className="receipt-divider"></div>
          </>
        )}

        {/* Items */}
        <div className="receipt-items">
          <table className="receipt-items-table">
            <thead>
              <tr>
                <th className="text-left">{t('receipt.col.item')}</th>
                <th className="text-center">{t('receipt.col.qty')}</th>
                <th className="text-right">{t('receipt.col.price')}</th>
                <th className="text-right">{t('receipt.col.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item, index) => (
                <tr key={index}>
                  <td className="receipt-item-name">
                    <div>{item.name}</div>
                    <div className="receipt-item-sku">
                      {t('receipt.sku')}: {item.sku}
                    </div>
                    {item.listPrice !== undefined && item.listPrice > item.unitPrice && (
                      <div className="receipt-item-sku">
                        {t('receipt.saved')
                          .replace('{list}', formatCurrency(item.listPrice))
                          .replace('{saved}', formatCurrency((item.listPrice - item.unitPrice) * item.quantity))}
                      </div>
                    )}
                  </td>
                  <td className="text-center">{item.quantity}</td>
                  <td className="text-right">{formatCurrency(item.unitPrice)}</td>
                  <td className="text-right receipt-item-total">{formatCurrency(item.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="receipt-divider"></div>

        {/* Totals */}
        <div className="receipt-totals">
          <div className="receipt-row">
            <span className="receipt-label">{t('receipt.label.subtotal')}:</span>
            <span className="receipt-value">{formatCurrency(data.subtotal)}</span>
          </div>

          {(data.discount ?? 0) > 0 && (
            <div className="receipt-row">
              <span className="receipt-label">{t('receipt.label.discount')}:</span>
              <span className="receipt-value receipt-discount">-{formatCurrency(data.discount ?? 0)}</span>
            </div>
          )}

          {(data.tax ?? 0) > 0 && (
            <div className="receipt-row">
              <span className="receipt-label">{t('receipt.label.tax')}:</span>
              <span className="receipt-value">{formatCurrency(data.tax ?? 0)}</span>
            </div>
          )}

          <div className="receipt-divider-bold"></div>

          <div className="receipt-row receipt-total-row">
            <span className="receipt-label">{t('receipt.label.total')}:</span>
            <span className="receipt-value">{formatCurrency(data.total)}</span>
          </div>
        </div>

        <div className="receipt-divider"></div>

        {/* Payment */}
        <div className="receipt-payment">
          <div className="receipt-row">
            <span className="receipt-label">{t('receipt.method')}:</span>
            <span className="receipt-value receipt-payment-method">{methodLabel}</span>
          </div>
          <div className="receipt-row">
            <span className="receipt-label">{t('receipt.label.paid')}:</span>
            <span className="receipt-value">{formatCurrency(data.payment.amount)}</span>
          </div>
          {data.payment.change > 0 && (
            <div className="receipt-row">
              <span className="receipt-label">{t('receipt.label.change')}:</span>
              <span className="receipt-value receipt-change">{formatCurrency(data.payment.change)}</span>
            </div>
          )}
        </div>

        {loyalty && (
          <>
            <div className="receipt-divider"></div>
            <div className="receipt-notes">
              <p>
                {t('receipt.member')} {loyalty.member.code ?? ''} · {loyalty.member.name}
              </p>
              {loyalty.voucherUsed && (
                <p>
                  {t('receipt.voucher')} {loyalty.voucherUsed.code}: -{formatCurrency(loyalty.voucherUsed.discount)}
                </p>
              )}
              {loyalty.stamps && (
                <p>
                  {t('receipt.stamps')
                    .replace('{balance}', String(loyalty.stamps.balance))
                    .replace('{required}', String(loyalty.stamps.required))}
                </p>
              )}
              {loyalty.newVouchers?.map((code) => (
                <p key={code}>
                  <strong>{t('receipt.newVoucher').replace('{code}', code)}</strong>
                </p>
              ))}
            </div>
          </>
        )}

        {/* Notes */}
        {data.notes && (
          <>
            <div className="receipt-divider"></div>
            <div className="receipt-notes">
              <p>{data.notes}</p>
            </div>
          </>
        )}

        <div className="receipt-divider"></div>

        {/* Footer */}
        <div className="receipt-footer">
          <p className="receipt-thank-you">{t('receipt.footer.thanks')}</p>
          <p className="receipt-footer-text">{t('receipt.footer.noReturns')}</p>
          <p className="receipt-footer-text">{t('receipt.footer.keep')}</p>
        </div>
      </div>
    </div>
  )
})

PrintReceipt.displayName = 'PrintReceipt'

/**
 * Format number to Indonesian currency
 */
function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
  }).format(amount)
}
