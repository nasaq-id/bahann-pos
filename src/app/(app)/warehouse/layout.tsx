'use client'

import { ArrowDownUp, ClipboardCheck, ClipboardList, Package } from 'lucide-react'
import { PageTabs } from '@/components/ui/PageTabs'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { canOpenRoute } from '@/lib/rbac/routes'
import { useSavedRole } from '@/lib/rbac/useSavedRole'

/**
 * Stok: the levels, recording goods in and out, the stock opname (count), and the history of every change, as tabs (sidebar audit U3). A
 * cashier sees the levels only, so there is no tab bar for them.
 */
export default function StockLayout({ children }: { children: React.ReactNode }) {
  const { t } = useLanguage()
  const role = useSavedRole()
  const tabs = [
    { href: '/warehouse/inventory', label: t('stock.tabs.levels'), icon: ClipboardList },
    { href: '/warehouse/stock', label: t('stock.tabs.record'), icon: Package },
    { href: '/warehouse/opname', label: t('stock.tabs.opname'), icon: ClipboardCheck },
    { href: '/warehouse/movements', label: t('stock.tabs.history'), icon: ArrowDownUp },
  ].filter((tab) => role !== null && canOpenRoute(role, tab.href))
  return (
    <>
      <PageTabs label={t('stock.tabs.label')} tabs={tabs} />
      {children}
    </>
  )
}
