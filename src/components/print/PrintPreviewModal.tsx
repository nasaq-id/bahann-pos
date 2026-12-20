'use client'

import { useRef, useState } from 'react'
import { MessageCircle, Printer } from 'lucide-react'
import { PrintReceipt, ReceiptData } from './PrintReceipt'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { printHtmlDocument } from '@/lib/print/printHtmlDocument'
import { SendReceiptModal } from '@/components/transactions/SendReceiptModal'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'

interface PrintPreviewModalProps {
  isOpen: boolean
  onClose: () => void
  receiptData: ReceiptData
  /**
   * The paid sale on the server, to send its receipt by WhatsApp right here, while the customer is still at the
   * counter. Undefined hides the button (a reprint); null shows it disabled (a sale taken offline, not synced yet).
   */
  saleId?: string | null
  /** Paid offline and still in the device's queue: said above the receipt until it is synced. */
  notSent?: boolean
}

export function PrintPreviewModal({ isOpen, onClose, receiptData, saleId, notSent }: PrintPreviewModalProps) {
  const { t } = useLanguage()
  const componentRef = useRef<HTMLDivElement>(null)
  const [sending, setSending] = useState(false)
  const [printError, setPrintError] = useState('')

  const handlePrint = async () => {
    if (!componentRef.current) return
    setPrintError('')
    const didPrint = await printHtmlDocument({
      title: t('print.receiptTitle'),
      bodyHtml: componentRef.current.outerHTML,
    })
    if (!didPrint) setPrintError(t('print.failed'))
  }

  // After payment the receipt is the last step (Square, Lightspeed): print and send are its actions, Tutup closes it
  // and the cashier is back to an empty cart (the sale stays recorded: closing is not cancelling).
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('pos.receipt.preview')}
      size="md"
      footer={
        <ModalFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
          {saleId !== undefined && (
            <Button
              variant="outline"
              data-testid="receipt-send-wa"
              disabled={!saleId}
              title={saleId ? undefined : t('print.sendWaLater')}
              onClick={() => setSending(true)}
              iconLeft={<MessageCircle className="h-4 w-4" aria-hidden />}
            >
              {t('print.sendWa')}
            </Button>
          )}
          <Button variant="primary" onClick={handlePrint} iconLeft={<Printer className="h-4 w-4" aria-hidden />}>
            {t('print.receiptButton')}
          </Button>
        </ModalFooter>
      }
    >
      {printError && (
        <Banner tone="danger" className="mb-3">
          {printError}
        </Banner>
      )}
      {notSent && (
        <Banner tone="warning" className="mb-3">
          {t('pos.offline.notSent')}
        </Banner>
      )}
      {/* The figures the cashier reads out, visible without scrolling the receipt (the printed receipt is unchanged). */}
      <dl
        className="mb-3 grid grid-cols-3 gap-2 rounded-xl border border-border bg-white p-3"
        data-testid="receipt-summary"
      >
        <div>
          <dt className="text-xs text-muted">{t('payment.cash.total')}</dt>
          <dd className="text-base font-bold tabular-nums text-fg">{formatCurrency(receiptData.total)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{t('pos.receipt.paid')}</dt>
          <dd className="text-base font-bold tabular-nums text-fg">{formatCurrency(receiptData.payment.amount)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{t('payment.cash.change')}</dt>
          <dd className="text-base font-bold tabular-nums text-success-fg">
            {formatCurrency(receiptData.payment.change)}
          </dd>
        </div>
      </dl>
      <div className="receipt-preview-wrapper rounded-xl border border-border bg-surface-soft p-4">
        <PrintReceipt ref={componentRef} data={receiptData} />
      </div>
      {saleId === null && <p className="mt-3 text-xs text-muted">{t('print.sendWaLater')}</p>}
      {sending && saleId && (
        <SendReceiptModal transactionId={saleId} onClose={() => setSending(false)} onSent={() => setSending(false)} />
      )}
    </Modal>
  )
}
