'use client'

import { BellRing, IdCard } from 'lucide-react'
import { PageTabs } from '@/components/ui/PageTabs'
import { useLanguage } from '@/lib/i18n/LanguageContext'

/** Members and the service reminders sent to them, as tabs. */
export default function MembersLayout({ children }: { children: React.ReactNode }) {
  const { t } = useLanguage()
  return (
    <>
      <PageTabs
        label={t('reminders.tabsLabel')}
        tabs={[
          { href: '/members', label: t('reminders.membersTab'), icon: IdCard },
          { href: '/members/reminders', label: t('reminders.tab'), icon: BellRing },
        ]}
      />
      {children}
    </>
  )
}
