'use client'

import { useState } from 'react'
import { MessageCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SectionCard } from '@/components/ui/SectionCard'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'
import { formatWaNumber, normalizeWaNumber, waMeLink } from '@/lib/business/whatsappText'

/**
 * Sends a paid sale's receipt to a customer's WhatsApp as text (migration 073). With the store's WhatsApp Business
 * number connected it goes from there; without it, the cashier's own WhatsApp opens with the receipt typed in.
 */
export function SendReceiptModal({ transactionId, onClose, onSent }: {
  transactionId: string
  onClose: () => void
  onSent: () => void
}) {
  const { t } = useLanguage()
  const { data, isLoading, error: loadError } = trpc.whatsapp.receipt.useQuery({ transactionId })
  const send = trpc.whatsapp.sendReceipt.useMutation()
  const [phoneDraft, setPhoneDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  const phone = phoneDraft ?? (data?.customerPhone ? formatWaNumber(data.customerPhone) : '')
  const number = normalizeWaNumber(phone)

  const submit = async () => {
    setError('')
    if (!number) { setError(t('settings.whatsapp.badNumber')); return }
    if (!data?.configured) {
      window.open(waMeLink(number, data?.text ?? ''), '_blank', 'noopener,noreferrer')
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

  return (
    <div role="dialog" aria-modal="true" aria-label={t('transactions.sendReceipt.title')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto">
        <SectionCard
          title={t('transactions.sendReceipt.title')}
          action={<button onClick={onClose} aria-label={t('common.close')} className="text-gray-500 hover:text-gray-700"><X className="h-5 w-5" /></button>}
        >
          {isLoading ? (
            <p className="text-sm text-gray-600">{t('common.loading')}</p>
          ) : loadError || !data ? (
            <p className="text-sm text-red-700">{loadError ? friendlyError(loadError) : t('common.error')}</p>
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
              <div>
                <p className="mb-1.5 text-xs font-semibold text-gray-700 dark:text-gray-300">{t('transactions.sendReceipt.preview')}</p>
                <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl bg-[#E7F5EE] p-3 font-sans text-xs leading-relaxed text-gray-900">{data.text}</pre>
              </div>
              <p className="text-xs text-gray-600 dark:text-gray-400">
                {data.configured ? t('transactions.sendReceipt.fromStore') : t('transactions.sendReceipt.fromOwnWa')}
              </p>
              {error && <p role="alert" className="text-sm font-medium text-red-700">{error}</p>}
              <div className="flex gap-2">
                <Button variant="outline" fullWidth onClick={onClose}>{t('common.cancel')}</Button>
                <Button variant="primary" fullWidth onClick={submit} disabled={send.isPending}>
                  <MessageCircle className="mr-1.5 h-4 w-4" />
                  {data.configured ? t('transactions.sendReceipt.send') : t('transactions.sendReceipt.openWa')}
                </Button>
              </div>
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  )
}
