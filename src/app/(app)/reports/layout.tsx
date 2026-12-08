'use client'

import { BarChart3, CalendarDays, ListOrdered } from 'lucide-react'
import { PageTabs } from '@/components/ui/PageTabs'
import { useLanguage } from '@/lib/i18n/LanguageContext'

/** Laporan Penjualan: the summary, the day-by-day view and every sale, as tabs (sidebar audit U2). */
export default function SalesReportsLayout({ children }: { children: React.ReactNode }) {
  const { t } = useLanguage()
  return (
    <>
      <PageTabs
        label={t('reports.tabs.label')}
        tabs={[
          { href: '/reports/sales', label: t('reports.tabs.summary'), icon: BarChart3 },
          { href: '/reports/daily', label: t('reports.tabs.daily'), icon: CalendarDays },
          { href: '/reports/history', label: t('reports.tabs.history'), icon: ListOrdered },
        ]}
      />
      {children}
    </>
  )
}
