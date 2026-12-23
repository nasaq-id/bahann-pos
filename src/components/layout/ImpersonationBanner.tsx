'use client'

import { useEffect, useState } from 'react'
import { ShieldAlert, LogOut } from 'lucide-react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { exitImpersonationDisplay } from '@/lib/impersonation/client'
import { ConfirmModal } from '@/components/ui/ConfirmModal'

/** From this many minutes left the banner turns red, so the operator wraps up before the session ends. */
const WARN_MINUTES = 5

/**
 * Persistent reminder that the platform operator is acting as a tenant: whose screen (owner, store manager or
 * cashier), how long is left, and the way out. Rendered above the app chrome so it can never be scrolled away.
 * When the time runs out, ImpersonationGuard leaves the store by itself.
 */
export function ImpersonationBanner() {
  const { t } = useLanguage()
  const { data } = trpc.impersonation.current.useQuery(undefined, { staleTime: 15_000 })
  const endMutation = trpc.impersonation.end.useMutation()
  const [unsent, setUnsent] = useState<number | null>(null)
  const [checking, setChecking] = useState(false)

  const expiresAtMs = data?.impersonating && data.expiresAt ? new Date(data.expiresAt).getTime() : null

  // Recompute the remaining time on a timer rather than setting state inside the
  // effect body, which React Compiler flags.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!expiresAtMs) return
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [expiresAtMs])

  if (!data?.impersonating) return null

  const minutesLeft = expiresAtMs ? Math.max(0, Math.ceil((expiresAtMs - now) / 60000)) : null
  const warn = minutesLeft !== null && minutesLeft <= WARN_MINUTES
  const roleLabel = t(`impersonation.role.${data.targetRole}`)

  const exit = async () => {
    try {
      await endMutation.mutateAsync()
    } catch {
      // Exiting must always work, even offline: the server session expires on its
      // own and the cookie is cleared on the next request.
    }
    exitImpersonationDisplay()
    // Full reload so cached queries from the impersonated tenant are discarded and
    // the session is re-derived from the JWT.
    window.location.href = '/admin/tenants'
  }

  // Sales or service-note changes made offline as this person are sent first: after leaving they wait for this
  // person, never go out as the superadmin.
  const handleExit = async () => {
    setChecking(true)
    let waiting = 0
    try {
      const { unsentOfflineWork } = await import('@/lib/offline/unsent')
      waiting = await unsentOfflineWork()
    } catch {
      waiting = 0
    }
    setChecking(false)
    if (waiting > 0) {
      setUnsent(waiting)
      return
    }
    await exit()
  }

  return (
    <>
      <div
        role="status"
        data-testid="impersonation-banner"
        className={`mb-4 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 ${
          warn ? 'border-danger-border bg-danger-bg' : 'border-warning-border bg-warning-bg'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert className={`h-4 w-4 shrink-0 animate-pulse ${warn ? 'text-danger-fg' : 'text-warning-fg'}`} />
          <span
            className={`truncate text-xs font-bold uppercase tracking-wider ${warn ? 'text-danger-fg' : 'text-warning-fg'}`}
          >
            {t('impersonation.banner.label')}
            {': '}
            <span className="font-extrabold">{data.tenantName}</span>
            <span className="font-normal normal-case tracking-normal opacity-80">
              {' '}
              ({t('impersonation.banner.as')} {roleLabel} · {data.targetName})
            </span>
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span className={`text-xs font-medium ${warn ? 'text-danger-fg' : 'text-warning-fg'}`}>
            <span className="hidden sm:inline">{t('impersonation.banner.note')} · </span>
            {minutesLeft !== null && `${minutesLeft} ${t('impersonation.banner.minutesShort')}`}
          </span>
          <button
            type="button"
            onClick={handleExit}
            disabled={endMutation.isPending || checking}
            className="flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full bg-primary px-3 py-1 text-xs font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <LogOut className="h-3.5 w-3.5" />
            {checking ? t('impersonation.banner.sending') : t('impersonation.banner.exit')}
          </button>
        </div>
      </div>

      <ConfirmModal
        isOpen={unsent !== null}
        onClose={() => setUnsent(null)}
        onConfirm={() => void exit()}
        title={t('impersonation.unsent.title')}
        message={t('impersonation.unsent.message')
          .replace('{count}', String(unsent ?? 0))
          .replace('{name}', data.targetName)}
        confirmLabel={t('impersonation.unsent.confirm')}
        cancelLabel={t('impersonation.unsent.stay')}
        danger
      />
    </>
  )
}
