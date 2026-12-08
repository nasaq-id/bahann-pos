/**
 * Transactions export (loaded only when someone exports): Excel with one sheet of sales and one of their item lines,
 * or a PDF of the sales. Built on the shared writer in ./sheet.
 */

import { formatCurrency } from '@/lib/utils'
import { businessDate } from '@/lib/business/timezone'
import {
  downloadPdf,
  downloadXlsx,
  type ExportColumn,
  type ExportHeader,
  type ExportSheet,
  type ExportWords,
} from './sheet'

export interface ExportTransaction {
  transactionId: string
  createdAt: string | Date
  status: string
  paymentMethod: string
  subtotal: number
  discountAmount: number
  taxAmount: number
  totalAmount: number
  /** Refunded so far (one or more refunds). */
  refundAmount?: number | null
  outlet?: { name: string }
  cashier?: { name: string }
  items: { productName: string; productSku?: string; quantity: number; unitPrice?: number; lineTotal?: number }[]
}

type Translate = (key: string) => string

/** What a sale brought in: its total less refunds; nothing for a voided or unpaid one. */
export function netAmount(tx: Pick<ExportTransaction, 'status' | 'totalAmount' | 'refundAmount'>): number {
  return tx.status === 'completed' || tx.status === 'refunded' ? tx.totalAmount - (tx.refundAmount ?? 0) : 0
}

function label(t: Translate, key: string, fallback: string): string {
  const text = t(key)
  return text === key ? fallback : text
}

export function exportWords(t: Translate): ExportWords {
  return { total: t('export.total'), generatedAt: t('export.generatedAt'), page: t('export.page'), of: t('export.of') }
}

function saleColumns(t: Translate): ExportColumn<ExportTransaction>[] {
  const c = (key: string) => t(`transactions.export.col.${key}`)
  return [
    { header: c('id'), value: (tx) => tx.transactionId, pdfWidth: 30 },
    { header: c('date'), kind: 'datetime', value: (tx) => tx.createdAt },
    { header: c('outlet'), value: (tx) => tx.outlet?.name },
    { header: c('cashier'), value: (tx) => tx.cashier?.name },
    { header: c('status'), value: (tx) => label(t, `export.status.${tx.status}`, tx.status) },
    { header: c('payment'), value: (tx) => label(t, `dashboard.methods.${tx.paymentMethod}`, tx.paymentMethod) },
    { header: c('subtotal'), kind: 'money', value: (tx) => tx.subtotal, excelOnly: true },
    { header: c('discount'), kind: 'money', value: (tx) => tx.discountAmount || null },
    { header: c('tax'), kind: 'money', value: (tx) => tx.taxAmount, excelOnly: true },
    { header: c('total'), kind: 'money', value: (tx) => tx.totalAmount },
    { header: c('refund'), kind: 'money', value: (tx) => tx.refundAmount || null },
    { header: c('net'), kind: 'money', value: netAmount, total: true },
    {
      header: c('items'),
      value: (tx) => tx.items.map((i) => `${i.productName} x${i.quantity}`).join(', '),
      pdfWidth: 62,
    },
  ]
}

interface ItemRow {
  tx: ExportTransaction
  item: ExportTransaction['items'][number]
}

function itemColumns(t: Translate): ExportColumn<ItemRow>[] {
  const c = (key: string) => t(`transactions.export.col.${key}`)
  return [
    { header: c('id'), value: (r) => r.tx.transactionId },
    { header: c('date'), kind: 'datetime', value: (r) => r.tx.createdAt },
    { header: c('status'), value: (r) => label(t, `export.status.${r.tx.status}`, r.tx.status) },
    { header: c('sku'), value: (r) => r.item.productSku },
    { header: c('product'), value: (r) => r.item.productName },
    { header: c('qty'), kind: 'number', value: (r) => r.item.quantity },
    { header: c('price'), kind: 'money', value: (r) => r.item.unitPrice },
    {
      header: c('lineTotal'),
      kind: 'money',
      value: (r) => r.item.lineTotal ?? (r.item.unitPrice ?? 0) * r.item.quantity,
    },
  ]
}

const fileName = (ext: string) => `transaksi-${businessDate()}.${ext}`

export async function exportTransactionsXlsx(transactions: ExportTransaction[], header: ExportHeader, t: Translate) {
  const sales: ExportSheet<ExportTransaction> = {
    name: t('transactions.export.sheet.sales'),
    columns: saleColumns(t),
    rows: transactions,
  }
  const items: ExportSheet<ItemRow> = {
    name: t('transactions.export.sheet.items'),
    columns: itemColumns(t),
    rows: transactions.flatMap((tx) => tx.items.map((item) => ({ tx, item }))),
  }
  await downloadXlsx(fileName('xlsx'), header, [sales, items], exportWords(t))
}

export async function exportTransactionsPDF(transactions: ExportTransaction[], header: ExportHeader, t: Translate) {
  const counted = transactions.filter((tx) => tx.status === 'completed' || tx.status === 'refunded')
  const refunds = transactions.reduce((sum, tx) => sum + (tx.refundAmount ?? 0), 0)
  await downloadPdf(
    fileName('pdf'),
    header,
    [{ name: '', columns: saleColumns(t), rows: transactions }],
    exportWords(t),
    {
      summary: [
        [t('transactions.export.count'), transactions.length.toLocaleString('id-ID')],
        [t('transactions.export.paidCount'), counted.length.toLocaleString('id-ID')],
        [t('transactions.export.refunds'), formatCurrency(refunds)],
        [t('transactions.export.totalRevenue'), formatCurrency(counted.reduce((sum, tx) => sum + netAmount(tx), 0))],
      ],
    },
  )
}
