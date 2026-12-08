'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { Banner } from '@/components/ui/Banner'
import { UpgradeModal } from '@/components/ui/UpgradeModal'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { getLimits } from '@/lib/plans'
import type { Outlet } from '@/types'
import { Store, Plus, Pencil, Trash2 } from 'lucide-react'
import { friendlyError } from '@/lib/errors/friendlyError'
import { useLanguage } from '@/lib/i18n/LanguageContext'

// ─── Modal ───────────────────────────────────────────────────────────────────
function OutletFormModal({
  outlet,
  onClose,
  onSuccess,
}: {
  outlet: Outlet | null
  onClose: () => void
  onSuccess: () => void
}) {
  const { t } = useLanguage()
  const [name, setName] = useState(outlet?.name || '')
  const [address, setAddress] = useState(outlet?.address || '')
  const [error, setError] = useState('')
  const { showToast } = useToast()
  const createOutlet = trpc.outlets.create.useMutation()
  const updateOutlet = trpc.outlets.update.useMutation()
  const isPending = createOutlet.isPending || updateOutlet.isPending

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      if (outlet) {
        await updateOutlet.mutateAsync({ id: outlet.id, name, address })
        showToast(t('outlets.updated'), 'success')
      } else {
        await createOutlet.mutateAsync({ name, address })
        showToast(t('outlets.created'), 'success')
      }
      onSuccess()
    } catch (err) {
      setError(friendlyError(err, t('outlets.saveFailed')))
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={outlet ? t('outlets.form.titleEdit') : t('outlets.form.titleNew')}
      size="md"
      footer={
        <ModalFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="outlet-form" variant="primary" loading={isPending}>
            {outlet ? t('outlets.form.update') : t('outlets.form.create')}
          </Button>
        </ModalFooter>
      }
    >
      <form id="outlet-form" onSubmit={handleSubmit} className="space-y-4">
        {error && <Banner tone="danger">{error}</Banner>}
        <Input
          label={t('outlets.form.name')}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('outlets.form.namePlaceholder')}
          fullWidth
          required
        />
        <Input
          label={t('outlets.address.label')}
          type="text"
          value={address}
          maxLength={300}
          onChange={(e) => setAddress(e.target.value)}
          placeholder={t('outlets.address.placeholder')}
          fullWidth
        />
      </form>
    </Modal>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export default function OutletsPage() {
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingOutlet, setEditingOutlet] = useState<Outlet | null>(null)
  const [deleting, setDeleting] = useState<Outlet | null>(null)
  const [showUpgradeModal, setShowUpgradeModal] = useState(false)
  const { showToast } = useToast()
  const { t } = useLanguage()

  const { data: planData } = trpc.auth.getPlan.useQuery()
  const { data: outletsResponse, isLoading, isError, refetch } = trpc.outlets.getAll.useQuery()
  const outlets = outletsResponse?.outlets || []
  const limits = getLimits(planData?.plan ?? 'free')

  const deleteOutlet = trpc.outlets.delete.useMutation({ onSuccess: () => refetch() })

  const handleEdit = (outlet: Outlet) => {
    setEditingOutlet(outlet)
    setIsModalOpen(true)
  }
  const handleAddNew = () => {
    if (outlets.length >= limits.maxOutlets) {
      setShowUpgradeModal(true)
      return
    }
    setEditingOutlet(null)
    setIsModalOpen(true)
  }

  const handleDelete = async () => {
    if (!deleting) return
    try {
      await deleteOutlet.mutateAsync({ id: deleting.id })
      showToast(t('outlets.deleted'), 'success')
    } catch (err) {
      showToast(friendlyError(err, t('outlets.deleteFailed')), 'error')
    } finally {
      setDeleting(null)
    }
  }

  // The count lives in the header; the plan's cap only when there is one (unlimited plans hold 999 999).
  const countLine = !outletsResponse
    ? undefined
    : limits.maxOutlets < 1000
      ? t('outlets.countOfMax').replace('{n}', String(outlets.length)).replace('{max}', String(limits.maxOutlets))
      : t('outlets.count').replace('{n}', String(outlets.length))

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('sidebar.masterData.outlets')}
        subtitle={countLine}
        action={
          <Button
            variant="primary"
            size="sm"
            onClick={handleAddNew}
            iconLeft={<Plus className="h-4 w-4" aria-hidden />}
          >
            {t('outlets.add')}
          </Button>
        }
      />

      {isError && !outletsResponse ? (
        <SectionCard>
          <ErrorState onRetry={() => refetch()} />
        </SectionCard>
      ) : isLoading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 md:gap-4 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-40 animate-pulse rounded-xl bg-surface-soft" />
          ))}
        </div>
      ) : outlets.length === 0 ? (
        <SectionCard>
          <EmptyState
            icon={<Store />}
            title={t('outlets.empty.title')}
            description={t('outlets.empty.body')}
            action={
              <Button variant="primary" onClick={handleAddNew}>
                {t('outlets.empty.add')}
              </Button>
            }
          />
        </SectionCard>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 md:gap-4 lg:grid-cols-3">
          {outlets.map((outlet) => (
            <div
              key={outlet.id}
              className="glass-surface space-y-4 rounded-xl border border-border bg-white p-4 shadow-sm md:p-5"
            >
              <div className="flex items-start gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
                  <Store className="h-5 w-5" strokeWidth={1.75} aria-hidden />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-semibold text-fg">{outlet.name}</p>
                  {outlet.address ? (
                    <p className="mt-0.5 text-sm text-muted">{outlet.address}</p>
                  ) : (
                    <p className="mt-0.5 text-sm font-medium text-warning">{t('outlets.address.missing')}</p>
                  )}
                  {outlet.created_at && (
                    <p className="mt-1 text-xs text-muted-soft">
                      {t('outlets.createdOn').replace(
                        '{date}',
                        new Date(outlet.created_at).toLocaleDateString('id-ID', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                        }),
                      )}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex gap-2 border-t border-border pt-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleEdit(outlet)}
                  fullWidth
                  iconLeft={<Pencil className="h-3.5 w-3.5" aria-hidden />}
                >
                  {t('common.edit')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDeleting(outlet)}
                  fullWidth
                  disabled={deleteOutlet.isPending}
                  iconLeft={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden />}
                >
                  {t('common.delete')}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {isModalOpen && (
        <OutletFormModal
          outlet={editingOutlet}
          onClose={() => {
            setIsModalOpen(false)
            setEditingOutlet(null)
          }}
          onSuccess={() => {
            refetch()
            setIsModalOpen(false)
            setEditingOutlet(null)
          }}
        />
      )}

      <ConfirmModal
        isOpen={!!deleting}
        onClose={() => setDeleting(null)}
        onConfirm={handleDelete}
        danger
        loading={deleteOutlet.isPending}
        title={t('outlets.deleteTitle')}
        message={t('outlets.deleteBody').replace('{name}', deleting?.name ?? '')}
        confirmLabel={t('common.delete')}
      />

      <UpgradeModal
        isOpen={showUpgradeModal}
        onClose={() => setShowUpgradeModal(false)}
        feature="outlets"
        currentPlan={planData?.plan ?? 'free'}
        currentUsage={{ used: outlets.length, max: limits.maxOutlets }}
      />
    </div>
  )
}
