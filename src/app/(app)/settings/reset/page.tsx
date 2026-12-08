'use client'

import { ShieldCheck } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { EmptyState } from '@/components/ui/EmptyState'
import { useLanguage } from '@/lib/i18n/LanguageContext'

// Resetting a store's data is done by the Laku POS team for trial stores only (docs/ACID_AUDIT_REPORT.md,
// decision 2). The page stays so an old bookmark explains where the feature went.
export default function ResetDataPage() {
  const { t } = useLanguage()
  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('settings.reset.title')} />
      <SectionCard>
        <EmptyState
          icon={<ShieldCheck />}
          title={t('settings.reset.movedTitle')}
          description={t('settings.reset.movedBody')}
        />
      </SectionCard>
    </div>
  )
}
