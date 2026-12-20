/**
 * Debit or credit card on the store's own EDC machine: the cashier keys in the amount shown here, waits for the
 * terminal to approve the card, then records it. Nothing is written before that confirmation, so a mis-tap on the
 * method or a declined card costs nothing.
 */

'use client'

import { useState } from 'react'
import { CreditCard } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'

/** Longest approval code kept with the sale (EDC approval codes are 6 characters; some terminals print more). */
export const EDC_APPROVAL_MAX = 20

interface CardPaymentDisplayProps {
  method: 'debit' | 'credit'
  amount: number
  loading?: boolean
  onCancel: () => void
  /** The approval code printed by the EDC, empty when the cashier left it out. */
  onConfirm: (approvalCode: string) => void
}

export function CardPaymentDisplay({ method, amount, loading, onCancel, onConfirm }: CardPaymentDisplayProps) {
  const { t } = useLanguage()
  const [code, setCode] = useState('')

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (!loading) onConfirm(code.trim())
      }}
    >
      <div className="rounded-xl bg-surface-soft px-4 py-4 text-center">
        <p className="flex items-center justify-center gap-1.5 text-sm font-medium text-muted">
          <CreditCard className="h-4 w-4" aria-hidden />
          {t(method === 'debit' ? 'payment.card.chargeDebit' : 'payment.card.chargeCredit')}
        </p>
        <p className="mt-1 text-3xl font-bold tabular-nums text-fg md:text-4xl" data-testid="card-amount">
          {formatCurrency(amount)}
        </p>
      </div>

      <p className="text-sm text-muted">{t('payment.card.hint')}</p>

      <Input
        label={t('payment.card.approvalLabel')}
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/[^0-9a-zA-Z]/g, '').slice(0, EDC_APPROVAL_MAX))}
        placeholder={t('payment.card.approvalPlaceholder')}
        autoComplete="off"
        autoCapitalize="characters"
        data-testid="card-approval-code"
        fullWidth
      />

      <ModalFooter className="border-t border-border pt-4">
        <Button type="button" variant="outline" size="lg" onClick={onCancel} disabled={loading}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" size="xl" disabled={loading} data-testid="card-confirm">
          {loading ? t('payment.processing') : t('payment.card.confirm')}
        </Button>
      </ModalFooter>
    </form>
  )
}
