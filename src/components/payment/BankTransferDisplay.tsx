/**
 * Bank Transfer Display Component
 *
 * Shows bank account details for manual transfer
 */

'use client'

import { useState, useEffect } from 'react'
import { AlertTriangle, Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'

/** Marker for a checkout past its expiry (shown translated). */
const EXPIRED = 'expired'

interface BankTransferDisplayProps {
  bankAccount?: Record<string, unknown> | null
  amount: number
  transactionId: string
  expiresAt?: Date
  onCancel?: () => void
  onConfirm?: () => void
}

export function BankTransferDisplay({
  bankAccount,
  amount,
  transactionId,
  expiresAt,
  onCancel,
  onConfirm,
}: BankTransferDisplayProps) {
  const { t } = useLanguage()
  const [copied, setCopied] = useState<string | null>(null)
  const [timeRemaining, setTimeRemaining] = useState<string>('')

  useEffect(() => {
    if (!expiresAt) return

    const interval = setInterval(() => {
      const now = new Date()
      const remaining = expiresAt.getTime() - now.getTime()

      if (remaining <= 0) {
        setTimeRemaining(EXPIRED)
        clearInterval(interval)
      } else {
        const hours = Math.floor(remaining / (1000 * 60 * 60))
        const minutes = Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60))
        setTimeRemaining(
          t('payment.transfer.timeLeft').replace('{hours}', String(hours)).replace('{minutes}', String(minutes)),
        )
      }
    }, 1000)

    return () => clearInterval(interval)
  }, [expiresAt, t])

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text)
    setCopied(field)
    setTimeout(() => setCopied(null), 2000)
  }

  if (!bankAccount) {
    return (
      <div className="text-center py-4 md:py-8">
        <p className="text-danger">{t('payment.transfer.noAccount')}</p>
      </div>
    )
  }

  const bankName = String(bankAccount.bankName || '-')
  const accountNumber = String(bankAccount.accountNumber || '-')
  const accountHolder = String(bankAccount.accountHolder || '-')

  return (
    <div className="space-y-4">
      {/* Bank Account Info */}
      <div className="rounded-xl bg-primary p-4 text-white md:p-5">
        <div className="space-y-4">
          {/* Bank Name */}
          <div>
            <p className="mb-1 text-sm text-white/85">{t('payment.transfer.bankName')}</p>
            <p className="text-base md:text-2xl font-bold">{bankName}</p>
          </div>

          {/* Account Number */}
          <div>
            <p className="mb-1 text-sm text-white/85">{t('payment.transfer.accountNumber')}</p>
            <div className="flex items-center justify-between bg-white/10 rounded-lg p-3">
              <p className="text-sm md:text-xl font-mono font-bold tracking-wider">{accountNumber}</p>
              <button
                onClick={() => copyToClipboard(accountNumber, 'account')}
                className="inline-flex items-center gap-1.5 min-h-10 rounded-full bg-white/20 px-3 transition-colors hover:bg-white/30"
              >
                {copied === 'account' ? (
                  <>
                    <Check className="w-4 h-4" /> {t('payment.copied')}
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" /> {t('payment.copy')}
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Account Holder */}
          <div>
            <p className="mb-1 text-sm text-white/85">{t('payment.transfer.accountHolder')}</p>
            <p className="text-xs md:text-lg font-semibold">{accountHolder}</p>
          </div>
        </div>
      </div>

      {/* Payment Amount */}
      <div className="rounded-xl border border-border bg-surface-soft p-4">
        <p className="text-sm font-medium text-muted mb-2">{t('payment.transfer.amount')}</p>
        <div className="flex items-center justify-between">
          <p className="text-2xl font-bold tabular-nums text-fg md:text-3xl">{formatCurrency(amount)}</p>
          <button
            onClick={() => copyToClipboard(amount.toString(), 'amount')}
            className="inline-flex items-center gap-1.5 min-h-10 rounded-full border border-border bg-white px-4 font-medium text-fg transition-colors hover:bg-surface-muted"
          >
            {copied === 'amount' ? (
              <>
                <Check className="w-4 h-4" /> {t('payment.copied')}
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" /> {t('payment.copy')}
              </>
            )}
          </button>
        </div>
        <p className="text-xs text-muted mt-2">{t('payment.transfer.exact')}</p>
      </div>

      {/* Transaction Info */}
      <div className="space-y-2 rounded-xl bg-surface-soft p-4">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-muted">{t('payment.transfer.saleNumber')}</span>
          <span className="text-sm font-mono text-fg">{transactionId}</span>
        </div>

        {expiresAt && (
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-muted">{t('payment.transfer.validFor')}</span>
            <span className={`text-sm font-semibold ${timeRemaining === EXPIRED ? 'text-danger' : 'text-success'}`}>
              {timeRemaining === EXPIRED ? t('payment.transfer.expired') : timeRemaining || '…'}
            </span>
          </div>
        )}
      </div>

      {/* What the customer does; the cashier then checks the money arrived (no proof is uploaded here). */}
      <details className="rounded-xl border border-border p-4">
        <summary className="cursor-pointer font-semibold text-fg">{t('payment.transfer.howTitle')}</summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted">
          <li>{t('payment.transfer.step1')}</li>
          <li>
            {t('payment.transfer.step2')} <strong>{accountNumber}</strong> ({accountHolder})
          </li>
          <li>
            {t('payment.transfer.step3')} <strong>{formatCurrency(amount)}</strong>
          </li>
          <li>
            {t('payment.transfer.step4')} <strong>{transactionId}</strong>
          </li>
          <li>{t('payment.transfer.step5')}</li>
        </ol>
      </details>

      <div className="rounded-xl border border-warning-border bg-warning-bg p-4">
        <p className="flex items-start gap-1.5 text-sm text-warning-fg">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {t('payment.transfer.checkFirst')}
        </p>
      </div>

      {/* Action Buttons */}
      <ModalFooter className="border-t border-border pt-4">
        {onCancel && (
          <Button variant="outline" size="lg" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
        {onConfirm && (
          <Button variant="primary" size="xl" onClick={onConfirm}>
            {t('payment.transfer.confirm')}
          </Button>
        )}
      </ModalFooter>
    </div>
  )
}
