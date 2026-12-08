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

interface PrintPreviewModalProps {
  isOpen: boolean
  onClose: () => void
  receiptData: ReceiptData
  /**
   * The paid sale on the server, to send its receipt by WhatsApp right here, while the customer is still at the
   * counter. Undefined hides the button (a reprint); null shows it disabled (a sale taken offline, not synced yet).
   */
  saleId?: string | null
}

export function PrintPreviewModal({ isOpen, onClose, receiptData, saleId }: PrintPreviewModalProps) {
  const { t } = useLanguage()
  const componentRef = useRef<HTMLDivElement>(null)
  const [sending, setSending] = useState(false)
  const [printError, setPrintError] = useState('')

  const handlePrint = async () => {
    if (!componentRef.current) return
    setPrintError('')
    const didPrint = await printHtmlDocument({
      title: 'Struk Pembayaran',
      bodyHtml: componentRef.current.outerHTML,
    })
    if (!didPrint) setPrintError(t('print.failed'))
  }

  // After payment the receipt is the last step (Square, Lightspeed): print and send are its actions, Batal closes it
  // and the cashier is back to an empty cart.
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Preview Struk"
      size="md"
      footer={
        <ModalFooter>
          <Button variant="outline" onClick={onClose}>
            Batal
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
            Print Struk
          </Button>
        </ModalFooter>
      }
    >
      {printError && (
        <Banner tone="danger" className="mb-3">
          {printError}
        </Banner>
      )}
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
