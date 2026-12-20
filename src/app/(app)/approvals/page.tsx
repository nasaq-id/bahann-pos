'use client'

import { useState } from 'react'
import Link from 'next/link'
import { CheckCircle } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { ApprovalCard } from '@/components/ui/ApprovalCard'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Button } from '@/components/ui/Button'
import { Banner } from '@/components/ui/Banner'
import { Textarea } from '@/components/ui/Input'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { DataTable, type DataColumn } from '@/components/ui/DataTable'
import { PinConfirmModal } from '@/components/ui/PinConfirmModal'
import { trpc } from '@/lib/trpc/client'
import { formatCurrency } from '@/lib/utils'
import { useToast } from '@/components/ui/Toast'
import { friendlyError } from '@/lib/errors/friendlyError'
import { useLanguage } from '@/lib/i18n/LanguageContext'

type ApprovalStatus = 'pending' | 'approved' | 'rejected'
type FilterTab = 'all' | ApprovalStatus

/** The action types a request can have; each has its label under approvals.action.* */
const ACTIONS = [
  'void',
  'refund',
  'exchange',
  'discount_override',
  'cash_drawer_open',
  'payment_correction',
  'shift_close',
]

const STATUS_MAP: Record<ApprovalStatus, 'pending' | 'active' | 'rejected'> = {
  pending: 'pending',
  approved: 'active',
  rejected: 'rejected',
}

// The list endpoint returns rows with joined users and sale; only the fields the page shows are typed here.
interface Approval {
  id: string
  status: string
  action_type: string
  amount: number | string | null
  reason: string | null
  details: unknown
  transaction_id: string | null
  decided_at: string | null
  requester?: { name?: string | null } | null
  approver?: { name?: string | null } | null
  transaction?: { transaction_id?: string | null; total_amount?: number | string | null } | null
}

export default function ApprovalsPage() {
  const { t } = useLanguage()
  // The items a refund request asks for, as the approver should read them.
  // An exchange also lists what the customer takes instead.
  const refundDetails = (details: unknown): string[] | undefined => {
    const d = details as {
      lines?: { name: string; quantity: number; restock: boolean }[]
      newItems?: { productName: string; quantity: number }[]
    } | null
    const lines = d?.lines
    if (!lines?.length) return undefined
    return [
      ...lines.map(
        (l) =>
          `${t('approvals.refundLine').replace('{quantity}', String(l.quantity)).replace('{name}', l.name)} · ${t(
            l.restock ? 'approvals.refundRestock' : 'approvals.refundNoRestock',
          )}`,
      ),
      ...(d?.newItems ?? []).map((n) =>
        t('approvals.exchangeNewLine').replace('{quantity}', String(n.quantity)).replace('{name}', n.productName),
      ),
    ]
  }
  const actionLabel = (type: string) => (ACTIONS.includes(type) ? t(`approvals.action.${type}`) : type)
  const [activeTab, setActiveTab] = useState<FilterTab>('all')
  const [rejectModal, setRejectModal] = useState<{ open: boolean; approvalId: string | null }>({
    open: false,
    approvalId: null,
  })
  const [rejectionReason, setRejectionReason] = useState('')
  const [rejectError, setRejectError] = useState('')
  const [pinModal, setPinModal] = useState<{ open: boolean; approvalId: string | null }>({
    open: false,
    approvalId: null,
  })
  const [pinError, setPinError] = useState('')

  const { showToast } = useToast()
  const utils = trpc.useUtils()

  // Who may decide which request: the same role permissions the server checks (pos.*.approve). Anyone else, such as
  // the cashier who asked, sees their own requests and what became of them; no buttons the server would refuse.
  const { data: actions } = trpc.transactions.myActions.useQuery()
  const canApproveAny = !!actions && (actions.canApproveVoid || actions.canApproveRefund)
  const canDecide = (a: Approval) =>
    a.action_type === 'void'
      ? !!actions?.canApproveVoid
      : a.action_type === 'refund' || a.action_type === 'exchange'
        ? !!actions?.canApproveRefund
        : false

  // Approving needs the approver's own PIN; only approvers are asked to set one.
  const { data: pinData } = trpc.users.hasPin.useQuery(undefined, { enabled: canApproveAny })

  // Fetch all approvals (we'll filter client-side for tabs, or use status param)
  const {
    data: allData,
    isLoading: allLoading,
    error: allError,
    refetch,
  } = trpc.transactionApprovals.list.useQuery({ limit: 100 }, { staleTime: 30_000 })
  const { data: pendingData } = trpc.transactionApprovals.list.useQuery(
    { status: 'pending', limit: 100 },
    { staleTime: 15_000 },
  )

  const pendingCount = pendingData?.approvals?.length ?? 0

  // Mutations. A failed approval shows in the PIN dialog, a failed rejection in its dialog.
  const approveMutation = trpc.transactionApprovals.approve.useMutation({
    onSuccess: () => {
      showToast(t('approvals.approved'), 'success')
      utils.transactionApprovals.list.invalidate()
    },
  })

  const rejectMutation = trpc.transactionApprovals.reject.useMutation({
    onSuccess: () => {
      showToast(t('approvals.rejected'), 'success')
      setRejectModal({ open: false, approvalId: null })
      setRejectionReason('')
      utils.transactionApprovals.list.invalidate()
    },
    onError: (err) => setRejectError(friendlyError(err, t('approvals.rejectFailed'))),
  })

  // Filter approvals by tab
  const allApprovals = (allData?.approvals ?? []) as Approval[]
  const pendingApprovals = (pendingData?.approvals ?? []) as Approval[]
  const decided = allApprovals.filter((a) => a.status !== 'pending')
  const history = activeTab === 'all' ? decided : decided.filter((a) => a.status === activeTab)
  const countOf = (status: ApprovalStatus) => allApprovals.filter((a) => a.status === status).length

  const handleApprove = async (approvalId: string) => {
    // Open PIN modal instead of direct approve
    setPinModal({ open: true, approvalId })
    setPinError('')
  }

  const handlePinConfirm = async (pin: string) => {
    if (!pinModal.approvalId) return
    setPinError('')
    try {
      await approveMutation.mutateAsync({
        approvalId: pinModal.approvalId,
        pin,
      })
      setPinModal({ open: false, approvalId: null })
    } catch (err) {
      setPinError(friendlyError(err, t('approvals.wrongPin')))
      throw err
    }
  }

  const handleRejectClick = (approvalId: string) => {
    setRejectModal({ open: true, approvalId })
    setRejectionReason('')
    setRejectError('')
  }

  const handleRejectConfirm = async () => {
    if (!rejectModal.approvalId) return
    setRejectError('')
    rejectMutation.mutate({
      approvalId: rejectModal.approvalId,
      rejectionReason: rejectionReason.trim() || undefined,
    })
  }

  const decidedAt = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleString('id-ID', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '-'
  const amountOf = (a: Approval) => (a.amount ? formatCurrency(Number(a.amount)) : null)
  const statusBadge = (a: Approval) => (
    <StatusBadge
      status={STATUS_MAP[a.status as ApprovalStatus] || 'neutral'}
      label={a.status === 'approved' ? t('approvals.status.approved') : t('approvals.status.rejected')}
    />
  )

  const columns: DataColumn<Approval>[] = [
    {
      key: 'action',
      header: t('approvals.col.action'),
      cell: (a) => <span className="font-semibold text-fg">{actionLabel(a.action_type)}</span>,
    },
    { key: 'status', header: t('approvals.col.status'), cell: statusBadge },
    {
      key: 'request',
      header: t('approvals.col.request'),
      cell: (a) => (
        <div className="min-w-0">
          <p className="text-fg">
            {a.requester?.name || t('approvals.unknown')} ·{' '}
            <span className="font-mono text-xs">{a.transaction?.transaction_id || '-'}</span>
          </p>
          {a.reason && <p className="truncate text-xs italic text-muted">&ldquo;{a.reason}&rdquo;</p>}
        </div>
      ),
      className: 'max-w-[20rem]',
    },
    {
      key: 'amount',
      header: t('approvals.col.amount'),
      align: 'right',
      cell: (a) => amountOf(a) ?? '-',
      className: 'whitespace-nowrap font-semibold text-fg',
    },
    {
      key: 'decided',
      header: t('approvals.col.decided'),
      from: 'lg',
      cell: (a) => (
        <div className="text-xs text-muted">
          <p className="whitespace-nowrap">{decidedAt(a.decided_at)}</p>
          {a.approver?.name && <p>{t('approvals.by').replace('{name}', a.approver.name)}</p>}
        </div>
      ),
    },
  ]

  const tabs = [
    { value: 'all' as const, label: t('common.all') },
    { value: 'pending' as const, label: t('approvals.status.pending'), count: pendingCount },
    { value: 'approved' as const, label: t('approvals.status.approved'), count: countOf('approved') },
    { value: 'rejected' as const, label: t('approvals.status.rejected'), count: countOf('rejected') },
  ]
  const showPending = activeTab === 'all' || activeTab === 'pending'
  const showHistory = activeTab !== 'pending'
  const nothing =
    !allLoading &&
    !allError &&
    (showPending ? pendingApprovals.length === 0 : true) &&
    (showHistory ? history.length === 0 : true)

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={pendingCount > 0 ? `${t('approvals.title')} (${pendingCount})` : t('approvals.title')}
        subtitle={actions && !canApproveAny ? t('approvals.subtitleMine') : t('approvals.subtitle')}
      />

      {/* Approving needs the approver's PIN. */}
      {canApproveAny && pinData && !pinData.hasPin && (
        <Banner
          tone="warning"
          title={t('approvals.pinMissing.title')}
          action={
            <Link
              href="/profile"
              className="inline-flex min-h-10 items-center rounded-full border border-border bg-white px-4 text-sm font-medium text-fg hover:text-primary"
            >
              {t('approvals.pinMissing.action')}
            </Link>
          }
        >
          {t('approvals.pinMissing.body')}
        </Banner>
      )}

      <SegmentedControl<FilterTab>
        label={t('approvals.filterLabel')}
        value={activeTab}
        onChange={setActiveTab}
        options={tabs}
        className="w-fit max-w-full"
      />

      {allError ? (
        <div className="rounded-xl border border-border bg-white">
          <ErrorState onRetry={() => refetch()} />
        </div>
      ) : allLoading ? (
        <div className="space-y-3" aria-busy="true" aria-label={t('common.loading')}>
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-surface-soft" />
          ))}
        </div>
      ) : nothing ? (
        <div className="rounded-xl border border-border bg-white">
          <EmptyState icon={<CheckCircle />} title={t('approvals.emptyTitle')} description={t('approvals.emptyBody')} />
        </div>
      ) : null}

      {/* Pending Approvals (always at top) */}
      {!allLoading && pendingApprovals.length > 0 && showPending && (
        <SectionCard title={`${t('approvals.pendingTitle')} (${pendingCount})`}>
          <div className="space-y-3">
            {pendingApprovals.map((approval) => (
              <ApprovalCard
                key={approval.id}
                actionType={actionLabel(approval.action_type)}
                actorName={approval.requester?.name || t('approvals.unknown')}
                referenceId={approval.transaction?.transaction_id || approval.transaction_id || '-'}
                amount={
                  approval.amount
                    ? formatCurrency(Number(approval.amount))
                    : approval.transaction?.total_amount
                      ? formatCurrency(Number(approval.transaction.total_amount))
                      : undefined
                }
                details={refundDetails(approval.details)}
                reason={approval.reason || ''}
                onApprove={canDecide(approval) ? () => handleApprove(approval.id) : undefined}
                onReject={canDecide(approval) ? () => handleRejectClick(approval.id) : undefined}
                waitingLabel={t('approvals.waiting')}
                disabled={approveMutation.isPending || rejectMutation.isPending}
              />
            ))}
          </div>
        </SectionCard>
      )}

      {/* Decided requests (approved / rejected) */}
      {!allLoading && !allError && showHistory && history.length > 0 && (
        <DataTable
          rows={history}
          columns={columns}
          rowKey={(a) => a.id}
          pageSize={25}
          title={
            <>
              {activeTab === 'all' ? t('approvals.historyTitle') : t(`approvals.status.${activeTab}`)}{' '}
              <span className="font-normal text-muted">({history.length})</span>
            </>
          }
          mobile={(a) => (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-fg">{actionLabel(a.action_type)}</span>
                {statusBadge(a)}
              </div>
              <p className="text-xs text-muted">
                {a.requester?.name || t('approvals.unknown')} · {a.transaction?.transaction_id || '-'}
                {amountOf(a) && (
                  <>
                    {' '}
                    · <span className="font-semibold text-fg">{amountOf(a)}</span>
                  </>
                )}
              </p>
              {a.reason && <p className="text-xs italic text-muted">&ldquo;{a.reason}&rdquo;</p>}
              <p className="text-xs text-muted">
                {decidedAt(a.decided_at)}
                {a.approver?.name ? ` · ${t('approvals.by').replace('{name}', a.approver.name)}` : ''}
              </p>
            </div>
          )}
        />
      )}

      {/* Reject Modal */}
      <Modal
        isOpen={rejectModal.open}
        onClose={() => setRejectModal({ open: false, approvalId: null })}
        title={t('approvals.rejectTitle')}
        size="sm"
        footer={
          <ModalFooter>
            <Button variant="outline" onClick={() => setRejectModal({ open: false, approvalId: null })}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" onClick={handleRejectConfirm} loading={rejectMutation.isPending}>
              {t('approvals.reject')}
            </Button>
          </ModalFooter>
        }
      >
        <div className="space-y-3">
          {rejectError && <Banner tone="danger">{rejectError}</Banner>}
          <p className="text-sm text-muted">{t('approvals.rejectBody')}</p>
          <Textarea
            label={t('approvals.rejectReason')}
            value={rejectionReason}
            onChange={(e) => setRejectionReason(e.target.value)}
            placeholder={t('approvals.rejectPlaceholder')}
            rows={3}
            fullWidth
          />
        </div>
      </Modal>

      {/* PIN Confirmation Modal */}
      <PinConfirmModal
        isOpen={pinModal.open}
        onClose={() => setPinModal({ open: false, approvalId: null })}
        onConfirm={handlePinConfirm}
        error={pinError}
        isLoading={approveMutation.isPending}
        title={t('approvals.pinTitle')}
        description={t('approvals.pinBody')}
      />
    </div>
  )
}
