'use client'

import { useState, useRef, useEffect } from 'react'
import { PageHeader } from '@/components/ui/PageHeader'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { SectionCard } from '@/components/ui/SectionCard'
import { Button } from '@/components/ui/Button'
import { Input, Select } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { Banner } from '@/components/ui/Banner'
import { DataTable } from '@/components/ui/DataTable'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'
import { businessDate } from '@/lib/business/timezone'
import {
  Plus,
  Receipt,
  Camera,
  Trash2,
  Paperclip,
  Zap,
  Droplets,
  Users,
  ShoppingCart,
  Wrench,
  Car,
  Home,
  FileText,
} from 'lucide-react'
import { FilterRow, FilterSelect } from '@/components/ui/FilterBar'
import { hasPermission, PERMISSIONS } from '@/lib/rbac/permissions'
import { friendlyError } from '@/lib/errors/friendlyError'
import { useSoleOutlet } from '@/hooks/useSoleOutlet'

const CATEGORY_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  listrik: Zap,
  air: Droplets,
  gaji: Users,
  belanja_bahan: ShoppingCart,
  perbaikan: Wrench,
  transport: Car,
  sewa: Home,
  lainnya: FileText,
}

function CategoryIcon({ category, className = 'h-4 w-4' }: { category: string; className?: string }) {
  const Icon = CATEGORY_ICONS[category] ?? FileText
  return <Icon className={className} aria-hidden />
}

interface ExpenseRow {
  id: string
  category: string
  description: string
  amount: number | string
  created_at: string
  receipt_url?: string | null
  is_voided?: boolean
  user?: { name?: string | null } | null
}

// ─── Record form ──────────────────────────────────────────────────────────────
function ExpenseFormModal({
  outlets,
  outletId: initialOutlet,
  date,
  categories,
  onClose,
  onSaved,
}: {
  outlets: { id: string; name: string }[]
  outletId: string
  date: string
  categories: { value: string; label: string }[]
  onClose: () => void
  onSaved: (date: string, outletId: string) => void
}) {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [outletId, setOutletId] = useState(initialOutlet)
  const [category, setCategory] = useState('')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [expenseDate, setExpenseDate] = useState(date)
  const [receiptUrl, setReceiptUrl] = useState('')
  const [error, setError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const utils = trpc.useUtils()
  const categoryLabel = (c: { value: string; label: string }) => {
    const key = `expenses.category.${c.value}`
    const text = t(key)
    return text === key ? c.label : text
  }

  const createMutation = trpc.expenses.create.useMutation({
    onSuccess: () => {
      showToast(t('expenses.saved'), 'success')
      utils.expenses.getDailySummary.invalidate()
      utils.expenses.list.invalidate()
      onSaved(expenseDate, outletId)
    },
    onError: (err) => setError(friendlyError(err, t('expenses.saveFailed'))),
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (!outletId) {
      setError(t('expenses.error.outlet'))
      return
    }
    if (!category) {
      setError(t('expenses.error.category'))
      return
    }
    if (!amount || parseFloat(amount) <= 0) {
      setError(t('expenses.error.amount'))
      return
    }
    if (!description.trim()) {
      setError(t('expenses.error.description'))
      return
    }

    createMutation.mutate({
      outletId,
      // Chosen from expenses.getCategories, the list the server accepts.
      category: category as Parameters<typeof createMutation.mutate>[0]['category'],
      description: description.trim(),
      amount: parseFloat(amount),
      receiptUrl: receiptUrl || undefined,
      expenseDate,
    })
  }

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) {
      setError(t('expenses.error.photoSize'))
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      // For now, just store as data URL. In production, upload to Cloudinary/Supabase Storage
      setReceiptUrl(reader.result as string)
    }
    reader.readAsDataURL(file)
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('expenses.form.title')}
      size="md"
      closeOnBackdropClick={false}
      footer={
        <ModalFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={createMutation.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="expense-form" variant="primary" loading={createMutation.isPending}>
            {t('expenses.record')}
          </Button>
        </ModalFooter>
      }
    >
      <form id="expense-form" onSubmit={handleSubmit} className="space-y-4">
        {error && <Banner tone="danger">{error}</Banner>}

        {outlets.length > 1 && (
          <Select
            label={t('expenses.form.outlet')}
            value={outletId}
            onChange={(e) => setOutletId(e.target.value)}
            fullWidth
            options={[
              { value: '', label: t('expenses.filter.chooseOutlet') },
              ...outlets.map((o) => ({ value: o.id, label: o.name })),
            ]}
          />
        )}

        {/* Category tiles, 4 × 2 at 48px. */}
        <div role="radiogroup" aria-labelledby="expense-category-label">
          <p id="expense-category-label" className="mb-2 text-sm font-semibold text-muted">
            {t('expenses.form.category')}
          </p>
          <div className="grid grid-cols-4 gap-2">
            {categories.map((cat) => {
              const on = category === cat.value
              return (
                <button
                  key={cat.value}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setCategory(cat.value)}
                  className={`flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg border px-1 py-2 text-xs font-medium transition-colors ${
                    on
                      ? 'border-primary bg-primary-soft text-primary ring-1 ring-primary'
                      : 'border-border bg-white text-muted hover:border-border-strong hover:text-fg'
                  }`}
                >
                  <CategoryIcon category={cat.value} />
                  <span className="w-full truncate text-center">{categoryLabel(cat)}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Input
            label={t('expenses.form.amount')}
            type="number"
            inputMode="numeric"
            min="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0"
            fullWidth
          />
          <Input
            label={t('expenses.form.date')}
            type="date"
            value={expenseDate}
            onChange={(e) => setExpenseDate(e.target.value)}
            fullWidth
          />
        </div>

        <Input
          label={t('expenses.form.description')}
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t('expenses.form.descriptionPlaceholder')}
          fullWidth
        />

        {/* Receipt photo (optional) */}
        <div>
          <p className="mb-2 text-sm font-semibold text-muted">
            {t('expenses.form.photo')}{' '}
            <span className="font-normal text-muted-soft">{t('expenses.form.optional')}</span>
          </p>
          <input
            type="file"
            ref={fileInputRef}
            accept="image/*"
            className="hidden"
            onChange={handlePhotoUpload}
            aria-label={t('expenses.form.photo')}
          />
          {receiptUrl ? (
            <div className="flex items-center gap-3">
              <div className="h-16 w-16 overflow-hidden rounded-lg border border-border">
                {/* eslint-disable-next-line @next/next/no-img-element -- a local data URL preview */}
                <img src={receiptUrl} alt={t('expenses.form.photo')} className="h-full w-full object-cover" />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setReceiptUrl('')}
                iconLeft={<Trash2 className="h-4 w-4 text-danger" aria-hidden />}
              >
                {t('expenses.form.removePhoto')}
              </Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border-strong text-sm text-muted transition-colors hover:border-primary hover:text-primary"
            >
              <Camera className="h-4 w-4" aria-hidden />
              {t('expenses.form.takePhoto')}
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export default function ExpensesPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [selectedOutlet, setSelectedOutlet] = useState('')
  // The day the list shows; a new expense starts on it.
  const [listDate, setListDate] = useState(businessDate())
  const [showForm, setShowForm] = useState(false)
  const [voiding, setVoiding] = useState<ExpenseRow | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [userRole, setUserRole] = useState('user')

  const utils = trpc.useUtils()

  // Get user role
  useEffect(() => {
    const user = localStorage.getItem('user')
    if (user) {
      try {
        const u = JSON.parse(user)
        setUserRole(u.role || 'user')
      } catch {}
    }
  }, [])

  // Queries
  const { data: outletsData } = trpc.outlets.getAll.useQuery()
  useSoleOutlet(outletsData?.outlets, selectedOutlet, setSelectedOutlet)
  const { data: categories } = trpc.expenses.getCategories.useQuery()
  const {
    data: dailySummary,
    isLoading: summaryLoading,
    isError,
    refetch,
  } = trpc.expenses.getDailySummary.useQuery(
    { outletId: selectedOutlet || undefined, date: listDate },
    { enabled: !!selectedOutlet },
  )

  const closeVoid = () => {
    setVoiding(null)
    setVoidReason('')
  }
  const voidMutation = trpc.expenses.void.useMutation({
    onSuccess: () => {
      showToast(t('expenses.voided'), 'success')
      closeVoid()
      utils.expenses.getDailySummary.invalidate()
      utils.expenses.list.invalidate()
    },
    onError: (err) => showToast(friendlyError(err, t('expenses.voidFailed')), 'error'),
  })

  const outlets = outletsData?.outlets ?? []
  // Voiding cash out is for whoever approves the drawer: owners, admins and store managers (expenses.void).
  const canVoid = !!userRole && hasPermission(userRole, PERMISSIONS.SHIFT_APPROVE)

  const expenses = (dailySummary?.expenses || []) as ExpenseRow[]
  const totalExpenses = dailySummary?.totalExpenses || 0
  const isToday = listDate === businessDate()
  const categoryLabel = (value: string) => {
    const key = `expenses.category.${value}`
    const text = t(key)
    return text === key ? (categories?.find((c) => c.value === value)?.label ?? value.replace('_', ' ')) : text
  }
  const time = (at: string) => new Date(at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })

  const listTitle = (
    <>
      {isToday
        ? t('expenses.list.today')
        : t('expenses.list.onDate').replace(
            '{date}',
            new Date(`${listDate}T00:00:00`).toLocaleDateString('id-ID', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            }),
          )}
      {': '}
      <span className="tabular-nums">{formatCurrency(totalExpenses)}</span>
      <span className="font-normal text-muted">
        {' '}
        · {t('expenses.list.items').replace('{n}', String(expenses.length))}
      </span>
    </>
  )

  const voidButton = (exp: ExpenseRow) =>
    canVoid && !exp.is_voided ? (
      <Button
        variant="outline"
        size="sm"
        onClick={() => setVoiding(exp)}
        iconLeft={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden />}
      >
        {t('expenses.void.button')}
      </Button>
    ) : null

  const description = (exp: ExpenseRow) => (
    <div className="min-w-0">
      <p className={`truncate text-sm font-semibold ${exp.is_voided ? 'text-muted line-through' : 'text-fg'}`}>
        {exp.description}
      </p>
      <p className="mt-0.5 text-xs text-muted">
        {exp.user?.name || '—'}
        {exp.receipt_url && (
          <>
            {' '}
            · <Paperclip className="-mt-0.5 inline h-3 w-3" aria-label={t('expenses.form.photo')} />
          </>
        )}
      </p>
    </div>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('sidebar.operations.expenses')}
        action={
          <Button
            variant="primary"
            size="sm"
            onClick={() => setShowForm(true)}
            disabled={outlets.length === 0}
            iconLeft={<Plus className="h-4 w-4" aria-hidden />}
          >
            {t('expenses.record')}
          </Button>
        }
      />

      {/* Outlet (only when there is more than one; a sole outlet is chosen by itself) and the day shown. */}
      <FilterRow>
        {outlets.length > 1 && (
          <FilterSelect
            value={selectedOutlet}
            onChange={setSelectedOutlet}
            placeholder={t('expenses.filter.chooseOutlet')}
            ariaLabel={t('expenses.form.outlet')}
            options={outlets.map((o) => ({ value: o.id, label: o.name }))}
            className="md:w-64"
          />
        )}
        <div className="md:w-48">
          <Input
            type="date"
            aria-label={t('expenses.filter.date')}
            value={listDate}
            max={businessDate()}
            onChange={(e) => setListDate(e.target.value || businessDate())}
            fullWidth
          />
        </div>
      </FilterRow>

      {!selectedOutlet ? (
        outlets.length > 1 && (
          <SectionCard>
            <EmptyState
              icon={<Receipt />}
              title={t('expenses.pickOutlet.title')}
              description={t('expenses.pickOutlet.body')}
            />
          </SectionCard>
        )
      ) : isError && !dailySummary ? (
        <SectionCard>
          <ErrorState onRetry={() => refetch()} />
        </SectionCard>
      ) : (
        <div className="grid gap-4 md:gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] lg:items-start">
          <DataTable
            rows={expenses}
            rowKey={(exp) => exp.id}
            loading={summaryLoading}
            title={listTitle}
            empty={
              <EmptyState
                icon={<Receipt />}
                title={t('expenses.empty.title')}
                description={t('expenses.empty.body')}
                action={
                  <Button variant="primary" size="sm" onClick={() => setShowForm(true)}>
                    {t('expenses.record')}
                  </Button>
                }
              />
            }
            columns={[
              {
                key: 'time',
                header: t('expenses.col.time'),
                cell: (exp) => time(exp.created_at),
                className: 'whitespace-nowrap text-xs text-muted',
              },
              {
                key: 'category',
                header: t('expenses.col.category'),
                cell: (exp) => (
                  <span className="inline-flex items-center gap-1.5 text-sm text-fg">
                    <CategoryIcon category={exp.category} className="h-4 w-4 text-muted" />
                    {categoryLabel(exp.category)}
                  </span>
                ),
              },
              { key: 'description', header: t('expenses.col.description'), cell: (exp) => description(exp) },
              {
                key: 'amount',
                header: t('expenses.col.amount'),
                align: 'right',
                cell: (exp) => `-${formatCurrency(Number(exp.amount))}`,
                className: 'whitespace-nowrap font-semibold tabular-nums text-danger',
              },
              ...(canVoid
                ? [
                    {
                      key: 'actions',
                      header: t('transactions.list.col.actions'),
                      align: 'right' as const,
                      cell: (exp: ExpenseRow) => voidButton(exp),
                    },
                  ]
                : []),
            ]}
            mobile={(exp) => (
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-soft text-muted">
                  <CategoryIcon category={exp.category} />
                </div>
                <div className="min-w-0 flex-1">
                  {description(exp)}
                  <p className="mt-0.5 text-xs text-muted">
                    {categoryLabel(exp.category)} · {time(exp.created_at)}
                  </p>
                </div>
                <div className="shrink-0 space-y-1 text-right">
                  <p className="text-sm font-semibold tabular-nums text-danger">
                    -{formatCurrency(Number(exp.amount))}
                  </p>
                  {voidButton(exp)}
                </div>
              </div>
            )}
          />

          {/* Category breakdown */}
          {dailySummary?.byCategory && dailySummary.byCategory.length > 0 && (
            <SectionCard title={t('expenses.breakdown')}>
              <div className="space-y-3">
                {dailySummary.byCategory.map((item: { category: string; total: number }) => {
                  const percentage = totalExpenses > 0 ? (item.total / totalExpenses) * 100 : 0
                  return (
                    <div key={item.category} className="flex items-center gap-3">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-soft text-muted">
                        <CategoryIcon category={item.category} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-muted">
                            {categoryLabel(item.category)}
                          </span>
                          <span className="text-xs font-bold tabular-nums text-fg">{formatCurrency(item.total)}</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
                          <div
                            className="h-full rounded-full bg-primary transition-all"
                            style={{ width: `${percentage}%` }}
                          />
                        </div>
                      </div>
                      <span className="w-10 text-right text-xs tabular-nums text-muted">{percentage.toFixed(0)}%</span>
                    </div>
                  )
                })}
              </div>
            </SectionCard>
          )}
        </div>
      )}

      {showForm && (
        <ExpenseFormModal
          outlets={outlets}
          outletId={selectedOutlet}
          date={listDate}
          categories={categories ? [...categories] : []}
          onClose={() => setShowForm(false)}
          onSaved={(date, outletId) => {
            setShowForm(false)
            setListDate(date)
            setSelectedOutlet(outletId)
          }}
        />
      )}

      {/* "Batalkan …" is itself the action, so the way back is "Kembali". */}
      <ConfirmModal
        isOpen={!!voiding}
        onClose={closeVoid}
        danger
        loading={voidMutation.isPending}
        onConfirm={() =>
          voiding && voidMutation.mutate({ expenseId: voiding.id, reason: voidReason.trim() || undefined })
        }
        title={t('expenses.void.title')}
        message={
          voiding
            ? t('expenses.void.body')
                .replace('{description}', voiding.description)
                .replace('{amount}', formatCurrency(Number(voiding.amount)))
            : undefined
        }
        confirmLabel={t('expenses.void.confirm')}
        cancelLabel={t('common.back')}
      >
        <Input
          label={t('expenses.void.reason')}
          value={voidReason}
          onChange={(e) => setVoidReason(e.target.value)}
          fullWidth
        />
      </ConfirmModal>
    </div>
  )
}
