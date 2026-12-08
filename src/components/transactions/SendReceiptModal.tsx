'use client'

import { useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'
import { formatWaNumber, normalizeWaNumber, waMeLink } from '@/lib/business/whatsappText'

/**
 * Sends a paid sale's receipt to a customer's WhatsApp as text (migration 073). With the store's WhatsApp Business
 * number connected it goes from there; without it, the cashier's own WhatsApp opens with the receipt typed in.
 */
export function SendReceiptModal({
  transactionId,
  onClose,
  onSent,
}: {
  transactionId: string
  onClose: () => void
  onSent: () => void
}) {
  const { t } = useLanguage()
  const { data, isLoading, error: loadError } = trpc.whatsapp.receipt.useQuery({ transactionId })
  const send = trpc.whatsapp.sendReceipt.useMutation()
  const savePhone = trpc.whatsapp.saveCustomerPhone.useMutation()
  const [phoneDraft, setPhoneDraft] = useState<string | null>(null)
  // A customer on the sale without a number keeps the one typed here, for the next receipt and service reminders.
  const [keepNumber, setKeepNumber] = useState(true)
  const offerKeep = !!data?.customer && !data.customerPhone
  const [error, setError] = useState('')
  const phone = phoneDraft ?? (data?.customerPhone ? formatWaNumber(data.customerPhone) : '')
  const number = normalizeWaNumber(phone)

  const submit = async () => {
    setError('')
    if (!number) {
      setError(t('settings.whatsapp.badNumber'))
      return
    }
    // WhatsApp opens first, while the click still counts, or the browser blocks the new tab.
    if (!data?.configured) window.open(waMeLink(number, data?.text ?? ''), '_blank', 'noopener,noreferrer')
    if (offerKeep && keepNumber) await savePhone.mutateAsync({ transactionId, phone: number }).catch(() => undefined)
    if (!data?.configured) {
      onSent()
      return
    }
    try {
      const r = await send.mutateAsync({ transactionId, phone: number })
      if (r.status === 'failed') setError(t('transactions.sendReceipt.failed'))
      else onSent()
    } catch (e) {
      setError(friendlyError(e))
    }
  }

  const ready = !isLoading && !loadError && !!data
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('transactions.sendReceipt.title')}
      description={
        ready
          ? data.configured
            ? t('transactions.sendReceipt.fromStore')
            : t('transactions.sendReceipt.fromOwnWa')
          : undefined
      }
      size="md"
      footer={
        ready ? (
          <ModalFooter>
            <Button variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              onClick={submit}
              loading={send.isPending}
              iconLeft={<MessageCircle className="h-4 w-4" aria-hidden />}
            >
              {data.configured ? t('transactions.sendReceipt.send') : t('transactions.sendReceipt.openWa')}
            </Button>
          </ModalFooter>
        ) : undefined
      }
    >
      {isLoading ? (
        <p className="text-sm text-muted">{t('common.loading')}</p>
      ) : loadError || !data ? (
        <Banner tone="danger">{loadError ? friendlyError(loadError) : t('common.error')}</Banner>
      ) : (
        <div className="space-y-4">
          <Input
            label={t('transactions.sendReceipt.phone')}
            inputMode="tel"
            placeholder="0812-3456-7890"
            value={phone}
            onChange={(e) => setPhoneDraft(e.target.value)}
            fullWidth
          />
          {offerKeep && (
            <label className="flex items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={keepNumber}
                onChange={(e) => setKeepNumber(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-primary"
              />
              <span>{t('transactions.sendReceipt.keepNumber').replace('{name}', data!.customer!.name)}</span>
            </label>
          )}
          <div>
            <p className="mb-1.5 text-xs font-semibold text-muted">{t('transactions.sendReceipt.preview')}</p>
            <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl bg-primary-soft p-3 font-sans text-xs leading-relaxed text-fg">
              {data.text}
            </pre>
          </div>
          {error && <Banner tone="danger">{error}</Banner>}
        </div>
      )}
    </Modal>
  )
}
