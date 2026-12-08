'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input, Select } from '@/components/ui/Input'
import { Plus, Tag } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { DataTable, Pill } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import { friendlyError } from '@/lib/errors/friendlyError'

const EMPTY_FORM = {
  code: '',
  name: '',
  type: 'percentage' as 'fixed' | 'percentage',
  discountAmount: 0,
  discountPercentage: 0,
  minPurchase: 0,
  maxDiscount: 0,
}

function PromotionFormModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [formData, setFormData] = useState(EMPTY_FORM)
  const [error, setError] = useState('')
  const createMutation = trpc.promotions.create.useMutation({
    onSuccess: () => {
      showToast(t('promotions.created'), 'success')
      onCreated()
    },
  })

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      await createMutation.mutateAsync(formData)
    } catch (err) {
      setError(friendlyError(err, t('promotions.createFailed')))
    }
  }

  const field = (key: keyof typeof formData, val: string | number) => setFormData((prev) => ({ ...prev, [key]: val }))

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('promotions.form.title')}
      size="lg"
      closeOnBackdropClick={false}
      footer={
        <ModalFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={createMutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form="promotion-form"
            variant="primary"
            loading={createMutation.isPending}
            disabled={!formData.code || !formData.name}
          >
            {t('promotions.create')}
          </Button>
        </ModalFooter>
      }
    >
      <form id="promotion-form" onSubmit={handleCreate} className="space-y-3">
        {error && <Banner tone="danger">{error}</Banner>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label={t('promotions.form.code')}
            value={formData.code}
            onChange={(e) => field('code', e.target.value.toUpperCase())}
            fullWidth
            required
          />
          <Input
            label={t('promotions.form.name')}
            value={formData.name}
            onChange={(e) => field('name', e.target.value)}
            fullWidth
            required
          />

          <Select
            label={t('promotions.form.type')}
            value={formData.type}
            onChange={(e) => field('type', e.target.value)}
            fullWidth
            options={[
              { value: 'fixed', label: t('promotions.type.fixed') },
              { value: 'percentage', label: t('promotions.type.percentage') },
            ]}
          />

          {formData.type === 'fixed' ? (
            <Input
              type="number"
              inputMode="numeric"
              min="0"
              label={t('promotions.form.amount')}
              value={formData.discountAmount}
              onChange={(e) => field('discountAmount', parseFloat(e.target.value) || 0)}
              fullWidth
            />
          ) : (
            <Input
              type="number"
              inputMode="decimal"
              min="0"
              label={t('promotions.form.percentage')}
              value={formData.discountPercentage}
              onChange={(e) => field('discountPercentage', parseFloat(e.target.value) || 0)}
              fullWidth
            />
          )}

          <Input
            type="number"
            inputMode="numeric"
            min="0"
            label={t('promotions.form.minPurchase')}
            value={formData.minPurchase}
            onChange={(e) => field('minPurchase', parseFloat(e.target.value) || 0)}
            fullWidth
          />
          <Input
            type="number"
            inputMode="numeric"
            min="0"
            label={t('promotions.form.maxDiscount')}
            value={formData.maxDiscount}
            onChange={(e) => field('maxDiscount', parseFloat(e.target.value) || 0)}
            fullWidth
          />
        </div>
      </form>
    </Modal>
  )
}

export default function PromotionsPage() {
  const { t } = useLanguage()
  const [showForm, setShowForm] = useState(false)
  const { data: promos, isLoading, isError, refetch } = trpc.promotions.list.useQuery({ activeOnly: false })

  type Promo = NonNullable<typeof promos>[number]
  const discount = (promo: Promo) =>
    promo.type === 'fixed'
      ? formatCurrency(promo.discount_amount || 0)
      : t('promotions.percentOff').replace('{n}', String(promo.discount_percentage))
  const status = (promo: Promo) => (
    <Pill className={promo.is_active ? 'bg-success-bg text-success' : 'bg-surface-soft text-muted'}>
      {promo.is_active ? t('promotions.status.active') : t('promotions.status.inactive')}
    </Pill>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('sidebar.operations.promotions')}
        subtitle={t('promotions.subtitle')}
        action={
          <Button
            variant="primary"
            size="sm"
            onClick={() => setShowForm(true)}
            iconLeft={<Plus className="h-4 w-4" aria-hidden />}
          >
            {t('promotions.create')}
          </Button>
        }
      />

      {isError && !promos ? (
        <ErrorState onRetry={() => refetch()} />
      ) : (
        <DataTable
          rows={promos ?? []}
          rowKey={(promo) => promo.id}
          loading={isLoading}
          title={
            <>
              {t('promotions.list.title')}{' '}
              <span className="font-normal text-muted">({(promos?.length ?? 0).toLocaleString('id-ID')})</span>
            </>
          }
          empty={
            <EmptyState
              icon={<Tag />}
              title={t('promotions.empty.title')}
              description={t('promotions.empty.body')}
              action={
                <Button variant="primary" size="sm" onClick={() => setShowForm(true)}>
                  {t('promotions.create')}
                </Button>
              }
            />
          }
          columns={[
            {
              key: 'code',
              header: t('promotions.col.code'),
              cell: (promo) => promo.code,
              className: 'font-mono font-bold text-fg',
            },
            { key: 'name', header: t('promotions.col.name'), cell: (promo) => promo.name, className: 'text-fg' },
            {
              key: 'discount',
              header: t('promotions.col.discount'),
              align: 'right',
              cell: (promo) => discount(promo),
              className: 'whitespace-nowrap tabular-nums text-fg',
            },
            {
              key: 'min',
              header: t('promotions.col.minPurchase'),
              align: 'right',
              cell: (promo) => (promo.min_purchase ? formatCurrency(promo.min_purchase) : '—'),
              className: 'whitespace-nowrap tabular-nums text-muted',
            },
            { key: 'status', header: t('promotions.col.status'), cell: (promo) => status(promo) },
            {
              key: 'uses',
              header: t('promotions.col.uses'),
              align: 'right',
              cell: (promo) => `${promo.uses_count}×`,
              className: 'tabular-nums font-semibold text-fg',
            },
          ]}
          mobile={(promo) => (
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="mb-0.5 flex items-center gap-2">
                  <p className="font-mono text-sm font-bold text-fg">{promo.code}</p>
                  {status(promo)}
                </div>
                <p className="text-xs text-muted">{promo.name}</p>
                <p className="text-xs text-muted">
                  {discount(promo)}
                  {promo.min_purchase
                    ? ` · ${t('promotions.minShort').replace('{amount}', formatCurrency(promo.min_purchase))}`
                    : ''}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-xs text-muted">{t('promotions.col.uses')}</p>
                <p className="text-sm font-bold tabular-nums text-fg">{promo.uses_count}×</p>
              </div>
            </div>
          )}
        />
      )}

      {showForm && (
        <PromotionFormModal
          onClose={() => setShowForm(false)}
          onCreated={() => {
            refetch()
            setShowForm(false)
          }}
        />
      )}
    </div>
  )
}
