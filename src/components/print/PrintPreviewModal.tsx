'use client'

import { useRef, useEffect, useState } from 'react'
import { MessageCircle, Printer, X } from 'lucide-react'
import { PrintReceipt, ReceiptData } from './PrintReceipt'
import { Button } from '@/components/ui/Button'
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

  useEffect(() => {
    // Handle ESC key to close modal
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sending) onClose()
    }
    if (isOpen) {
      window.addEventListener('keydown', handleEsc)
    }
    return () => window.removeEventListener('keydown', handleEsc)
  }, [isOpen, onClose, sending])

  const handlePrint = async () => {
    if (!componentRef.current) return

    const didPrint = await printHtmlDocument({
      title: 'Struk Pembayaran',
      bodyHtml: componentRef.current.outerHTML,
    })

    if (!didPrint) {
      alert('Gagal menyiapkan print. Coba ulangi beberapa saat lagi.')
    }
  }

  if (!isOpen) return null

  // Tailwind rather than styled-jsx: the styled-jsx scoping was never applied, so
  // the preview used to render inline in the page instead of as a dialog.
  return (
    <div
      className="fixed inset-0 z-[99999] flex items-center justify-center bg-black/60 p-5 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="print-preview-title"
        className="flex max-h-[90vh] w-full max-w-[500px] flex-col rounded-xl border-[3px] border-gray-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b-2 border-gray-200 px-6 pb-4 pt-6">
          <h2 id="print-preview-title" className="m-0 text-2xl font-bold text-gray-900">Preview Struk</h2>
          <button
            onClick={onClose}
            aria-label="Tutup"
            className="flex h-10 w-10 items-center justify-center rounded-xl border-2 border-gray-300 bg-gray-100 text-2xl text-gray-500 transition hover:bg-gray-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          <div className="receipt-preview-wrapper rounded-2xl border-2 border-gray-200 bg-gray-50 p-5 shadow-inner">
            <PrintReceipt ref={componentRef} data={receiptData} />
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-3 border-t-2 border-gray-200 px-6 pb-6 pt-4">
          <Button variant="secondary" onClick={onClose}>
            Batal
          </Button>
          {saleId !== undefined && (
            <Button variant="secondary" className="gap-2" data-testid="receipt-send-wa" disabled={!saleId}
              title={saleId ? undefined : t('print.sendWaLater')} onClick={() => setSending(true)}>
              <MessageCircle className="w-4 h-4" /> {t('print.sendWa')}
            </Button>
          )}
          <Button variant="primary" onClick={handlePrint} className="gap-2">
            <Printer className="w-4 h-4" /> Print Struk
          </Button>
          {saleId === null && <p className="w-full text-right text-xs text-gray-600">{t('print.sendWaLater')}</p>}
        </div>
      </div>
      {sending && saleId && (
        // Clicks inside stay inside: the backdrop behind closes the receipt.
        <div onClick={(e) => e.stopPropagation()}>
          <SendReceiptModal transactionId={saleId} onClose={() => setSending(false)} onSent={() => setSending(false)} />
        </div>
      )}
    </div>
  )
}
