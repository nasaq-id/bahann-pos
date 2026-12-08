'use client'

import { DataTable } from '@/components/ui/DataTable'
import { SectionCard } from '@/components/ui/SectionCard'
import { trpc } from '@/lib/trpc/client'
import { formatCurrency, formatDateTime } from '@/lib/utils'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { periodInput, type ReportPeriod } from '@/lib/business/reportPeriod'

interface Props {
  outletId?: string
  /** Last N days (0: all time) or a chosen span of dates. */
  period: ReportPeriod
}

/** Discounts cashiers gave by hand, for the owner: totals per cashier and reason, then each one. */
export function ManualDiscountReport({ outletId, period }: Props) {
  const { t } = useLanguage()
  const { data, isLoading, error } = trpc.transactions.manualDiscounts.useQuery(
    { outletId, ...periodInput(period) },
    { retry: false },
  )

  // Shown only to people allowed to see outlet reports.
  if (error?.data?.code === 'FORBIDDEN') return null

  const reasonText = (r: string) => t(`discount.reason.${r}`)

  return (
    <SectionCard title={t('reports.discounts.title')} description={t('reports.discounts.subtitle')}>
      {isLoading ? (
        <p className="py-6 text-center text-sm text-muted">{t('common.loading')}</p>
      ) : !data || data.rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">{t('reports.discounts.empty')}</p>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-xl border border-warning/30 bg-warning-bg p-3">
              <p className="text-xs font-semibold text-warning">{t('reports.discounts.total')}</p>
              <p className="text-xl font-bold text-fg tabular-nums">{formatCurrency(data.total.amount)}</p>
              <p className="text-xs text-warning">
                {t('reports.discounts.totalSub')
                  .replace('{count}', String(data.total.count))
                  .replace('{sales}', String(data.total.sales))}
              </p>
            </div>
            <div className="rounded-xl border border-border p-3">
              <p className="mb-2 text-xs font-semibold text-muted">{t('reports.discounts.byCashier')}</p>
              <ul className="space-y-1 text-sm">
                {data.byCashier.map((c) => (
                  <li key={c.cashier} className="flex justify-between gap-2">
                    <span className="truncate">
                      {c.cashier} <span className="text-muted-soft">({c.count}×)</span>
                    </span>
                    <span className="font-semibold">{formatCurrency(c.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-border p-3">
              <p className="mb-2 text-xs font-semibold text-muted">{t('reports.discounts.byReason')}</p>
              <ul className="space-y-1 text-sm">
                {data.byReason.map((r) => (
                  <li key={r.reason} className="flex justify-between gap-2">
                    <span className="truncate">
                      {reasonText(r.reason)} <span className="text-muted-soft">({r.count}×)</span>
                    </span>
                    <span className="font-semibold">{formatCurrency(r.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <DataTable
            rows={data.rows}
            pageSize={25}
            rowKey={(r) => `${r.transactionId}-${r.kind}-${r.item ?? ''}-${data.rows.indexOf(r)}`}
            rowClassName={(r) => (r.status === 'completed' ? '' : 'text-muted line-through')}
            footer={t('reports.discounts.count').replace('{count}', String(data.rows.length))}
            columns={[
              {
                key: 'when',
                header: t('reports.discounts.col.when'),
                cell: (r) => (
                  <>
                    <span className="block whitespace-nowrap text-xs">{formatDateTime(r.at)}</span>
                    <span className="block font-mono text-xs text-muted">{r.transactionNumber}</span>
                  </>
                ),
              },
              { key: 'cashier', header: t('reports.discounts.col.cashier'), cell: (r) => r.cashier },
              {
                key: 'what',
                header: t('reports.discounts.col.what'),
                cell: (r) =>
                  r.kind === 'sale' ? (
                    <span className="font-medium">{t('reports.discounts.wholeSale')}</span>
                  ) : (
                    <>
                      <span className="block font-medium">
                        {r.item} × {r.quantity}
                      </span>
                      <span className="block text-xs text-muted">
                        {formatCurrency(r.listPrice ?? 0)} → {formatCurrency(r.unitPrice ?? 0)}
                      </span>
                    </>
                  ),
              },
              {
                key: 'amount',
                header: t('reports.discounts.col.amount'),
                align: 'right',
                cell: (r) => formatCurrency(r.amount),
                className: 'whitespace-nowrap font-semibold tabular-nums',
              },
              {
                key: 'reason',
                header: t('reports.discounts.col.reason'),
                cell: (r) => (
                  <>
                    <span className="block">{reasonText(r.reason)}</span>
                    {r.note && <span className="block text-xs text-muted">{r.note}</span>}
                    {r.status !== 'completed' && (
                      <span className="block text-xs no-underline">{t(`export.status.${r.status}`)}</span>
                    )}
                  </>
                ),
              },
            ]}
            totals={{
              when: t('export.total'),
              amount: formatCurrency(
                data.rows.filter((r) => r.status === 'completed').reduce((n, r) => n + r.amount, 0),
              ),
            }}
          />
          {data.truncated && <p className="text-xs text-muted">{t('reports.discounts.truncated')}</p>}
        </div>
      )}
    </SectionCard>
  )
}
