'use client'

import { CashPaymentDisplay } from './CashPaymentDisplay'
import { Modal } from '@/components/ui/Modal'
import { Banner } from '@/components/ui/Banner'
import { useLanguage } from '@/lib/i18n/LanguageContext'

interface Props {
  amount: number
  onConfirm: (cashGiven: number) => void
  onClose: () => void
}

/**
 * The quick cashier's cash payment while offline: the amount received and the change, as online. Cash only (the
 * other methods need the server); the sale is queued on the device and sent when the connection is back.
 */
export function OfflineCashPaymentModal({ amount, onConfirm, onClose }: Props) {
  const { t } = useLanguage()
  return (
    <Modal isOpen onClose={onClose} title={t('pos.offline.payTitle')} size="xl">
      <Banner tone="warning" className="mb-4">
        {t('pos.offline.payNotice')}
      </Banner>
      <CashPaymentDisplay amount={amount} onConfirm={onConfirm} onCancel={onClose} />
    </Modal>
  )
}
