'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { usePathname } from 'next/navigation'
import { Clock } from 'lucide-react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { canReviewShifts, ShiftModal, usePendingShiftReviews } from './ShiftModal'
import { useSavedRole } from '@/lib/rbac/useSavedRole'
import { shiftOpenDays } from '@/domain/shift/staleShift'

/**
 * The top bar's shift button, on every page and on phones too: a green dot while the user's shift is open. It opens
 * the shift modal; so does `?shift=open` on any page (where /eod and the setup guide's step now lead).
 */
export function ShiftButton() {
  const { t } = useLanguage()
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const { data: myOpen } = trpc.shifts.myOpen.useQuery(undefined, { staleTime: 60_000, retry: false })
  const shiftOpen = (myOpen?.length ?? 0) > 0
  // Left open from an earlier day: two days' cash in one drawer count.
  const staleDays = Math.max(0, ...(myOpen ?? []).map((s) => shiftOpenDays(s.opened_at)))
  // The opening-cash amounts are fetched ahead while no shift is open, so the modal shows them at once.
  trpc.shifts.cashPresets.useQuery(undefined, { enabled: !!myOpen && !shiftOpen, staleTime: 5 * 60_000, retry: false })
  // An owner also sees how many cash differences wait to be checked.
  const { data: pending } = usePendingShiftReviews(canReviewShifts(useSavedRole()))
  const toCheck = pending?.shifts.length ?? 0
  const label = [
    shiftOpen ? t('shift.buttonOpen') : t('shift.buttonClosed'),
    staleDays ? t('shift.staleShort').replace('{days}', String(staleDays)) : '',
    toCheck ? t('shift.review.count').replace('{n}', String(toCheck)) : '',
  ]
    .filter(Boolean)
    .join(' · ')

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('shift') !== 'open') return
    params.delete('shift')
    window.history.replaceState(null, '', `${pathname}${params.size ? `?${params}` : ''}`)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- opened by a link to the page, read once per page
    setOpen(true)
  }, [pathname])

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={label}
        aria-label={label}
        data-testid="shift-button"
        className={`relative inline-flex h-10 items-center gap-2 rounded-lg border px-2.5 text-sm font-medium transition-colors lg:px-3 ${
          open
            ? 'border-primary-hover bg-primary text-white'
            : 'border-border bg-white text-muted hover:bg-surface-soft hover:text-fg'
        }`}
      >
        <Clock className="h-5 w-5 lg:h-4 lg:w-4" />
        <span className="hidden lg:inline">{t('shift.button')}</span>
        {toCheck > 0 ? (
          <span
            aria-hidden="true"
            className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1 text-xs font-bold text-white"
          >
            {toCheck}
          </span>
        ) : staleDays > 0 ? (
          <span
            aria-hidden="true"
            className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1 text-xs font-bold text-white"
          >
            !
          </span>
        ) : (
          <span
            aria-hidden="true"
            className={`absolute -right-1 -top-1 h-3 w-3 rounded-full ring-2 ring-white ${shiftOpen ? 'bg-green-600' : 'bg-gray-400'}`}
          />
        )}
      </button>
      {/* Out of the header's stacking context, or the page would paint over the modal. */}
      {open && createPortal(<ShiftModal open onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}
