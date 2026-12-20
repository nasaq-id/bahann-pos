'use client'

import { useState, type ReactNode } from 'react'
import { Banknote, Building2, CreditCard, DollarSign, Smartphone, Wallet } from 'lucide-react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'
import { Banner } from '@/components/ui/Banner'
import { ErrorState } from '@/components/ui/ErrorState'
import { SectionCard } from '@/components/ui/SectionCard'

interface MethodSwitch {
  code: string
  name: string
  ready: boolean
  missing: string | null
  warning: string | null
  active: boolean
  alwaysOn: boolean
}

/** The locale keys for the methods the cashier screens know (payment.title.*). */
const TITLE_KEYS: Record<string, string> = {
  cash: 'payment.title.cash',
  qris_static: 'payment.title.qris',
  bank_transfer: 'payment.title.transfer',
  ewallet_manual: 'payment.title.ewallet',
  debit_card: 'payment.title.debit',
  credit_card: 'payment.title.credit',
}

/** Where each account method is set up on Pengaturan → Pembayaran (the section ids on that page). */
const SETUP_ANCHORS: Record<string, string> = {
  qris_static: '#pay-qris',
  bank_transfer: '#pay-bank',
  ewallet_manual: '#pay-ewallet',
}

function MethodIcon({ code }: { code: string }) {
  const className = 'h-5 w-5'
  if (code === 'cash') return <Banknote className={className} aria-hidden />
  if (code === 'qris_static') return <Smartphone className={className} aria-hidden />
  if (code === 'bank_transfer') return <Building2 className={className} aria-hidden />
  if (code === 'ewallet_manual') return <Wallet className={className} aria-hidden />
  if (code === 'debit_card' || code === 'credit_card') return <CreditCard className={className} aria-hidden />
  return <DollarSign className={className} aria-hidden />
}

/**
 * Which payment methods the store's cashier screens offer: one switch per method. A method that is not ready yet
 * (no QRIS image, no bank account…) says what is missing and its switch cannot be turned on; cash is always on.
 *
 * Without tenantId it is the owner's own store (Pengaturan → Pembayaran); with tenantId (the owner's user id) it is
 * the superadmin's tenant page, helping a client.
 */
export function PaymentMethodSwitches({ tenantId }: { tenantId?: string }) {
  const { t } = useLanguage()
  const asSuperAdmin = !!tenantId
  const utils = trpc.useUtils()
  const own = trpc.payments.methodSwitches.useQuery(undefined, { enabled: !asSuperAdmin })
  const forTenant = trpc.superAdmin.paymentMethodSwitches.useQuery(
    { tenantId: tenantId ?? '' },
    { enabled: asSuperAdmin, retry: false },
  )
  const [error, setError] = useState('')
  const [pending, setPending] = useState<string | null>(null)

  const settled = {
    onError: (e: unknown) => setError(friendlyError(e)),
    onSettled: () => setPending(null),
  }
  const setOwn = trpc.payments.setMethodActive.useMutation({
    ...settled,
    onSuccess: (methods) => {
      utils.payments.methodSwitches.setData(undefined, methods)
      // The settings forms below keep each method's on/off when they save: give them the new state.
      void utils.payments.getSettings.invalidate()
      void utils.payments.getActiveMethods.invalidate()
    },
  })
  const setForTenant = trpc.superAdmin.setPaymentMethodActive.useMutation({
    ...settled,
    onSuccess: (methods) => utils.superAdmin.paymentMethodSwitches.setData({ tenantId: tenantId ?? '' }, methods),
  })

  const query = asSuperAdmin ? forTenant : own
  const methods: MethodSwitch[] = query.data ?? []

  function toggle(method: MethodSwitch) {
    setPending(method.code)
    setError('')
    if (asSuperAdmin) setForTenant.mutate({ tenantId: tenantId!, code: method.code, active: !method.active })
    else setOwn.mutate({ code: method.code, active: !method.active })
  }

  let content: ReactNode
  if (query.isLoading) {
    content = (
      <div className="space-y-2">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded-xl bg-surface-soft" />
        ))}
      </div>
    )
  } else if (query.error) {
    content = <ErrorState description={friendlyError(query.error)} onRetry={() => void query.refetch()} />
  } else {
    content = (
      <div className="space-y-3">
        {error && <Banner tone="danger">{error}</Banner>}
        <ul className="divide-y divide-border">
          {methods.map((method) => {
            const name = TITLE_KEYS[method.code] ? t(TITLE_KEYS[method.code]) : method.name
            const locked = method.alwaysOn || (!method.ready && !method.active)
            const busy = pending === method.code
            const note = method.alwaysOn
              ? t('paymentSwitches.cashNote')
              : !method.ready
                ? t(`paymentSwitches.missing.${method.missing ?? 'unsupported'}`)
                : method.code === 'debit_card' || method.code === 'credit_card'
                  ? t('paymentSwitches.edcNote')
                  : null
            const anchor = SETUP_ANCHORS[method.code]
            return (
              <li key={method.code} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <span className={`mt-0.5 ${method.active ? 'text-primary' : 'text-muted'}`}>
                  <MethodIcon code={method.code} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
                    {name}
                    {!method.ready && (
                      <span className="rounded-full bg-warning-bg px-2 py-0.5 text-xs font-semibold text-warning">
                        {t('paymentSwitches.notReady')}
                      </span>
                    )}
                  </p>
                  {note && <p className="mt-0.5 text-xs text-muted">{note}</p>}
                  {!method.ready && anchor && (
                    <p className="mt-0.5 text-xs text-muted">
                      {asSuperAdmin ? (
                        t('paymentSwitches.setupOwner')
                      ) : (
                        <a href={anchor} className="font-semibold text-primary underline-offset-2 hover:underline">
                          {t('paymentSwitches.setupHere')}
                        </a>
                      )}
                    </p>
                  )}
                  {method.ready && method.warning && (
                    <p className="mt-0.5 text-xs text-warning">{t(`paymentSwitches.warning.${method.warning}`)}</p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={`text-xs font-semibold ${method.active ? 'text-success' : 'text-muted'}`}>
                    {method.active ? t('paymentSwitches.on') : t('paymentSwitches.off')}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={method.active}
                    aria-label={name}
                    disabled={locked || busy}
                    onClick={() => toggle(method)}
                    className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      method.active ? 'bg-primary' : 'bg-border-strong'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-[left] ${
                        method.active ? 'left-[22px]' : 'left-0.5'
                      }`}
                    />
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    )
  }

  return (
    <SectionCard
      title={t('paymentSwitches.title')}
      description={asSuperAdmin ? t('paymentSwitches.bodyAdmin') : t('paymentSwitches.body')}
      testId="payment-switches"
    >
      {content}
    </SectionCard>
  )
}
