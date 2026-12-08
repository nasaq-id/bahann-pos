'use client'

import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { DataTable, type DataColumn } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { CheckCircle, RefreshCw, Check } from 'lucide-react'
import { friendlyError } from '@/lib/errors/friendlyError'
import { useLanguage } from '@/lib/i18n/LanguageContext'

/** Alert types from migration 010, as badge colours; each has its label under alerts.type.* */
const TYPE_STATUS: Record<string, 'rejected' | 'pending' | 'neutral'> = {
  out_of_stock: 'rejected',
  low_stock: 'pending',
  reorder_suggested: 'neutral',
}

export default function AlertsPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const { data: alerts, isLoading, error, refetch } = trpc.stockAlerts.getActive.useQuery({})
  const { data: summary } = trpc.stockAlerts.getSummary.useQuery({})
  const acknowledgeMutation = trpc.stockAlerts.acknowledge.useMutation({ onSuccess: () => refetch() })
  const generateMutation = trpc.stockAlerts.generate.useMutation({ onSuccess: () => refetch() })

  const handleAcknowledge = async (alertId: string) => {
    try {
      await acknowledgeMutation.mutateAsync({ alertId })
    } catch (err) {
      showToast(friendlyError(err, t('alerts.acknowledgeFailed')), 'error')
    }
  }

  const handleGenerate = async () => {
    try {
      const result = await generateMutation.mutateAsync()
      showToast(t('alerts.generated').replace('{n}', String(result.alertsGenerated)), 'success')
    } catch (err) {
      showToast(friendlyError(err, t('alerts.generateFailed')), 'error')
    }
  }

  const list = alerts ?? []
  type Alert = (typeof list)[number]
  const typeBadge = (a: Alert) => (
    <StatusBadge
      status={TYPE_STATUS[a.alert_type] ?? 'neutral'}
      label={a.alert_type in TYPE_STATUS ? t(`alerts.type.${a.alert_type}`) : a.alert_type}
    />
  )
  const acknowledge = (a: Alert) => (
    <Button
      size="sm"
      variant="outline"
      onClick={() => handleAcknowledge(a.id)}
      disabled={acknowledgeMutation.isPending}
      iconLeft={<Check className="h-4 w-4" aria-hidden />}
    >
      {t('alerts.acknowledge')}
    </Button>
  )

  const columns: DataColumn<Alert>[] = [
    {
      key: 'product',
      header: t('alerts.col.product'),
      cell: (a) => <span className="font-semibold text-fg">{a.product?.name ?? '-'}</span>,
    },
    { key: 'outlet', header: t('alerts.col.outlet'), cell: (a) => a.outlet?.name ?? '-', className: 'text-muted' },
    {
      key: 'stock',
      header: t('alerts.col.stock'),
      align: 'right',
      cell: (a) => a.current_stock,
      className: 'font-bold text-fg',
    },
    {
      key: 'reorder',
      header: t('alerts.col.reorder'),
      align: 'right',
      cell: (a) => a.reorder_point,
      className: 'text-muted',
    },
    { key: 'type', header: t('alerts.col.type'), cell: typeBadge },
    { key: 'action', header: '', align: 'right', cell: acknowledge, hideOnMobile: true },
  ]

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('alerts.title')}
        subtitle={t('alerts.subtitle')}
        action={
          <Button
            onClick={handleGenerate}
            loading={generateMutation.isPending}
            iconLeft={<RefreshCw className="h-4 w-4" aria-hidden />}
          >
            {t('alerts.check')}
          </Button>
        }
      />

      {error ? (
        <div className="rounded-xl border border-border bg-white">
          <ErrorState onRetry={() => refetch()} />
        </div>
      ) : (
        <DataTable
          rows={list}
          columns={columns}
          rowKey={(a) => a.id}
          pageSize={25}
          loading={isLoading}
          title={
            <>
              {t('alerts.listTitle')} <span className="font-normal text-muted">({list.length})</span>
            </>
          }
          actions={
            summary && summary.total > 0 ? (
              <span className="text-xs text-muted">
                {t('alerts.summary')
                  .replace('{out}', String(summary.outOfStock))
                  .replace('{low}', String(summary.lowStock))}
              </span>
            ) : undefined
          }
          empty={
            <EmptyState icon={<CheckCircle />} title={t('alerts.emptyTitle')} description={t('alerts.emptyBody')} />
          }
          mobile={(a) => (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-fg">{a.product?.name ?? '-'}</p>
                  <p className="text-xs text-muted">{a.outlet?.name ?? '-'}</p>
                </div>
                {typeBadge(a)}
              </div>
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-muted">
                  {t('alerts.col.stock')} <strong className="text-fg">{a.current_stock}</strong> ·{' '}
                  {t('alerts.col.reorder')} {a.reorder_point}
                </p>
                {acknowledge(a)}
              </div>
            </div>
          )}
        />
      )}
    </div>
  )
}
