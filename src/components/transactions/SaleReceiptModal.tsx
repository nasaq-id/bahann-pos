'use client'

import type { inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from '@/server/routers/_app'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Button } from '@/components/ui/Button'
import { ErrorState } from '@/components/ui/ErrorState'
import { PrintPreviewModal } from '@/components/print/PrintPreviewModal'
import type { ReceiptData } from '@/components/print/PrintReceipt'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import { BUSINESS_TIMEZONE } from '@/lib/business/timezone'

type Sale = inferRouterOutputs<AppRouter>['transactions']['getById']

/**
 * A recorded sale's receipt, read back from the server: a reprint from the transaction list, and the receipt of the
 * new sale an exchange made. It uses the cashier screen's receipt (PrintPreviewModal) with print and WhatsApp.
 */
export function SaleReceiptModal({
  transactionId,
  onClose,
  note,
}: {
  transactionId: string
  onClose: () => void
  /** A line printed under the receipt, e.g. what an exchange took in credit. */
  note?: string
}) {
  const { t } = useLanguage()
  const sale = trpc.transactions.getById.useQuery({ id: transactionId }, { retry: 1 })
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })

  if (!sale.data) {
    return (
      <Modal
        isOpen
        onClose={onClose}
        title={t('pos.receipt.preview')}
        size="md"
        footer={
          <ModalFooter>
            <Button variant="outline" onClick={onClose}>
              {t('common.close')}
            </Button>
          </ModalFooter>
        }
      >
        {sale.isError ? (
          <ErrorState onRetry={() => sale.refetch()} />
        ) : (
          <div className="h-64 animate-pulse rounded-xl bg-surface-soft" aria-busy="true" />
        )}
      </Modal>
    )
  }

  // The store at the top as the cashier screen prints it (display name, else the registered name, and logo); the
  // outlet's own name and address only, never the cashier's phone or email.
  const storeName = branding?.storeName || sale.data.outlet?.name || ''
  const receipt = receiptOf(sale.data, {
    store: storeName ? { name: storeName, logoUrl: branding?.logoUrl ?? null } : undefined,
    notes: [
      storeName ? t('pos.receipt.thanksAt').replace('{store}', storeName) : t('pos.receipt.thanks'),
      (sale.data.exchangeCredit ?? 0) > 0
        ? t('transactions.reprint.exchangeCredit').replace('{amount}', formatCurrency(sale.data.exchangeCredit ?? 0))
        : '',
      note ?? '',
    ]
      .filter(Boolean)
      .join(' • '),
  })
  return <PrintPreviewModal isOpen onClose={onClose} receiptData={receipt} saleId={sale.data.id} />
}

function receiptOf(
  sale: Sale,
  extra: { store?: { name: string; logoUrl?: string | null }; notes: string },
): ReceiptData {
  const at = new Date(sale.createdAt)
  return {
    transactionId: sale.transactionId,
    date: at.toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      timeZone: BUSINESS_TIMEZONE,
    }),
    time: at.toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: BUSINESS_TIMEZONE,
    }),
    cashier: sale.cashier?.name ?? '-',
    store: extra.store,
    outlet: {
      name: sale.outlet?.name ?? '',
      address: sale.outlet?.address ?? '',
    },
    items: sale.items.map((i) => ({
      name: i.productName,
      sku: i.productSku,
      quantity: i.quantity,
      unitPrice: Number(i.unitPrice),
      total: Number(i.lineTotal),
      listPrice: i.listPrice == null ? undefined : Number(i.listPrice),
    })),
    subtotal: Number(sale.subtotal),
    tax: Number(sale.taxAmount ?? 0),
    discount: Number(sale.discountAmount ?? 0),
    total: Number(sale.totalAmount),
    payment: {
      method: sale.paymentMethod,
      amount: Number(sale.amountPaid ?? sale.totalAmount),
      change: Number(sale.changeAmount ?? 0),
    },
    notes: extra.notes || undefined,
    workshop: sale.workshop
      ? {
          plate: sale.workshop.plate,
          vehicle: sale.workshop.vehicle,
          mechanic: sale.workshop.mechanic,
          odometerKm: sale.workshop.odometerKm,
          member: sale.workshop.member,
        }
      : undefined,
  }
}
