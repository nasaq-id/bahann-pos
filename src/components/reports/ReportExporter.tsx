'use client'

import { useState } from 'react'
import { FileSpreadsheet, FileText } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'
import { trpc } from '@/lib/trpc/client'
import { periodInput, type ReportPeriod } from '@/lib/business/reportPeriod'

interface ReportExporterProps {
  outletId?: string
  /** Display name of the chosen outlet; absent for all outlets. */
  outletName?: string
  period: ReportPeriod
}

/**
 * Excel and PDF buttons for the sales report, at the top of the page like every export. The report is
 * read when a button is pressed, for the outlet and period chosen at that moment.
 */
export default function ReportExporter({ outletId, outletName, period }: ReportExporterProps) {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null)
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    setExporting(format)
    try {
      const data = await utils.dashboard.exportReport.fetch({ outletId: outletId || undefined, ...periodInput(period) })
      const exporter = await import('@/lib/exporters/report-exporter')
      const header = {
        title: t('reports.export.title'),
        store: branding?.storeName || undefined,
        logoUrl: branding?.logoUrl,
        lines: [
          exporter.periodLine(period, t),
          `${t('transactions.export.filter.outlet')}: ${outletName ?? t('transactions.export.allOutlets')}`,
        ],
      }
      if (format === 'xlsx') await exporter.exportReportXlsx(data, header, t)
      else await exporter.exportReportPdf(data, header, t)
      showToast(t('reports.export.done'), 'success')
    } catch (err) {
      showToast(friendlyError(err, t('transactions.export.failed')), 'error')
    } finally {
      setExporting(null)
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2" title={t('reports.export.contents')}>
      <Button
        variant="outline"
        size="sm"
        onClick={() => handleExport('xlsx')}
        disabled={exporting !== null}
        loading={exporting === 'xlsx'}
        iconLeft={<FileSpreadsheet className="h-4 w-4" aria-hidden />}
      >
        {exporting === 'xlsx' ? t('transactions.export.exporting') : t('transactions.export.xlsx')}
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => handleExport('pdf')}
        disabled={exporting !== null}
        loading={exporting === 'pdf'}
        iconLeft={<FileText className="h-4 w-4" aria-hidden />}
      >
        {exporting === 'pdf' ? t('transactions.export.exporting') : t('transactions.export.pdf')}
      </Button>
    </div>
  )
}
