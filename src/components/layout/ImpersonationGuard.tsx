'use client'

import { useEffect, useRef, useState } from 'react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { IMPERSONATION_ENDED_EVENT } from '@/lib/trpc/Provider'
import {
  displayUser,
  exitImpersonationDisplay,
  hasImpersonationDisplay,
  markImpersonationEnded,
  updateImpersonationDisplay,
} from '@/lib/impersonation/client'

const ORIGIN_KEY = 'impersonation_origin'

/**
 * Keeps the screen honest about impersonation. When the session this browser shows is over (its 60 minutes ran
 * out, it was ended from another tab, or the person was suspended), the store's name and data must not stay on
 * screen while the server already answers as the superadmin's own account. The server refuses store calls with
 * IMPERSONATION_ENDED from then on (src/server/trpc.ts); this leaves the store at once: it closes the session,
 * restores the superadmin's own identity and goes back to the platform's tenant list with a notice.
 *
 * It checks at the moment the session expires, every minute while impersonating, when the tab comes back into
 * view, whenever a call is refused that way, and when another tab leaves.
 */
export function ImpersonationGuard() {
  const { t } = useLanguage()
  const [leaving, setLeaving] = useState(false)
  const leavingRef = useRef(false)
  const [showing] = useState(() => hasImpersonationDisplay())
  const utils = trpc.useUtils()
  const endMutation = trpc.impersonation.end.useMutation()
  const { data } = trpc.impersonation.current.useQuery(undefined, {
    staleTime: 15_000,
    retry: false,
    refetchInterval: showing ? 60_000 : false,
    refetchOnWindowFocus: true,
  })

  const leave = async () => {
    if (leavingRef.current) return
    leavingRef.current = true
    setLeaving(true)
    try {
      await endMutation.mutateAsync()
    } catch {
      // The session is over on the server already; the cookie goes on the next sign-in or exit.
    }
    exitImpersonationDisplay()
    markImpersonationEnded()
    window.location.href = '/admin/tenants'
  }

  // The server says the session this screen shows is over.
  useEffect(() => {
    if (!data || data.impersonating) return
    if (data.ended || hasImpersonationDisplay()) void leave()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- leave is stable in effect: guarded by a ref
  }, [data])

  // The person behind the session changed on the server (a cashier promoted mid-session, a renamed account): show
  // them as they are now, and reload so the menu and pages follow the new role.
  useEffect(() => {
    if (!data?.impersonating || !hasImpersonationDisplay()) return
    const shown = displayUser()
    if (shown?.id === data.targetUserId && shown.role === data.targetRole && shown.name === data.targetName) return
    updateImpersonationDisplay({
      id: data.targetUserId,
      name: data.targetName,
      email: data.targetEmail,
      role: data.targetRole,
    })
    if (shown?.role !== data.targetRole) window.location.reload()
  }, [data])

  // Check again the moment the session's time is up, not up to a minute later.
  const expiresAtMs = data?.impersonating && data.expiresAt ? new Date(data.expiresAt).getTime() : null
  useEffect(() => {
    if (!expiresAtMs) return
    const wait = Math.max(0, expiresAtMs - Date.now()) + 1_000
    const timer = setTimeout(() => void utils.impersonation.current.invalidate(), Math.min(wait, 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [expiresAtMs, utils])

  // A store call was refused because the impersonation is over; or another tab of this browser left it.
  useEffect(() => {
    const onEnded = () => void leave()
    const onStorage = (event: StorageEvent) => {
      if (event.key === ORIGIN_KEY && event.newValue === null && showing) {
        leavingRef.current = true
        setLeaving(true)
        window.location.href = '/admin/tenants'
      }
    }
    window.addEventListener(IMPERSONATION_ENDED_EVENT, onEnded)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(IMPERSONATION_ENDED_EVENT, onEnded)
      window.removeEventListener('storage', onStorage)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- leave is guarded by a ref
  }, [showing])

  if (!leaving) return null

  // Covers the store's screen while leaving, so nothing on it can be clicked as if it were still the store's.
  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-bg/95 p-6 text-center"
    >
      <div className="max-w-sm">
        <p className="text-base font-semibold text-fg">{t('impersonation.ended.title')}</p>
        <p className="mt-1 text-sm text-muted">{t('impersonation.ended.leaving')}</p>
      </div>
    </div>
  )
}
