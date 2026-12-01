'use client'

import { useState } from 'react'
import { FileSpreadsheet, FileText, Lock } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { trpc } from '@/lib/trpc/client'

interface ReportExporterProps {
  outletId?: string
  /** Display name of the chosen outlet; absent for all outlets. */
  outletName?: string
  days: number
  onClose: () => void
}

export default function ReportExporter({ outletId, outletName, days, onClose }: ReportExporterProps) {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null)

  const { data, isLoading, error: fetchError } = trpc.dashboard.exportReport.useQuery(
    { outletId: outletId || undefined, days },
    { retry: false }
  )
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, { retry: false, staleTime: 5 * 60 * 1000 })

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    if (!data) return
    setExporting(format)
    try {
      const exporter = await import('@/lib/exporters/report-exporter')
      const header = {
        title: t('reports.export.title'),
        store: branding?.displayName || undefined,
        lines: [exporter.periodLine(days, t), `${t('transactions.export.filter.outlet')}: ${outletName ?? t('transactions.export.allOutlets')}`],
      }
      if (format === 'xlsx') await exporter.exportReportXlsx(data, header, t)
      else await exporter.exportReportPdf(data, header, t)
      showToast(t('reports.export.done'), 'success')
      onClose()
    } catch {
      showToast(t('transactions.export.failed'), 'error')
    } finally {
      setExporting(null)
    }
  }

  if (fetchError) {
    return (
      <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
        <p className="flex items-center gap-1.5 text-sm font-medium text-amber-800">
          <Lock className="h-4 w-4 shrink-0" /> {fetchError.message}
        </p>
        <a href="/settings/subscriptions" className="mt-1 inline-block text-sm text-amber-800 underline">
          {t('reports.export.upgrade')}
        </a>
      </div>
    )
  }

  return (
    <div className="mt-4 rounded-xl border-2 border-gray-200 bg-gray-50 p-4">
      <p className="text-sm text-gray-700">{t('reports.export.contents')}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => handleExport('xlsx')} disabled={isLoading || !data || exporting !== null}>
          <FileSpreadsheet className="mr-1.5 h-4 w-4" />
          {exporting === 'xlsx' ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
        </Button>
        <Button variant="outline" onClick={() => handleExport('pdf')} disabled={isLoading || !data || exporting !== null}>
          <FileText className="mr-1.5 h-4 w-4" />
          {exporting === 'pdf' ? t('transactions.export.exporting') : t('transactions.export.pdf')}
        </Button>
        <Button variant="secondary" onClick={onClose} disabled={exporting !== null}>
          {t('common.cancel')}
        </Button>
      </div>
      {isLoading && <p className="mt-2 text-xs text-gray-600">{t('reports.export.loading')}</p>}
    </div>
  )
}
