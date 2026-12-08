'use client'

import { use, useRef, useState } from 'react'
import { Bike, ChevronDown, Plus, Ticket } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input, Select, Textarea } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { ErrorState } from '@/components/ui/ErrorState'
import { CardSkeleton } from '@/components/ui/Skeletons'
import { useToast } from '@/components/ui/Toast'
import { StampProgress } from '@/components/workshop/StampProgress'
import { trpc } from '@/lib/trpc/client'
import { formatCurrency } from '@/lib/utils'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { workshopErrorMessage } from '@/lib/workshop/errors'
import { hasPermission, PERMISSIONS } from '@/lib/rbac/permissions'
import type { MemberVoucher, VoucherReward } from '@/domain/entities/Workshop'

export default function MemberDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const { t, language } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const detail = trpc.workshop.customers.detail.useQuery({ id })
  const { data: profile } = trpc.auth.getProfile.useQuery()
  const isAdmin = hasPermission(profile?.role ?? 'user', PERMISSIONS.SETTINGS_MANAGE)

  const update = trpc.workshop.customers.update.useMutation()
  const enroll = trpc.workshop.customers.enroll.useMutation()
  const saveVehicle = trpc.workshop.vehicles.save.useMutation()
  const issueVoucher = trpc.workshop.loyalty.issueVoucher.useMutation()
  const voidVoucher = trpc.workshop.loyalty.voidVoucher.useMutation()
  const reminderOptOut = trpc.workshop.reminders.setOptOut.useMutation()

  const [draft, setDraft] = useState<{ name: string; phone: string; notes: string } | null>(null)
  const [vehicleForm, setVehicleForm] = useState<{ plate: string; brand: string; model: string } | null>(null)
  const [openVehicle, setOpenVehicle] = useState<string | null>(null)
  const [issueOpen, setIssueOpen] = useState(false)
  const [issueForm, setIssueForm] = useState({
    type: 'free_service' as VoucherReward['type'],
    value: '',
    cap: '',
    days: '30',
  })
  const [voidTarget, setVoidTarget] = useState<MemberVoucher | null>(null)
  const [voidReason, setVoidReason] = useState('')
  // A failed save inside a form or dialog is shown there, not as a toast.
  const [formError, setFormError] = useState<{ at: 'profile' | 'vehicle' | 'issue' | 'void'; message: string } | null>(
    null,
  )
  const vehiclesRef = useRef<HTMLDivElement>(null)
  // Read the clock once: render must be pure (React Compiler).
  const [now] = useState(() => Date.now())

  const refresh = () => utils.workshop.customers.detail.invalidate({ id })
  const run = async (fn: () => Promise<unknown>, ok?: string, at?: NonNullable<typeof formError>['at']) => {
    setFormError(null)
    try {
      await fn()
      await refresh()
      if (ok) showToast(ok, 'success')
      return true
    } catch (err) {
      const message = workshopErrorMessage(err, language)
      if (at) setFormError({ at, message })
      else showToast(message, 'error')
      return false
    }
  }
  const errorAt = (at: NonNullable<typeof formError>['at']) =>
    formError?.at === at ? <Banner tone="danger">{formError.message}</Banner> : null

  if (detail.error) {
    return (
      <div className="rounded-xl border border-border bg-white">
        <ErrorState description={workshopErrorMessage(detail.error, language)} onRetry={() => detail.refetch()} />
      </div>
    )
  }
  if (!detail.data) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label={t('common.loading')}>
        <div className="h-8 w-56 animate-pulse rounded-lg bg-surface-muted" />
        <CardSkeleton />
        <CardSkeleton />
      </div>
    )
  }

  const { customer, vehicles, stampCard, vouchers } = detail.data
  const form = draft ?? { name: customer.name, phone: customer.phone ?? '', notes: customer.notes ?? '' }
  const date = (iso: string) =>
    new Date(iso).toLocaleDateString(language === 'en' ? 'en-GB' : 'id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })
  const cap = (value: number | null | undefined) =>
    value ? ` (${t('workshop.voucher.max').replace('{amount}', formatCurrency(value))})` : ''
  const describe = (r: VoucherReward) =>
    r.type === 'free_service'
      ? t('workshop.voucher.freeService') + cap(r.maxValue)
      : r.type === 'fixed'
        ? `-${formatCurrency(r.amount)}`
        : `-${r.percent}%` + cap(r.maxValue)
  const voucherState = (v: MemberVoucher) =>
    v.status === 'redeemed'
      ? t('workshop.voucher.redeemed')
      : v.status === 'void'
        ? t('workshop.voucher.void')
        : v.expiresAt && new Date(v.expiresAt).getTime() < now
          ? t('workshop.voucher.expired')
          : t('workshop.voucher.usable')

  const addVehicle = () => {
    setFormError(null)
    setVehicleForm(vehicleForm ?? { plate: '', brand: '', model: '' })
    vehiclesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const submitIssue = async () => {
    const n = Number(issueForm.value.replace(/\D/g, '') || '0')
    const maxValue = issueForm.cap.trim() ? Number(issueForm.cap.replace(/\D/g, '')) : null
    const reward: VoucherReward =
      issueForm.type === 'fixed'
        ? { type: 'fixed', amount: n }
        : issueForm.type === 'percent'
          ? { type: 'percent', percent: n, maxValue }
          : { type: 'free_service', maxValue }
    const days = issueForm.days.trim() ? Number(issueForm.days.replace(/\D/g, '')) : null
    if (
      await run(
        () => issueVoucher.mutateAsync({ customerId: customer.id, reward, validDays: days }),
        t('workshop.voucher.issued'),
        'issue',
      )
    )
      setIssueOpen(false)
  }

  const memberLine = customer.isMember ? (
    <>
      <span className="font-semibold text-primary">
        {t('workshop.member')} {customer.memberCode}
      </span>
      {customer.joinedAt && (
        <span>
          {' '}
          · {t('workshop.members.since')} {date(customer.joinedAt)}
        </span>
      )}
    </>
  ) : (
    t('workshop.members.notMember')
  )

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={customer.name}
        subtitle={memberLine}
        action={
          <>
            <Button onClick={addVehicle} iconLeft={<Plus className="h-4 w-4" aria-hidden />}>
              {t('workshop.members.addVehicle')}
            </Button>
            {!customer.isMember && (
              <Button
                variant="outline"
                loading={enroll.isPending}
                onClick={() => run(() => enroll.mutateAsync({ id: customer.id }), t('workshop.members.enrolled'))}
              >
                {t('workshop.members.enroll')}
              </Button>
            )}
          </>
        }
      />

      {/* Service reminders by WhatsApp (migration 080): on unless the customer asked not to get them. */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-white px-4 py-3 text-sm"
        data-testid="reminder-optout"
      >
        <span className="text-fg">
          {customer.serviceRemindersOff ? t('reminders.member.off') : t('reminders.member.on')}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={reminderOptOut.isPending}
          onClick={() =>
            run(
              async () => {
                await reminderOptOut.mutateAsync({ customerId: customer.id, off: !customer.serviceRemindersOff })
                await utils.workshop.reminders.list.invalidate()
              },
              customer.serviceRemindersOff ? t('reminders.member.turnedOn') : t('reminders.member.turnedOff'),
            )
          }
        >
          {customer.serviceRemindersOff ? t('reminders.member.turnOn') : t('reminders.member.turnOff')}
        </Button>
      </div>

      <SectionCard title={t('workshop.members.profile')}>
        <div className="space-y-3">
          {errorAt('profile')}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label={t('workshop.name')}
              value={form.name}
              onChange={(e) => setDraft({ ...form, name: e.target.value })}
              fullWidth
            />
            <Input
              label={t('workshop.phone')}
              value={form.phone}
              inputMode="tel"
              onChange={(e) => setDraft({ ...form, phone: e.target.value })}
              fullWidth
            />
          </div>
          <Textarea
            label={t('workshop.members.notes')}
            value={form.notes}
            onChange={(e) => setDraft({ ...form, notes: e.target.value })}
            fullWidth
          />
          {draft && (
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setDraft(null)
                  setFormError(null)
                }}
              >
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                disabled={!form.name.trim()}
                loading={update.isPending}
                onClick={async () => {
                  if (
                    await run(
                      () =>
                        update.mutateAsync({
                          id: customer.id,
                          name: form.name,
                          phone: form.phone || null,
                          notes: form.notes || null,
                        }),
                      t('workshop.note.saved'),
                      'profile',
                    )
                  )
                    setDraft(null)
                }}
              >
                {t('common.save')}
              </Button>
            </div>
          )}
        </div>
      </SectionCard>

      {(customer.isMember || stampCard?.programActive) && (
        <SectionCard
          title={t('workshop.members.col.loyalty')}
          action={
            customer.isMember && isAdmin ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setFormError(null)
                  setIssueOpen(true)
                }}
                iconLeft={<Plus className="h-4 w-4" aria-hidden />}
              >
                {t('workshop.voucher.issue')}
              </Button>
            ) : undefined
          }
        >
          {stampCard && (
            <div className="mb-3">
              <StampProgress card={stampCard} />
            </div>
          )}
          {customer.isMember && (
            <>
              {vouchers.length === 0 && <p className="text-sm text-muted">{t('workshop.members.noVouchers')}</p>}
              <div className="divide-y divide-border">
                {vouchers.map((v) => (
                  <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <div>
                      <p className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                        <Ticket className="h-4 w-4 text-primary" aria-hidden /> {v.code}
                      </p>
                      <p className="text-xs text-muted">
                        {describe(v.reward)} · {voucherState(v)}
                        {v.expiresAt && v.status === 'issued'
                          ? ` · ${t('workshop.voucher.until')} ${date(v.expiresAt)}`
                          : ''}
                      </p>
                    </div>
                    {isAdmin && v.status === 'issued' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setFormError(null)
                          setVoidTarget(v)
                          setVoidReason('')
                        }}
                      >
                        {t('workshop.voucher.voidAction')}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </SectionCard>
      )}

      <div ref={vehiclesRef} className="scroll-mt-4">
        <SectionCard title={t('workshop.members.vehicles')}>
          <div className="divide-y divide-border">
            {vehicles.map((v) => (
              <div key={v.id} className="py-1">
                <button
                  type="button"
                  aria-expanded={openVehicle === v.id}
                  onClick={() => setOpenVehicle(openVehicle === v.id ? null : v.id)}
                  className="flex min-h-11 w-full items-center justify-between gap-2 text-left"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Bike className="h-4 w-4 shrink-0 text-muted" aria-hidden />
                    <span className="font-bold tracking-wider text-fg">{v.plateNumber}</span>
                    <span className="truncate text-sm text-muted">{[v.brand, v.model].filter(Boolean).join(' ')}</span>
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-muted transition-transform ${openVehicle === v.id ? 'rotate-180' : ''}`}
                    aria-hidden
                  />
                </button>
                {openVehicle === v.id && <ServiceHistory vehicleId={v.id} />}
              </div>
            ))}
          </div>
          {vehicles.length === 0 && !vehicleForm && (
            <p className="text-sm text-muted">{t('workshop.members.noVehicles')}</p>
          )}
          {vehicleForm && (
            <form
              className="mt-3 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault()
                if (
                  await run(
                    () =>
                      saveVehicle.mutateAsync({
                        plate: vehicleForm.plate,
                        brand: vehicleForm.brand || null,
                        model: vehicleForm.model || null,
                        customerId: customer.id,
                      }),
                    undefined,
                    'vehicle',
                  )
                )
                  setVehicleForm(null)
              }}
            >
              {errorAt('vehicle')}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Input
                  label={t('workshop.plate')}
                  value={vehicleForm.plate}
                  onChange={(e) => setVehicleForm({ ...vehicleForm, plate: e.target.value.toUpperCase() })}
                  placeholder="B 1234 XYZ"
                  autoFocus
                  fullWidth
                />
                <Input
                  label={t('workshop.brand')}
                  value={vehicleForm.brand}
                  onChange={(e) => setVehicleForm({ ...vehicleForm, brand: e.target.value })}
                  fullWidth
                />
                <Input
                  label={t('workshop.model')}
                  value={vehicleForm.model}
                  onChange={(e) => setVehicleForm({ ...vehicleForm, model: e.target.value })}
                  fullWidth
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setVehicleForm(null)
                    setFormError(null)
                  }}
                >
                  {t('common.cancel')}
                </Button>
                <Button type="submit" size="sm" disabled={!vehicleForm.plate.trim()} loading={saveVehicle.isPending}>
                  {t('common.save')}
                </Button>
              </div>
            </form>
          )}
        </SectionCard>
      </div>

      <Modal
        isOpen={issueOpen}
        onClose={() => setIssueOpen(false)}
        title={t('workshop.voucher.issue')}
        size="sm"
        footer={
          <ModalFooter>
            <Button variant="outline" onClick={() => setIssueOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={submitIssue} loading={issueVoucher.isPending}>
              {t('workshop.voucher.issue')}
            </Button>
          </ModalFooter>
        }
      >
        <div className="space-y-3">
          {errorAt('issue')}
          <Select
            label={t('workshop.loyalty.rewardType')}
            value={issueForm.type}
            onChange={(e) => setIssueForm({ ...issueForm, type: e.target.value as VoucherReward['type'] })}
            options={[
              { value: 'free_service', label: t('workshop.loyalty.rewardFreeService') },
              { value: 'fixed', label: t('workshop.loyalty.rewardFixed') },
              { value: 'percent', label: t('workshop.loyalty.rewardPercent') },
            ]}
            fullWidth
          />
          {issueForm.type !== 'free_service' && (
            <Input
              label={issueForm.type === 'fixed' ? t('workshop.loyalty.amount') : t('workshop.loyalty.percent')}
              value={issueForm.value}
              inputMode="numeric"
              onChange={(e) => setIssueForm({ ...issueForm, value: e.target.value })}
              fullWidth
            />
          )}
          {issueForm.type !== 'fixed' && (
            <Input
              label={t('workshop.loyalty.maxValue')}
              value={issueForm.cap}
              inputMode="numeric"
              placeholder={t('workshop.loyalty.noCap')}
              onChange={(e) => setIssueForm({ ...issueForm, cap: e.target.value })}
              fullWidth
            />
          )}
          <Input
            label={t('workshop.loyalty.validDays')}
            value={issueForm.days}
            inputMode="numeric"
            placeholder={t('workshop.loyalty.neverExpires')}
            onChange={(e) => setIssueForm({ ...issueForm, days: e.target.value })}
            fullWidth
          />
        </div>
      </Modal>

      <Modal
        isOpen={!!voidTarget}
        onClose={() => setVoidTarget(null)}
        title={t('workshop.voucher.voidTitle')}
        size="sm"
        footer={
          <ModalFooter>
            <Button variant="outline" onClick={() => setVoidTarget(null)}>
              {t('common.back')}
            </Button>
            <Button
              variant="danger"
              disabled={!voidReason.trim()}
              loading={voidVoucher.isPending}
              onClick={async () => {
                if (
                  voidTarget &&
                  (await run(
                    () => voidVoucher.mutateAsync({ id: voidTarget.id, reason: voidReason }),
                    t('workshop.voucher.voided'),
                    'void',
                  ))
                )
                  setVoidTarget(null)
              }}
            >
              {t('workshop.voucher.voidAction')}
            </Button>
          </ModalFooter>
        }
      >
        <div className="space-y-3">
          {errorAt('void')}
          <p className="text-sm text-muted">
            {voidTarget?.code} · {t('workshop.voucher.voidBody')}
          </p>
          <Textarea
            label={t('workshop.note.cancelReason')}
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            fullWidth
          />
        </div>
      </Modal>
    </div>
  )
}

/** Paid notes for one motor, newest first. */
function ServiceHistory({ vehicleId }: { vehicleId: string }) {
  const { t, language } = useLanguage()
  const history = trpc.workshop.vehicles.history.useQuery({ vehicleId })
  if (history.isLoading)
    return <div className="mb-2 ml-6 h-14 animate-pulse rounded-xl bg-surface-soft" aria-label={t('common.loading')} />
  if (!history.data?.length) return <p className="py-2 pl-6 text-xs text-muted">{t('workshop.members.noHistory')}</p>
  return (
    <div className="space-y-2 py-2 pl-6">
      {history.data.map((s) => {
        // What was actually paid; list prices may have changed since.
        const total = s.paidTotal ?? s.items.reduce((sum, i) => sum + (i.unitPrice ?? i.listPrice) * i.quantity, 0)
        return (
          <div key={s.id} className="rounded-xl bg-surface-soft px-3 py-2 text-xs text-fg">
            <div className="flex justify-between gap-2 font-semibold">
              <span>
                {new Date(s.closedAt ?? s.openedAt).toLocaleDateString(language === 'en' ? 'en-GB' : 'id-ID', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}
              </span>
              <span className="tabular-nums">{formatCurrency(total)}</span>
            </div>
            <p className="text-muted">
              {[s.mechanic?.name, s.odometerKm != null ? `${s.odometerKm.toLocaleString('id-ID')} km` : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <p>{s.items.map((i) => `${i.productName}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', ')}</p>
            {s.afterSale && s.afterSale.returned.length > 0 && (
              <p className="text-warning">
                {t('workshop.members.returned')}:{' '}
                {s.afterSale.returned.map((i) => `${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', ')}
              </p>
            )}
            {s.afterSale && s.afterSale.replacements.length > 0 && (
              <p className="text-primary">
                {t('workshop.members.replacedBy')}:{' '}
                {s.afterSale.replacements.map((i) => `${i.name}${i.quantity > 1 ? ` ×${i.quantity}` : ''}`).join(', ')}
              </p>
            )}
            {s.complaint && <p className="italic text-muted">{s.complaint}</p>}
          </div>
        )
      })}
    </div>
  )
}
