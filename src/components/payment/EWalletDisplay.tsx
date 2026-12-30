'use client'

import { useState, useEffect } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'

/** Marker for a checkout past its expiry (shown translated). */
const EXPIRED = 'expired'

interface EWalletDisplayProps {
  /** The store's e-wallet number from the checkout's answer (`displayDetails.phone`), there as soon as it opens. */
  phone?: string | null
  amount: number
  transactionId: string
  expiresAt?: Date
  onCancel?: () => void
  onConfirm?: () => void
}

const WALLETS = [
  { name: 'GoPay', dot: 'bg-green-500', color: 'from-green-500 to-green-600' },
  { name: 'DANA', dot: 'bg-blue-500', color: 'from-blue-500 to-blue-600' },
]

export function EWalletDisplay({ phone, amount, transactionId, expiresAt, onCancel, onConfirm }: EWalletDisplayProps) {
  const { t } = useLanguage()
  const { data: settings } = trpc.payments.getSettings.useQuery()
  // Only the store's own number: never another number while the settings load or when they fail (the customer would
  // send the money there).
  const ewalletPhone = phone?.trim() || settings?.ewallet.phone?.trim() || ''

  const [copied, setCopied] = useState<string | null>(null)
  const [timeRemaining, setTimeRemaining] = useState<string>('')
  const [selectedWallet, setSelectedWallet] = useState<string>('GoPay')

  useEffect(() => {
    if (!expiresAt) return
    const interval = setInterval(() => {
      const remaining = expiresAt.getTime() - Date.now()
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

  const wallet = WALLETS.find((w) => w.name === selectedWallet)!

  return (
    <div className="space-y-4">
      {/* Wallet Selector */}
      <div className="flex gap-3">
        {WALLETS.map((w) => (
          <button
            key={w.name}
            onClick={() => setSelectedWallet(w.name)}
            className={`flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full border font-semibold text-sm transition-all ${
              selectedWallet === w.name
                ? 'border-primary bg-primary-soft text-primary'
                : 'border-border bg-white text-muted hover:border-border-strong'
            }`}
          >
            <span className={`h-2.5 w-2.5 rounded-full ${w.dot}`} /> {w.name}
          </button>
        ))}
      </div>

      {/* Phone Number Card */}
      <div className="rounded-xl bg-primary p-4 text-white md:p-5">
        <div className="space-y-4">
          <div>
            <p className="mb-1 text-sm text-white/85">
              {t('payment.ewallet.sendTo').replace('{wallet}', selectedWallet)}
            </p>
            {!ewalletPhone ? (
              <p className="rounded-lg bg-white/10 p-3 text-sm font-semibold" role="alert">
                {t('payment.ewallet.noPhone')}
              </p>
            ) : (
              <div className="flex items-center justify-between bg-white/10 rounded-lg p-3">
                <p className="text-base md:text-2xl font-mono font-bold tracking-wider">{ewalletPhone}</p>
                <button
                  onClick={() => copyToClipboard(ewalletPhone, 'phone')}
                  className="inline-flex items-center gap-1.5 min-h-10 rounded-full bg-white/20 px-3 transition-colors hover:bg-white/30 text-sm"
                >
                  {copied === 'phone' ? (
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
            )}
          </div>
        </div>
      </div>

      {/* Amount */}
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

      {/* What the customer does; the cashier then checks the money arrived. */}
      <details className="rounded-xl border border-border p-4">
        <summary className="cursor-pointer font-semibold text-fg">
          {t('payment.transfer.howTitle')} ({selectedWallet})
        </summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted">
          <li>{t('payment.ewallet.step1').replace('{wallet}', selectedWallet)}</li>
          <li>
            {t('payment.ewallet.step2')} <strong>{ewalletPhone}</strong>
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

      {/* Action Buttons */}
      <ModalFooter className="border-t border-border pt-4">
        {onCancel && (
          <Button variant="outline" size="lg" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
        {onConfirm && (
          <Button variant="primary" size="xl" onClick={onConfirm} disabled={!ewalletPhone}>
            {t('payment.transfer.confirm')}
          </Button>
        )}
      </ModalFooter>
    </div>
  )
}
