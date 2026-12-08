'use client'

import { CloudOff } from 'lucide-react'
import { CashPaymentDisplay } from '@/components/payment/CashPaymentDisplay'
import { Modal } from '@/components/ui/Modal'
import { Banner } from '@/components/ui/Banner'
import { useLanguage } from '@/lib/i18n/LanguageContext'

interface Props {
  amount: number
  onConfirm: (cashGiven: number) => void
  onClose: () => void
}

/** Cash payment while the server cannot be reached: recorded on the station, sent later. */
export function OfflineCashModal({ amount, onConfirm, onClose }: Props) {
  const { t } = useLanguage()
  return (
    <Modal isOpen onClose={onClose} title={t('workshop.offline.payTitle')} size="xl">
      <Banner tone="warning" className="mb-4">
        <span className="inline-flex items-center gap-2">
          <CloudOff className="h-4 w-4 shrink-0" aria-hidden /> {t('workshop.offline.payNotice')}
        </span>
      </Banner>
      <CashPaymentDisplay amount={amount} onConfirm={onConfirm} onCancel={onClose} />
    </Modal>
  )
}
