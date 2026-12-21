'use client'

import { useState, type ReactNode } from 'react'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { PageHeader } from '@/components/ui/PageHeader'
import { ErrorState } from '@/components/ui/ErrorState'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { FilterDateRange, FilterRow, FilterSearch, FilterSelect } from '@/components/ui/FilterBar'
import { trpc } from '@/lib/trpc/client'

export default function AuditLogsPage() {
  const { t } = useLanguage()
  const [selectedAction, setSelectedAction] = useState('')
  const [selectedEntityType, setSelectedEntityType] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedLog, setSelectedLog] = useState<any>(null)
  const [currentPage, setCurrentPage] = useState(0)
  const [pageSize, setPageSize] = useState(50)

  // Fetch filter options
  const { data: filterOptions } = trpc.audit.getFilterOptions.useQuery()

  // Fetch audit logs
  const {
    data: logsData,
    isLoading,
    error,
    refetch,
  } = trpc.audit.getLogs.useQuery({
    action: selectedAction || undefined,
    entityType: selectedEntityType || undefined,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    searchQuery: searchQuery || undefined,
    limit: pageSize,
    offset: currentPage * pageSize,
  })

  const logs = logsData?.logs || []
  const total = logsData?.total || 0

  const formatDateTime = (dateString: string) => {
    return new Date(dateString).toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  }

  const ACTION_TONE: Record<string, string> = {
    CREATE: 'bg-success-bg text-success',
    UPDATE: 'bg-primary-soft text-primary-hover',
    DELETE: 'bg-danger-bg text-danger',
    FAILED: 'bg-warning-bg text-warning',
  }
  const actionTone = (action: string) => ACTION_TONE[action] ?? 'bg-surface-soft text-muted'
  // Known actions in the reader's language; anything newer as the server wrote it.
  const actionLabel = (action: string) => {
    const key = `audit.action.${action}`
    return t(key) === key ? action : t(key)
  }

  const handleClearFilters = () => {
    setSelectedAction('')
    setSelectedEntityType('')
    setDateFrom('')
    setDateTo('')
    setSearchQuery('')
    setCurrentPage(0)
  }

  const filtered = !!(selectedAction || selectedEntityType || dateFrom || dateTo || searchQuery)
  const field = (label: string, value: ReactNode) => (
    <div>
      <p className="text-sm font-semibold text-muted">{label}</p>
      <div className="mt-0.5 text-sm text-fg">{value}</div>
    </div>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('audit.title')} subtitle={t('audit.subtitle')} />

      {/* Filters: one row of 40px controls, as on every page's top. */}
      <FilterRow>
        <FilterSearch
          value={searchQuery}
          onChange={(v) => {
            setSearchQuery(v)
            setCurrentPage(0)
          }}
          placeholder={t('audit.filter.search')}
          className="md:flex-1"
        />
        <FilterSelect
          value={selectedAction}
          onChange={(v) => {
            setSelectedAction(v)
            setCurrentPage(0)
          }}
          placeholder={t('audit.filter.allActions')}
          ariaLabel={t('audit.list.col.action')}
          className="md:w-44"
          options={filterOptions?.actions.map((action) => ({ value: action, label: actionLabel(action) })) || []}
        />
        <FilterSelect
          value={selectedEntityType}
          onChange={(v) => {
            setSelectedEntityType(v)
            setCurrentPage(0)
          }}
          placeholder={t('audit.filter.allTypes')}
          ariaLabel={t('audit.list.col.entity')}
          className="md:w-44"
          options={
            filterOptions?.entityTypes.map((type) => ({
              value: type,
              label: type.charAt(0).toUpperCase() + type.slice(1),
            })) || []
          }
        />
        <FilterDateRange
          from={dateFrom || undefined}
          to={dateTo || undefined}
          onChange={({ from, to }) => {
            setDateFrom(from ?? '')
            setDateTo(to ?? '')
            setCurrentPage(0)
          }}
        />
        {filtered && (
          <Button variant="ghost" size="sm" onClick={handleClearFilters}>
            {t('audit.filter.clear')}
          </Button>
        )}
      </FilterRow>

      {error ? (
        <ErrorState onRetry={() => refetch()} />
      ) : (
        <DataTable
          rows={logs ?? []}
          rowKey={(log) => log.id}
          loading={isLoading}
          empty={filtered ? t('audit.list.empty') : t('audit.list.emptyAll')}
          title={
            <>
              {t('audit.list.title')} <span className="font-normal text-muted">({total.toLocaleString('id-ID')})</span>
            </>
          }
          serverPage={{
            page: currentPage + 1,
            pageSize,
            total,
            onPageChange: (p) => setCurrentPage(p - 1),
            onPageSizeChange: (n) => {
              setPageSize(n)
              setCurrentPage(0)
            },
          }}
          onRowClick={(log) => setSelectedLog(log)}
          columns={[
            {
              key: 'time',
              header: t('audit.list.col.time'),
              cell: (log) => formatDateTime(log.created_at),
              className: 'whitespace-nowrap text-xs text-muted',
            },
            {
              key: 'user',
              header: t('audit.list.col.user'),
              cell: (log) => (
                <>
                  <span className="block font-medium text-fg">{log.user_email}</span>
                  <span className="block font-mono text-xs text-muted">{log.user_id.slice(0, 8)}…</span>
                </>
              ),
            },
            {
              key: 'action',
              header: t('audit.list.col.action'),
              align: 'center',
              cell: (log) => <Pill className={actionTone(log.action)}>{actionLabel(log.action)}</Pill>,
            },
            {
              key: 'entity',
              header: t('audit.list.col.entity'),
              // Activity-log entries name the exact action (e.g. stock.receive) under the area.
              cell: (log) => {
                const procedure = (log.metadata as { procedure?: unknown } | null)?.procedure
                return (
                  <div>
                    <div className="capitalize">{log.entity_type}</div>
                    {typeof procedure === 'string' && <div className="text-xs text-muted">{procedure}</div>}
                  </div>
                )
              },
            },
            {
              key: 'entityId',
              header: t('audit.list.col.entityId'),
              from: 'lg',
              cell: (log) => (log.entity_id ? `${log.entity_id.slice(0, 12)}…` : '—'),
              className: 'font-mono text-xs text-muted',
            },
            {
              key: 'details',
              header: t('audit.list.col.details'),
              align: 'right',
              hideOnMobile: true,
              cell: (log) => (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation()
                    setSelectedLog(log)
                  }}
                >
                  {t('audit.list.view')}
                </Button>
              ),
            },
          ]}
        />
      )}

      <Modal isOpen={!!selectedLog} onClose={() => setSelectedLog(null)} title={t('audit.detail.title')} size="xl">
        {selectedLog && (
          <div className="space-y-4">
            {field(t('audit.list.col.time'), formatDateTime(selectedLog.created_at))}
            {field(
              t('audit.list.col.user'),
              <>
                <p>{selectedLog.user_email}</p>
                <p className="font-mono text-xs text-muted">{selectedLog.user_id}</p>
              </>,
            )}
            {field(
              t('audit.list.col.action'),
              <Pill className={actionTone(selectedLog.action)}>{actionLabel(selectedLog.action)}</Pill>,
            )}
            {field(t('audit.list.col.entity'), <span className="capitalize">{selectedLog.entity_type}</span>)}
            {field(
              t('audit.list.col.entityId'),
              <span className="font-mono text-xs">{selectedLog.entity_id || '—'}</span>,
            )}
            {selectedLog.changes &&
              field(
                t('audit.detail.changes'),
                <pre className="mt-1 overflow-x-auto rounded-lg bg-surface-soft p-4 text-xs">
                  {JSON.stringify(selectedLog.changes, null, 2)}
                </pre>,
              )}
            {selectedLog.metadata &&
              field(
                t('audit.detail.metadata'),
                <pre className="mt-1 overflow-x-auto rounded-lg bg-surface-soft p-4 text-xs">
                  {JSON.stringify(selectedLog.metadata, null, 2)}
                </pre>,
              )}
            {selectedLog.ip_address &&
              field(t('audit.detail.ip'), <span className="font-mono">{selectedLog.ip_address}</span>)}
            {selectedLog.user_agent &&
              field(t('audit.detail.userAgent'), <span className="text-xs text-muted">{selectedLog.user_agent}</span>)}
          </div>
        )}
      </Modal>
    </div>
  )
}
