'use client'

import { useState, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/Button'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { useLanguage } from '@/lib/i18n/LanguageContext'

interface CashPaymentDisplayProps {
  amount: number
  onConfirm: (cashGiven: number) => void
  onCancel?: () => void
  loading?: boolean
}

const QUICK_AMOUNTS = [20000, 50000, 100000, 200000]

function formatRupiah(n: number) {
  return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(n)
}

export function CashPaymentDisplay({ amount, onConfirm, onCancel, loading }: CashPaymentDisplayProps) {
  const { t } = useLanguage()
  const [cashGiven, setCashGiven] = useState(0)
  const [inputValue, setInputValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const change = cashGiven - amount
  // Cash is whole rupiah: the exact amount is the total rounded up (the server refuses fractions of a rupiah).
  const exact = Math.ceil(amount)
  const isEnough = cashGiven >= amount

  // Smart quick amounts: show denominations >= amount, plus extras
  const smartQuickAmounts = QUICK_AMOUNTS.filter((d) => d >= amount)
  // Also add the exact amount if not already in the list
  const displayAmounts =
    smartQuickAmounts.length > 0
      ? smartQuickAmounts
      : QUICK_AMOUNTS.filter((_, i) => i >= QUICK_AMOUNTS.findIndex((d) => d >= amount / 2))

  function selectQuick(val: number) {
    setCashGiven(val)
    setInputValue(val.toLocaleString('id-ID'))
    inputRef.current?.blur()
  }

  function handleInput(raw: string) {
    const numeric = raw.replace(/\D/g, '')
    setInputValue(numeric ? Number(numeric).toLocaleString('id-ID') : '')
    setCashGiven(numeric ? Number(numeric) : 0)
  }

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const tile = (on: boolean) =>
    `min-h-12 rounded-full border text-base font-semibold transition-colors disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-soft disabled:text-muted-soft ${
      on
        ? 'border-primary bg-primary text-white'
        : 'border-border bg-white text-fg hover:border-primary/50 hover:bg-primary-soft'
    }`

  return (
    <div className="space-y-4">
      {/* Total */}
      <div className="flex items-baseline justify-between gap-3 rounded-xl bg-surface-soft px-4 py-3">
        <p className="text-sm font-medium text-muted">{t('payment.cash.total')}</p>
        <p className="text-2xl font-bold tabular-nums text-fg md:text-3xl">{formatRupiah(amount)}</p>
      </div>

      {/* Quick denominations (Shopify's suggested amounts) */}
      <div>
        <p className="mb-2 text-sm font-medium text-muted">{t('payment.cash.received')}</p>
        <div className="grid grid-cols-3 gap-2 md:grid-cols-5">
          <button
            type="button"
            onClick={() => selectQuick(exact)}
            disabled={amount <= 0}
            className={tile(cashGiven === exact)}
          >
            Uang Pas
          </button>
          {QUICK_AMOUNTS.map((val) => (
            <button
              type="button"
              key={val}
              onClick={() => selectQuick(val)}
              disabled={val < amount}
              className={tile(cashGiven === val)}
            >
              {val >= 1000 ? `${val / 1000}rb` : val}
            </button>
          ))}
        </div>
      </div>

      {/* Manual input */}
      <div className="relative">
        <span className="absolute left-5 top-1/2 -translate-y-1/2 font-medium text-muted">Rp</span>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          value={inputValue}
          onChange={(e) => handleInput(e.target.value)}
          placeholder="0"
          aria-label={t('payment.cash.other')}
          className="h-14 w-full border border-border-strong pl-14 pr-5 text-right text-2xl font-bold tabular-nums text-fg focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/40"
        />
      </div>

      {/* Change, once an amount is in */}
      {cashGiven > 0 && (
        <div
          aria-live="polite"
          className={`flex items-center justify-between rounded-xl border px-4 py-3 ${isEnough ? 'border-success-border bg-success-bg' : 'border-danger-border bg-danger-bg'}`}
        >
          <p className={`text-sm font-semibold ${isEnough ? 'text-success-fg' : 'text-danger-fg'}`}>
            {isEnough ? t('payment.cash.change') : t('payment.cash.short')}
          </p>
          <p className={`text-2xl font-bold tabular-nums ${isEnough ? 'text-success-fg' : 'text-danger-fg'}`}>
            {formatRupiah(Math.abs(change))}
          </p>
        </div>
      )}

      {/* Actions */}
      <ModalFooter className="border-t border-border pt-4">
        {onCancel && (
          <Button variant="outline" size="lg" onClick={onCancel} disabled={loading}>
            {t('common.cancel')}
          </Button>
        )}
        <Button variant="primary" size="xl" onClick={() => onConfirm(cashGiven)} disabled={!isEnough || loading}>
          {loading
            ? t('payment.processing')
            : `Konfirmasi · ${t('payment.cash.change')} ${isEnough ? formatRupiah(change) : '—'}`}
        </Button>
      </ModalFooter>
    </div>
  )
}
