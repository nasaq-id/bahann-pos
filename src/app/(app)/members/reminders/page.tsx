'use client'

import Link from 'next/link'
import { BellOff, BellRing, Clock, MessageCircle, SkipForward, Wrench } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'

const longDate = (day: string) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/**
 * Service reminders, sent by hand: each motor due for its next service with its customer, last visit and the message
 * written. "Kirim WA" opens the cashier's own WhatsApp with that message and marks it sent (no WhatsApp API cost);
 * a reminder can also be put off a week, skipped for this service, or turned off for the customer. Migration 080.
 */
export default function ServiceRemindersPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const { data: due, isLoading } = trpc.workshop.reminders.list.useQuery(undefined, { staleTime: 60_000 })
  const refresh = () => Promise.all([utils.workshop.reminders.list.invalidate(), utils.workshop.reminders.count.invalidate()])
  const mark = trpc.workshop.reminders.mark.useMutation({ onSuccess: refresh })
  const optOut = trpc.workshop.reminders.setOptOut.useMutation({ onSuccess: refresh })

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn()
      showToast(done, 'success')
    } catch (err) {
      showToast(friendlyError(err, t('reminders.failed')), 'error')
    }
  }

  const list = due ?? []
  const withPhone = list.filter((r) => r.phone).length
  const dueLabel = (n: number) => n > 0 ? t('reminders.dueIn').replace('{n}', String(n)) : n === 0 ? t('reminders.dueToday') : t('reminders.late').replace('{n}', String(-n))

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('reminders.title')} subtitle={t('reminders.subtitle')} />

      {list.length > 0 && (
        <div className="flex flex-wrap gap-2 text-sm font-semibold">
          <span className="rounded-full bg-[#0F5F56]/10 px-3 py-1 text-[#0b4e48]">{t('reminders.toSend').replace('{n}', String(withPhone))}</span>
          {list.length > withPhone && (
            <span className="rounded-full bg-amber-100 px-3 py-1 text-amber-800">{t('reminders.noPhone').replace('{n}', String(list.length - withPhone))}</span>
          )}
        </div>
      )}

      {!isLoading && list.length === 0 ? (
        <EmptyState icon={<BellRing />} title={t('reminders.empty')} description={t('reminders.emptyHint')} />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2" data-testid="reminder-list">
          {list.map((r) => (
            <article key={r.visitId} data-testid="reminder" className="flex flex-col gap-3 rounded-2xl border border-[#E4E6E7] bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-base font-bold text-gray-900 dark:text-white">{r.customerName}</p>
                  <p className="text-sm text-gray-700 dark:text-gray-300">
                    <span className="font-mono font-semibold">{r.plate}</span>{r.motor && <> · {r.motor}</>}
                  </p>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${r.daysLeft < 0 ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-800'}`}>
                  {dueLabel(r.daysLeft)}
                </span>
              </div>

              <div className="space-y-1 text-sm text-gray-700 dark:text-gray-300">
                <p className="flex items-center gap-1.5"><Clock className="h-4 w-4 shrink-0" />{t('reminders.last').replace('{date}', longDate(r.lastDay))}</p>
                {r.lastWork.length > 0 && <p className="flex items-start gap-1.5"><Wrench className="mt-0.5 h-4 w-4 shrink-0" />{r.lastWork.join(', ')}</p>}
                <p className="text-xs text-gray-600 dark:text-gray-400">{t(`reminders.basis.${r.basis}`).replace('{d}', String(r.intervalDays))}</p>
              </div>

              <div className="mt-auto flex flex-wrap gap-2">
                {r.phone ? (
                  <a href={`https://wa.me/${r.phone}?text=${encodeURIComponent(r.message)}`} target="_blank" rel="noopener noreferrer"
                    onClick={() => act(() => mark.mutateAsync({ vehicleId: r.vehicleId, visitId: r.visitId, action: 'sent' }), t('reminders.sent'))}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-[#0F5F56] px-4 text-sm font-semibold text-white hover:bg-[#0b4e48]">
                    <MessageCircle className="h-4 w-4" />{t('reminders.send')}
                  </a>
                ) : (
                  <Link href={`/members/${r.customerId}`}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-4 text-sm font-semibold text-amber-800 hover:bg-amber-100">
                    {t('reminders.fillPhone')}
                  </Link>
                )}
                <Button variant="secondary" size="sm" disabled={mark.isPending}
                  onClick={() => act(() => mark.mutateAsync({ vehicleId: r.vehicleId, visitId: r.visitId, action: 'snoozed', snoozeDays: 7 }), t('reminders.snoozed'))}>
                  <Clock className="mr-1 h-4 w-4" />{t('reminders.snooze')}
                </Button>
                <Button variant="outline" size="sm" disabled={mark.isPending}
                  onClick={() => act(() => mark.mutateAsync({ vehicleId: r.vehicleId, visitId: r.visitId, action: 'skipped' }), t('reminders.skipped'))}>
                  <SkipForward className="mr-1 h-4 w-4" />{t('reminders.skip')}
                </Button>
                <Button variant="outline" size="sm" disabled={optOut.isPending}
                  onClick={() => act(() => optOut.mutateAsync({ customerId: r.customerId, off: true }), t('reminders.optedOut').replace('{name}', r.customerName))}>
                  <BellOff className="mr-1 h-4 w-4" />{t('reminders.optOut')}
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
