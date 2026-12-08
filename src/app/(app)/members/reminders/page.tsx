'use client'

import { useState } from 'react'
import Link from 'next/link'
import { BellOff, BellRing, Clock, MessageCircle, SkipForward, Wrench } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'

const longDate = (day: string) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

type Show = 'all' | 'ready' | 'noPhone'

/**
 * Service reminders, sent by hand: each motor due for its next service with its customer, last visit and the message
 * written. "Kirim WA" opens the cashier's own WhatsApp with that message and marks it sent (no WhatsApp API cost);
 * a reminder can also be put off a week, skipped for this service, or turned off for the customer. Migration 080.
 */
export default function ServiceRemindersPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const [show, setShow] = useState<Show>('all')
  const {
    data: due,
    isLoading,
    error,
    refetch,
  } = trpc.workshop.reminders.list.useQuery(undefined, { staleTime: 60_000 })
  const refresh = () =>
    Promise.all([utils.workshop.reminders.list.invalidate(), utils.workshop.reminders.count.invalidate()])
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
  const noPhone = list.length - withPhone
  // The filter only matters while some customers have no WhatsApp number yet.
  const current: Show = noPhone > 0 ? show : 'all'
  const shown =
    current === 'ready' ? list.filter((r) => r.phone) : current === 'noPhone' ? list.filter((r) => !r.phone) : list
  const dueLabel = (n: number) =>
    n > 0
      ? t('reminders.dueIn').replace('{n}', String(n))
      : n === 0
        ? t('reminders.dueToday')
        : t('reminders.late').replace('{n}', String(-n))

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={due ? `${t('reminders.title')} (${list.length})` : t('reminders.title')}
        subtitle={t('reminders.subtitle')}
      />

      {noPhone > 0 && (
        <SegmentedControl<Show>
          label={t('reminders.filter.label')}
          value={current}
          onChange={setShow}
          className="w-fit max-w-full"
          options={[
            { value: 'all', label: t('reminders.filter.all'), count: list.length },
            { value: 'ready', label: t('reminders.filter.ready'), count: withPhone },
            { value: 'noPhone', label: t('reminders.filter.noPhone'), count: noPhone },
          ]}
        />
      )}

      {error ? (
        <div className="rounded-xl border border-border bg-white">
          <ErrorState onRetry={() => refetch()} />
        </div>
      ) : isLoading ? (
        <div className="grid gap-3 lg:grid-cols-2" aria-busy="true" aria-label={t('common.loading')}>
          {[0, 1].map((i) => (
            <div key={i} className="h-48 animate-pulse rounded-xl border border-border bg-surface-soft" />
          ))}
        </div>
      ) : list.length === 0 ? (
        <div className="rounded-xl border border-border bg-white">
          <EmptyState icon={<BellRing />} title={t('reminders.empty')} description={t('reminders.emptyHint')} />
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2" data-testid="reminder-list">
          {shown.map((r) => (
            <article
              key={r.visitId}
              data-testid="reminder"
              className="flex flex-col gap-3 rounded-xl border border-border bg-white p-4 shadow-sm"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-base font-semibold text-fg">{r.customerName}</p>
                  <p className="text-sm text-muted">
                    <span className="font-mono font-semibold text-fg">{r.plate}</span>
                    {r.motor && <> · {r.motor}</>}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${r.daysLeft < 0 ? 'bg-danger-bg text-danger' : 'bg-warning-bg text-warning'}`}
                >
                  {dueLabel(r.daysLeft)}
                </span>
              </div>

              <div className="space-y-1 text-sm text-muted">
                <p className="flex items-center gap-1.5">
                  <Clock className="h-4 w-4 shrink-0" aria-hidden />
                  {t('reminders.last').replace('{date}', longDate(r.lastDay))}
                </p>
                {r.lastWork.length > 0 && (
                  <p className="flex items-start gap-1.5">
                    <Wrench className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    {r.lastWork.join(', ')}
                  </p>
                )}
                <p className="text-xs">{t(`reminders.basis.${r.basis}`).replace('{d}', String(r.intervalDays))}</p>
              </div>

              <div className="mt-auto flex flex-wrap gap-2">
                {r.phone ? (
                  <a
                    href={`https://wa.me/${r.phone}?text=${encodeURIComponent(r.message)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() =>
                      act(
                        () => mark.mutateAsync({ vehicleId: r.vehicleId, visitId: r.visitId, action: 'sent' }),
                        t('reminders.sent'),
                      )
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-primary-hover bg-primary px-4 text-sm font-medium text-white hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2"
                  >
                    <MessageCircle className="h-4 w-4" aria-hidden />
                    {t('reminders.send')}
                  </a>
                ) : (
                  <Link
                    href={`/members/${r.customerId}`}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-warning/40 bg-warning-bg px-4 text-sm font-medium text-warning hover:border-warning focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2"
                  >
                    {t('reminders.fillPhone')}
                  </Link>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={mark.isPending}
                  iconLeft={<Clock className="h-4 w-4" aria-hidden />}
                  onClick={() =>
                    act(
                      () =>
                        mark.mutateAsync({
                          vehicleId: r.vehicleId,
                          visitId: r.visitId,
                          action: 'snoozed',
                          snoozeDays: 7,
                        }),
                      t('reminders.snoozed'),
                    )
                  }
                >
                  {t('reminders.snooze')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={mark.isPending}
                  iconLeft={<SkipForward className="h-4 w-4" aria-hidden />}
                  onClick={() =>
                    act(
                      () => mark.mutateAsync({ vehicleId: r.vehicleId, visitId: r.visitId, action: 'skipped' }),
                      t('reminders.skipped'),
                    )
                  }
                >
                  {t('reminders.skip')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={optOut.isPending}
                  iconLeft={<BellOff className="h-4 w-4" aria-hidden />}
                  onClick={() =>
                    act(
                      () => optOut.mutateAsync({ customerId: r.customerId, off: true }),
                      t('reminders.optedOut').replace('{name}', r.customerName),
                    )
                  }
                >
                  {t('reminders.optOut')}
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
