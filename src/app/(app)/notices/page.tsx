'use client'

import { useEffect, useState } from 'react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { BellRing } from 'lucide-react'
import { NoticeList, type Notice } from '@/components/notices/NoticeList'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'

/**
 * Notices for the owner and managers: every void, refund, exchange and manual discount a cashier made, newest
 * first, from the sales' history that nobody can edit. Opening the page marks them as seen.
 */
export default function NoticesPage() {
  const { t } = useLanguage()
  const utils = trpc.useUtils()
  const [before, setBefore] = useState<string | undefined>()
  const [older, setOlder] = useState<Notice[]>([])
  const { data, isLoading, error, refetch } = trpc.notices.list.useQuery({ limit: 50 }, { retry: false })
  const more = trpc.notices.list.useQuery({ limit: 50, before }, { enabled: !!before, retry: false })
  // Without `before` this query's key is the first page's ({ before: undefined } drops out of the key), so its
  // cached data is the first page: read it only once an older page was asked for, or every notice shows twice.
  const olderPage = before ? more.data : undefined
  const markSeen = trpc.notices.markSeen.useMutation({ onSuccess: () => utils.notices.unread.invalidate() })
  const loaded = !!data

  useEffect(() => {
    if (loaded) markSeen.mutate()
    // Once per visit, after the list (with its unread marks) has loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  useEffect(() => {
    if (olderPage)
      setOlder((list) => [
        ...list,
        ...olderPage.notices.filter(
          (n) => !list.some((o) => o.at === n.at && o.transactionId === n.transactionId && o.kind === n.kind),
        ),
      ])
  }, [olderPage])

  const notices = [...(data?.notices ?? []), ...older]
  const last = notices[notices.length - 1]
  const lastPage = olderPage ?? data
  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('notices.title')} subtitle={t('notices.subtitle')} />
      <SectionCard>
        {isLoading ? (
          <div className="space-y-3" aria-busy="true" aria-label={t('common.loading')}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-start gap-3">
                <div className="h-8 w-8 shrink-0 animate-pulse rounded-full bg-surface-muted" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-2/3 animate-pulse rounded bg-surface-muted" />
                  <div className="h-3 w-1/3 animate-pulse rounded bg-surface-soft" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          // Only owners and managers may read notices; anything else is a load failure worth retrying.
          error.data?.code === 'FORBIDDEN' ? (
            <ErrorState title={t('notices.forbiddenTitle')} description={t('notices.forbidden')} />
          ) : (
            <ErrorState onRetry={() => refetch()} />
          )
        ) : notices.length === 0 ? (
          <EmptyState icon={<BellRing />} title={t('notices.empty')} />
        ) : (
          <>
            <NoticeList notices={notices} />
            {lastPage && lastPage.notices.length === 50 && last && (
              <div className="mt-4 flex justify-center">
                <Button variant="outline" size="sm" disabled={more.isFetching} onClick={() => setBefore(last.at)}>
                  {t('notices.more')}
                </Button>
              </div>
            )}
          </>
        )}
      </SectionCard>
    </div>
  )
}
