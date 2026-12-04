'use client'

import { useRef, useState } from 'react'
import { Banknote, Clock, Moon, Pencil, Plus, Receipt, Sunrise, X } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { offlineDb } from '@/lib/offline/database'
import { unsentOfflineWork } from '@/lib/offline/unsent'
import { formatCurrency, formatDateTime } from '@/lib/utils'
import { friendlyError } from '@/lib/errors/friendlyError'
import { hasPermission, PERMISSIONS } from '@/lib/rbac/permissions'
import { useSavedRole } from '@/lib/rbac/useSavedRole'

interface PendingShift {
  id: string
  submitted_at: string | null
  expected_cash: number | null
  actual_cash: number | null
  cashier_note: string | null
  cashier: { name: string | null } | null
}

/** Whether the role may mark cash differences as checked (shifts.approve: owners, admins and store managers). */
export const canReviewShifts = (role: string | null) => !!role && hasPermission(role, PERMISSIONS.SHIFT_APPROVE)

/** Closed shifts whose count did not match, not yet looked at by the owner (migration 076). */
export function usePendingShiftReviews(enabled: boolean) {
  return trpc.shifts.list.useQuery({ status: 'pending_approval', limit: 20 }, { enabled, staleTime: 60_000, retry: false })
}

interface ClosedShift {
  status: string
  expected_cash: number | null
  actual_cash: number | null
}

const rupiah = (text: string) => Math.max(0, Number(text.replace(/\D/g, '')) || 0)
/** Digits typed into a cash field, shown with thousands dots ("150.000"). */
const shown = (digits: string) => (digits === '' ? '' : Number(digits).toLocaleString('id-ID'))
/** Short labels for the store's one-tap opening amounts (migration 079); anything else is typed ("Jumlah lain"). */
const presetLabel = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toLocaleString('id-ID')}jt` : `${(n / 1_000).toLocaleString('id-ID')}rb`)

/**
 * Opening and closing the cashier's shift, from the top bar instead of a page of its own. Closing is a blind count,
 * as Toast and Square recommend: the cashier enters what is in the drawer before seeing what should be there, so the
 * count is not nudged towards the expected amount; the expected cash and any difference show once it is closed
 * (submit_shift, migration 076, always ends the shift and marks a difference for the owner, who checks it off below).
 */
export function ShiftModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useLanguage()
  const utils = trpc.useUtils()
  const [pickedOutlet, setPickedOutlet] = useState('')
  const [openingCash, setOpeningCash] = useState('')
  const [counted, setCounted] = useState('')
  const openingInput = useRef<HTMLInputElement>(null)
  // Editing the one-tap amounts: digits per box, null while not editing.
  const [presetDraft, setPresetDraft] = useState<string[] | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [closed, setClosed] = useState<ClosedShift | null>(null)

  const { data: outletsData } = trpc.outlets.getAll.useQuery(undefined, { enabled: open })
  const { data: myOpen } = trpc.shifts.myOpen.useQuery(undefined, { enabled: open })
  const outlets = outletsData?.outlets ?? []
  // The outlet picked, else the one with the cashier's open shift, else the only one there is.
  const outletId = pickedOutlet || myOpen?.[0]?.outlet_id || (outlets.length === 1 ? outlets[0].id : '')
  const { data: active, isLoading } = trpc.shifts.getActive.useQuery({ outletId }, { enabled: open && !!outletId })
  const canReview = canReviewShifts(useSavedRole())
  const { data: pending } = usePendingShiftReviews(open && canReview)
  const markChecked = trpc.shifts.approve.useMutation({ onSuccess: () => utils.shifts.list.invalidate() })
  const { data: presets = [] } = trpc.shifts.cashPresets.useQuery(undefined, { enabled: open, staleTime: 5 * 60_000 })
  const savePresets = trpc.shifts.setCashPresets.useMutation({
    onSuccess: () => { setPresetDraft(null); utils.shifts.cashPresets.invalidate() },
    onError: (err) => setError(friendlyError(err, t('shift.presetsFailed'))),
  })
  const draftValues = (presetDraft ?? []).map(rupiah).filter((n) => n >= 1_000)

  const refresh = () => Promise.all([utils.shifts.myOpen.invalidate(), utils.shifts.getActive.invalidate()])
  const openShift = trpc.shifts.open.useMutation()
  const submitShift = trpc.shifts.submit.useMutation()

  const close = () => {
    setClosed(null)
    setError('')
    setCounted('')
    setNote('')
    setOpeningCash('')
    onClose()
  }

  const handleOpen = async () => {
    setError('')
    try {
      await openShift.mutateAsync({ outletId, openingCash: rupiah(openingCash) })
      setOpeningCash('')
      await refresh()
    } catch (err) {
      setError(friendlyError(err, t('shift.openFailed')))
    }
  }

  const handleClose = async () => {
    if (!active) return
    setError('')
    // Sales taken offline belong to this shift's cash: they go to the server before it closes.
    const waiting = await unsentOfflineWork()
    if (waiting > 0) {
      setError(t('eod.offlineWaiting').replace('{n}', String(waiting)))
      return
    }
    try {
      const result = await submitShift.mutateAsync({ shiftId: active.id, actualCash: rupiah(counted), cashierNote: note.trim() || undefined })
      await offlineDb.wsShifts.delete(active.id).catch(() => undefined)
      setClosed(result as ClosedShift)
      await refresh()
    } catch (err) {
      setError(friendlyError(err, t('shift.closeFailed')))
    }
  }

  const difference = closed ? (closed.actual_cash ?? 0) - (closed.expected_cash ?? 0) : 0

  return (
    <Modal isOpen={open} onClose={close} title={closed ? t('shift.resultTitle') : t('shift.title')} size="md">
      <div className="space-y-4" data-testid="shift-modal">
        {closed ? (
          <>
            <dl className="divide-y divide-gray-100 rounded-xl border border-gray-200 text-sm dark:divide-gray-700 dark:border-gray-700">
              <div className="flex justify-between px-4 py-3"><dt className="text-gray-600 dark:text-gray-300">{t('shift.expected')}</dt><dd className="font-semibold text-gray-900 dark:text-white">{formatCurrency(closed.expected_cash ?? 0)}</dd></div>
              <div className="flex justify-between px-4 py-3"><dt className="text-gray-600 dark:text-gray-300">{t('shift.countedShort')}</dt><dd className="font-semibold text-gray-900 dark:text-white">{formatCurrency(closed.actual_cash ?? 0)}</dd></div>
              <div className={`flex justify-between px-4 py-3 font-bold ${difference === 0 ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>
                <dt>{t('shift.difference')}</dt><dd data-testid="shift-difference">{difference > 0 ? '+' : ''}{formatCurrency(difference)}</dd>
              </div>
            </dl>
            <p className="text-sm text-gray-700 dark:text-gray-300">
              {closed.status === 'closed' ? t('shift.closedExact') : t('shift.pendingApproval')}
            </p>
            <Button variant="primary" size="lg" fullWidth onClick={close}>{t('shift.done')}</Button>
          </>
        ) : (
          <>
            {outlets.length > 1 && (
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-gray-700 dark:text-gray-300">{t('shift.outlet')}</span>
                <select value={outletId} onChange={(e) => setPickedOutlet(e.target.value)}
                  className="w-full rounded-lg border-2 border-gray-200 bg-white px-3 py-2.5 text-sm font-medium text-gray-900 focus:border-[#0F5F56] focus:outline-none dark:border-gray-600 dark:bg-gray-800 dark:text-white">
                  <option value="">{t('shift.pickOutlet')}</option>
                  {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
              </label>
            )}

            {outletId && !isLoading && !active && (
              <>
                <p className="text-sm text-gray-700 dark:text-gray-300">{t('shift.noShift')}</p>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-gray-700 dark:text-gray-300">{t('shift.presets')}</span>
                  {canReview && !presetDraft && (
                    <button type="button" onClick={() => setPresetDraft(presets.map(String))} data-testid="shift-presets-edit"
                      className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-semibold text-[#0F5F56] hover:bg-[#0F5F56]/10">
                      <Pencil className="h-3.5 w-3.5" />{t('shift.presetsEdit')}
                    </button>
                  )}
                </div>
                {presetDraft ? (
                  <div className="space-y-2 rounded-xl border border-gray-200 p-3 dark:border-gray-700" data-testid="shift-presets-editor">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {presetDraft.map((digits, i) => (
                        <div key={i} className="relative">
                          <input inputMode="numeric" aria-label={`${t('shift.presets')} ${i + 1}`} value={shown(digits)}
                            onChange={(e) => setPresetDraft(presetDraft.map((d, j) => (j === i ? e.target.value.replace(/\D/g, '') : d)))}
                            className="h-10 w-full rounded-full border border-[#E4E6E7] bg-white pl-4 pr-9 text-sm font-semibold text-[#17201D] focus:border-[#0F5F56] focus:outline-none" />
                          <button type="button" aria-label={t('shift.presetsRemove')} disabled={presetDraft.length <= 1}
                            onClick={() => setPresetDraft(presetDraft.filter((_, j) => j !== i))}
                            className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100 disabled:opacity-40">
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      ))}
                      {presetDraft.length < 8 && (
                        <button type="button" onClick={() => setPresetDraft([...presetDraft, ''])}
                          className="inline-flex h-10 items-center justify-center gap-1 rounded-full border border-dashed border-[#B9BFB8] text-sm font-semibold text-[#2F3A35] hover:bg-[#F3F4F4]">
                          <Plus className="h-4 w-4" />{t('shift.presetsAdd')}
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-gray-600 dark:text-gray-400">{t('shift.presetsHint')}</p>
                    <div className="flex justify-end gap-2">
                      <Button variant="secondary" size="sm" onClick={() => setPresetDraft(null)}>{t('common.cancel')}</Button>
                      <Button variant="primary" size="sm" disabled={savePresets.isPending || draftValues.length === 0}
                        onClick={() => savePresets.mutate({ presets: draftValues })}>
                        {savePresets.isPending ? t('shift.presetsSaving') : t('shift.presetsSave')}
                      </Button>
                    </div>
                  </div>
                ) : (
                <div role="group" aria-label={t('shift.presets')} className="grid grid-cols-3 gap-2">
                  {presets.map((n) => {
                    const on = openingCash === String(n)
                    return (
                      <button key={n} type="button" aria-pressed={on} onClick={() => setOpeningCash(String(n))}
                        className={`h-10 rounded-full border text-sm font-semibold transition-colors ${on
                          ? 'border-[#0F5F56] bg-[#0F5F56] text-white'
                          : 'border-[#E4E6E7] bg-white text-[#2F3A35] hover:bg-[#F3F4F4]'}`}>
                        {presetLabel(n)}
                      </button>
                    )
                  })}
                  <button type="button" onClick={() => { setOpeningCash(''); openingInput.current?.focus() }}
                    className="h-10 rounded-full border border-dashed border-[#B9BFB8] bg-white text-sm font-semibold text-[#2F3A35] hover:bg-[#F3F4F4]">
                    {t('shift.custom')}
                  </button>
                </div>
                )}
                <Input ref={openingInput} label={t('shift.openingCash')} inputMode="numeric" value={shown(openingCash)}
                  onChange={(e) => setOpeningCash(e.target.value.replace(/\D/g, ''))} placeholder="0" fullWidth />
                <Button variant="primary" size="lg" fullWidth onClick={handleOpen} disabled={openShift.isPending}>
                  <Sunrise className="mr-1.5 inline h-4 w-4" />{openShift.isPending ? t('shift.opening') : t('shift.open')}
                </Button>
              </>
            )}

            {active && (
              <>
                <div className="grid grid-cols-3 gap-2 text-sm">
                  <div className="rounded-xl bg-gray-50 p-3 dark:bg-gray-700/40">
                    <p className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300"><Clock className="h-3.5 w-3.5" />{t('shift.openedAt')}</p>
                    <p className="mt-1 font-semibold text-gray-900 dark:text-white">{formatDateTime(active.opened_at)}</p>
                  </div>
                  <div className="rounded-xl bg-gray-50 p-3 dark:bg-gray-700/40">
                    <p className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300"><Banknote className="h-3.5 w-3.5" />{t('shift.openingCashShort')}</p>
                    <p className="mt-1 font-semibold text-gray-900 dark:text-white">{formatCurrency(active.opening_cash)}</p>
                  </div>
                  <div className="rounded-xl bg-gray-50 p-3 dark:bg-gray-700/40">
                    <p className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300"><Receipt className="h-3.5 w-3.5" />{t('shift.sales')}</p>
                    <p className="mt-1 font-semibold text-gray-900 dark:text-white">{active.transaction_count} <span className="text-xs font-medium text-gray-600 dark:text-gray-300">({active.cash_transaction_count} {t('shift.cashSales')})</span></p>
                  </div>
                </div>
                <p className="text-sm text-gray-700 dark:text-gray-300">{t('shift.closeHint')}</p>
                <Input label={t('shift.counted')} inputMode="numeric" value={shown(counted)}
                  onChange={(e) => setCounted(e.target.value.replace(/\D/g, ''))} placeholder="0" fullWidth />
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-gray-700 dark:text-gray-300">{t('shift.note')}</span>
                  <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('shift.notePlaceholder')}
                    className="w-full resize-none rounded-lg border-2 border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-900 placeholder-gray-500 focus:border-[#0F5F56] focus:outline-none dark:border-gray-600 dark:bg-gray-800 dark:text-white" />
                </label>
                <Button variant="primary" size="lg" fullWidth onClick={handleClose} disabled={submitShift.isPending || counted === ''}>
                  <Moon className="mr-1.5 inline h-4 w-4" />{submitShift.isPending ? t('shift.closing') : t('shift.close')}
                </Button>
              </>
            )}

            {canReview && (pending?.shifts.length ?? 0) > 0 && (
              <section className="space-y-2 border-t border-gray-200 pt-4 dark:border-gray-700" data-testid="shift-reviews">
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">{t('shift.review.title')}</h3>
                {(pending!.shifts as PendingShift[]).map((s) => {
                  const diff = (s.actual_cash ?? 0) - (s.expected_cash ?? 0)
                  return (
                    <div key={s.id} className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-900/20">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-semibold text-gray-900 dark:text-white">
                            {s.submitted_at ? formatDateTime(s.submitted_at) : '—'} · {t('shift.review.by')} {s.cashier?.name ?? '—'}
                          </p>
                          <p className="mt-0.5 text-gray-700 dark:text-gray-300">
                            {t('shift.expected')} {formatCurrency(s.expected_cash ?? 0)} · {t('shift.countedShort')} {formatCurrency(s.actual_cash ?? 0)}
                          </p>
                          {s.cashier_note && <p className="mt-0.5 italic text-gray-700 dark:text-gray-300">“{s.cashier_note}”</p>}
                        </div>
                        <p className={`shrink-0 font-bold ${diff < 0 ? 'text-red-700 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}>
                          {diff > 0 ? '+' : ''}{formatCurrency(diff)}
                        </p>
                      </div>
                      <Button variant="secondary" size="sm" className="mt-2" disabled={markChecked.isPending}
                        onClick={() => markChecked.mutate({ shiftId: s.id, action: 'approve' })}>
                        {markChecked.isPending ? t('shift.review.marking') : t('shift.review.mark')}
                      </Button>
                    </div>
                  )
                })}
              </section>
            )}

            {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">{error}</p>}
          </>
        )}
      </div>
    </Modal>
  )
}
