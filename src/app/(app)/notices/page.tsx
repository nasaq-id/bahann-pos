'use client'

import { useEffect, useState } from 'react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { Button } from '@/components/ui/Button'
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
  const { data, isLoading, error } = trpc.notices.list.useQuery({ limit: 50 }, { retry: false })
  const more = trpc.notices.list.useQuery({ limit: 50, before }, { enabled: !!before, retry: false })
  const markSeen = trpc.notices.markSeen.useMutation({ onSuccess: () => utils.notices.unread.invalidate() })
  const loaded = !!data

  useEffect(() => {
    if (loaded) markSeen.mutate()
    // Once per visit, after the list (with its unread marks) has loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  useEffect(() => {
    if (more.data) setOlder((list) => [...list, ...more.data.notices.filter((n) => !list.some((o) => o.at === n.at && o.transactionId === n.transactionId && o.kind === n.kind))])
  }, [more.data])

  const notices = [...(data?.notices ?? []), ...older]
  const last = notices[notices.length - 1]
  const lastPage = more.data ?? data
  return (
    <div className="space-y-4 pt-2 md:pt-0">
      <PageHeader title={t('notices.title')} subtitle={t('notices.subtitle')} />
      <SectionCard>
        {isLoading ? (
          <p className="text-sm text-gray-600">{t('common.loading')}</p>
        ) : error ? (
          <p className="text-sm text-gray-700">{t('notices.forbidden')}</p>
        ) : notices.length === 0 ? (
          <p className="text-sm text-gray-700">{t('notices.empty')}</p>
        ) : (
          <>
            <NoticeList notices={notices} />
            {lastPage && lastPage.notices.length === 50 && last && (
              <div className="mt-4 flex justify-center">
                <Button variant="outline" size="sm" disabled={more.isFetching} onClick={() => setBefore(last.at)}>{t('notices.more')}</Button>
              </div>
            )}
          </>
        )}
      </SectionCard>
    </div>
  )
}
