/**
 * Payment Method Selector
 *
 * Allows users to select payment method (Cash, QRIS, Bank Transfer, etc.)
 */

'use client'

import { type ReactNode } from 'react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { Banknote, Smartphone, Building2, Wallet, CreditCard, DollarSign, Check } from 'lucide-react'

export type PaymentMethod = 'cash' | 'qris' | 'bank_transfer' | 'ewallet' | 'debit' | 'credit'

interface PaymentMethodOption {
  id: string
  type: PaymentMethod
  name: string
  icon: ReactNode
  description?: string
  isActive: boolean
}

interface PaymentMethodSelectorProps {
  value: PaymentMethod
  onChange: (method: PaymentMethod) => void
  amount: number
  disabled?: boolean
}

export function PaymentMethodSelector({ value, onChange, amount, disabled = false }: PaymentMethodSelectorProps) {
  const { t } = useLanguage()
  const { data, isLoading } = trpc.payments.getActiveMethods.useQuery()

  function mapDatabaseCodeToType(code: string): PaymentMethod {
    // Map database payment method codes to PaymentMethod types
    const mapping: Record<string, PaymentMethod> = {
      cash: 'cash',
      qris_static: 'qris',
      bank_transfer: 'bank_transfer',
      debit_card: 'debit',
      credit_card: 'credit',
      ewallet_manual: 'ewallet',
    }
    return mapping[code] || 'cash'
  }

  function getMethodIcon(type: string): ReactNode {
    const icons: Record<string, ReactNode> = {
      cash: <Banknote className="w-6 h-6" />,
      qris: <Smartphone className="w-6 h-6" />,
      bank_transfer: <Building2 className="w-6 h-6" />,
      ewallet: <Wallet className="w-6 h-6" />,
      debit: <CreditCard className="w-6 h-6" />,
      credit: <CreditCard className="w-6 h-6" />,
    }
    return icons[type] || <DollarSign className="w-6 h-6" />
  }

  // Cash needs no setup and must always be there, first, whatever the store's list holds (an empty list, a list
  // without cash, or a cash row switched off).
  const cashOption: PaymentMethodOption = {
    id: 'cash',
    type: 'cash',
    name: t('payment.title.cash'),
    icon: getMethodIcon('cash'),
    description: t('payment.methodDesc.cash'),
    isActive: true,
  }
  // The tile says what happens at the counter, from the locale file: the stored template instructions promised
  // steps the screens do not have (a transfer proof upload) and were not translated.
  const listed: PaymentMethodOption[] = (data ?? []).map((method) => {
    const mappedType = mapDatabaseCodeToType(method.code)
    return {
      id: method.id,
      type: mappedType,
      name: method.name,
      icon: getMethodIcon(mappedType),
      description: t(`payment.methodDesc.${mappedType}`),
      isActive: method.is_active === true,
    }
  })
  const listedCash = listed.find((m) => m.type === 'cash')
  const methods: PaymentMethodOption[] = [
    listedCash ? { ...listedCash, name: t('payment.title.cash'), isActive: true } : cashOption,
    ...listed.filter((m) => m.type !== 'cash'),
  ]

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-16 animate-pulse rounded-xl bg-surface-soft" />
        ))}
      </div>
    )
  }

  const total = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(
    amount,
  )

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between gap-3 rounded-xl bg-surface-soft px-4 py-3">
        <span className="text-sm font-medium text-muted">{t('payment.cash.total')}</span>
        <span className="text-2xl font-bold tabular-nums text-fg md:text-3xl">{total}</span>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {methods.map((method) => (
          <button
            key={method.id}
            type="button"
            disabled={disabled || !method.isActive}
            onClick={() => onChange(method.type)}
            aria-pressed={value === method.type}
            className={`relative min-h-16 rounded-xl border p-3 text-left transition-colors md:p-4 ${
              value === method.type
                ? 'border-primary bg-primary-soft ring-1 ring-primary'
                : 'border-border bg-white hover:border-border-strong hover:bg-surface-soft'
            } ${disabled || !method.isActive ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
          >
            <span className="flex items-center gap-3">
              <span className={value === method.type ? 'text-primary' : 'text-muted'}>{method.icon}</span>
              <span className="min-w-0">
                <span className="block text-base font-semibold text-fg">{method.name}</span>
                {method.description && (
                  <span className="line-clamp-2 block text-xs text-muted">{method.description}</span>
                )}
              </span>
            </span>
            {value === method.type && (
              <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-primary">
                <Check className="h-3 w-3 text-white" />
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}
