'use client'

import { useState } from 'react'
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/Card'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { Button } from '@/components/ui/Button'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { X } from 'lucide-react'
import { Input, Select } from '@/components/ui/Input'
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
  const pageSize = 50

  // Fetch filter options
  const { data: filterOptions } = trpc.audit.getFilterOptions.useQuery()

  // Fetch audit logs
  const { data: logsData, isLoading } = trpc.audit.getLogs.useQuery({
    action: selectedAction || undefined,
    entityType: selectedEntityType || undefined,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    searchQuery: searchQuery || undefined,
    limit: pageSize,
    offset: currentPage * pageSize,
  })

  // Fetch stats
  const { data: stats } = trpc.audit.getStats.useQuery({
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
  })

  const logs = logsData?.logs || []
  const total = logsData?.total || 0
  const totalPages = Math.ceil(total / pageSize)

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

  const getActionBadgeColor = (action: string) => {
    switch (action) {
      case 'CREATE':
        return 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-300'
      case 'UPDATE':
        return 'bg-blue-100 dark:bg-blue-900/50 text-blue-800 dark:text-blue-300'
      case 'DELETE':
        return 'bg-red-100 dark:bg-red-900/50 text-red-800 dark:text-red-300'
      case 'LOGIN':
        return 'bg-purple-100 dark:bg-purple-900/50 text-purple-800 dark:text-purple-300'
      case 'LOGOUT':
        return 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200'
      default:
        return 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200'
    }
  }

  const handleClearFilters = () => {
    setSelectedAction('')
    setSelectedEntityType('')
    setDateFrom('')
    setDateTo('')
    setSearchQuery('')
    setCurrentPage(0)
  }

  return (
    <div className="space-y-2 md:space-y-4 md:space-y-8">
      <div className="hidden md:block">
        <h1 className="text-4xl font-bold text-gray-900 dark:text-gray-100 mb-2">Audit Logs</h1>
        <p className="text-gray-600 dark:text-gray-400">
          View and monitor all system activities for compliance and security
        </p>
      </div>

      {/* Stats Cards */}
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-6">
          <Card variant="default" padding="sm">
            <div className="space-y-2">
              <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">Total Logs</p>
              <p className="text-xs md:text-lg md:text-3xl font-bold text-gray-900 dark:text-gray-100">
                {stats.totalLogs.toLocaleString()}
              </p>
            </div>
          </Card>

          <Card variant="default" padding="sm">
            <div className="space-y-2">
              <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">Unique Users</p>
              <p className="text-xs md:text-lg md:text-3xl font-bold text-gray-900 dark:text-gray-100">
                {stats.uniqueUsersCount}
              </p>
            </div>
          </Card>

          <Card variant="default" padding="sm">
            <div className="space-y-2">
              <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">Entity Types</p>
              <p className="text-xs md:text-lg md:text-3xl font-bold text-gray-900 dark:text-gray-100">
                {Object.keys(stats.byEntityType).length}
              </p>
            </div>
          </Card>

          <Card variant="default" padding="sm">
            <div className="space-y-2">
              <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">Action Types</p>
              <p className="text-xs md:text-lg md:text-3xl font-bold text-gray-900 dark:text-gray-100">
                {Object.keys(stats.byAction).length}
              </p>
            </div>
          </Card>
        </div>
      )}

      {/* Filters */}
      <Card variant="elevated" padding="sm">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Filters</CardTitle>
            <Button variant="outline" size="sm" onClick={handleClearFilters}>
              Clear All
            </Button>
          </div>
        </CardHeader>
        <CardBody>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2 md:gap-4">
            <Select
              label="Action"
              value={selectedAction}
              onChange={(e) => {
                setSelectedAction(e.target.value)
                setCurrentPage(0)
              }}
              options={[
                { value: '', label: 'All Actions' },
                ...(filterOptions?.actions.map((action) => ({
                  value: action,
                  label: action,
                })) || []),
              ]}
              fullWidth
            />
            <Select
              label="Entity Type"
              value={selectedEntityType}
              onChange={(e) => {
                setSelectedEntityType(e.target.value)
                setCurrentPage(0)
              }}
              options={[
                { value: '', label: 'All Types' },
                ...(filterOptions?.entityTypes.map((type) => ({
                  value: type,
                  label: type.charAt(0).toUpperCase() + type.slice(1),
                })) || []),
              ]}
              fullWidth
            />
            <Input
              type="text"
              label="Search"
              placeholder="Search by user email or entity ID..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value)
                setCurrentPage(0)
              }}
              fullWidth
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 md:gap-4 mt-4">
            <Input
              type="date"
              label="Date From"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value)
                setCurrentPage(0)
              }}
              fullWidth
            />
            <Input
              type="date"
              label="Date To"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value)
                setCurrentPage(0)
              }}
              fullWidth
            />
          </div>
        </CardBody>
      </Card>

      {/* Audit Logs Table */}
      <DataTable
        rows={logs ?? []}
        rowKey={log => log.id}
        loading={isLoading}
        empty={t('audit.list.empty')}
        title={<>{t('audit.list.title')} <span className="font-normal text-gray-600 dark:text-gray-400">({total.toLocaleString('id-ID')})</span></>}
        footer={total > 0 ? t('audit.list.range')
          .replace('{from}', String(currentPage * pageSize + 1))
          .replace('{to}', String(Math.min((currentPage + 1) * pageSize, total)))
          .replace('{total}', total.toLocaleString('id-ID')) : null}
        footerActions={totalPages > 1 && (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setCurrentPage((p) => Math.max(0, p - 1))} disabled={currentPage === 0}>
              {t('table.previous')}
            </Button>
            <span className="text-xs font-semibold text-gray-700 dark:text-gray-300">
              {t('table.page').replace('{page}', String(currentPage + 1)).replace('{pages}', String(totalPages))}
            </span>
            <Button variant="outline" size="sm" onClick={() => setCurrentPage((p) => Math.min(totalPages - 1, p + 1))} disabled={currentPage >= totalPages - 1}>
              {t('table.next')}
            </Button>
          </div>
        )}
        onRowClick={log => setSelectedLog(log)}
        columns={[
          { key: 'time', header: t('audit.list.col.time'), cell: log => formatDateTime(log.created_at), className: 'whitespace-nowrap text-xs text-gray-600 dark:text-gray-400' },
          { key: 'user', header: t('audit.list.col.user'), cell: log => (
            <>
              <span className="block font-medium text-gray-900 dark:text-gray-100">{log.user_email}</span>
              <span className="block font-mono text-[11px] text-gray-600">{log.user_id.slice(0, 8)}…</span>
            </>
          ) },
          { key: 'action', header: t('audit.list.col.action'), align: 'center', cell: log => <Pill className={getActionBadgeColor(log.action)}>{log.action}</Pill> },
          { key: 'entity', header: t('audit.list.col.entity'), cell: log => log.entity_type, className: 'capitalize' },
          { key: 'entityId', header: t('audit.list.col.entityId'), from: 'lg', cell: log => log.entity_id ? `${log.entity_id.slice(0, 12)}…` : '—', className: 'font-mono text-xs text-gray-600' },
          { key: 'details', header: t('audit.list.col.details'), align: 'right', hideOnMobile: true,
            cell: log => <Button variant="outline" size="sm" onClick={(e) => { e.stopPropagation(); setSelectedLog(log) }}>{t('audit.list.view')}</Button> },
        ]}
      />

      {/* Detail Modal */}
      {selectedLog && (
        <div role="dialog" aria-modal="true"
          className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
          onClick={() => setSelectedLog(null)}
        >
          <div
            className="bg-white dark:bg-gray-800 rounded-xl max-w-3xl w-full max-h-[80vh] overflow-y-auto p-3 md:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3 md:mb-6">
              <h2 className="text-base md:text-2xl font-bold text-gray-900 dark:text-gray-100">Audit Log Details</h2>
              <button
                className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:text-gray-300"
                onClick={() => setSelectedLog(null)}
                aria-label="Tutup"
              >
                <X className="w-4 h-4 md:w-5 md:h-5" />
              </button>
            </div>

            <div className="space-y-2 md:space-y-4">
              <div>
                <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">Timestamp</p>
                <p className="text-gray-900 dark:text-gray-100">{formatDateTime(selectedLog.created_at)}</p>
              </div>

              <div>
                <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">User</p>
                <p className="text-gray-900 dark:text-gray-100">{selectedLog.user_email}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 font-mono">{selectedLog.user_id}</p>
              </div>

              <div>
                <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">Action</p>
                <span
                  className={`inline-block px-3 py-1 rounded-full text-xs font-semibold ${getActionBadgeColor(
                    selectedLog.action
                  )}`}
                >
                  {selectedLog.action}
                </span>
              </div>

              <div>
                <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">Entity Type</p>
                <p className="text-gray-900 dark:text-gray-100 capitalize">{selectedLog.entity_type}</p>
              </div>

              <div>
                <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">Entity ID</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 font-mono">
                  {selectedLog.entity_id || 'N/A'}
                </p>
              </div>

              {selectedLog.changes && (
                <div>
                  <p className="text-sm font-semibold text-gray-500 dark:text-gray-400 mb-2">Changes</p>
                  <pre className="bg-gray-100 dark:bg-gray-700 p-4 rounded-lg text-xs overflow-x-auto">
                    {JSON.stringify(selectedLog.changes, null, 2)}
                  </pre>
                </div>
              )}

              {selectedLog.metadata && (
                <div>
                  <p className="text-sm font-semibold text-gray-500 dark:text-gray-400 mb-2">Metadata</p>
                  <pre className="bg-gray-100 dark:bg-gray-700 p-4 rounded-lg text-xs overflow-x-auto">
                    {JSON.stringify(selectedLog.metadata, null, 2)}
                  </pre>
                </div>
              )}

              {selectedLog.ip_address && (
                <div>
                  <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">IP Address</p>
                  <p className="text-gray-900 dark:text-gray-100 font-mono">{selectedLog.ip_address}</p>
                </div>
              )}

              {selectedLog.user_agent && (
                <div>
                  <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">User Agent</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">{selectedLog.user_agent}</p>
                </div>
              )}
            </div>

            <div className="mt-3 md:mt-6 flex justify-end">
              <Button variant="primary" onClick={() => setSelectedLog(null)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
