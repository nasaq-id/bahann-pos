'use client'

import { useState } from 'react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { enterImpersonationDisplay } from '@/lib/impersonation/client'
import { friendlyError } from '@/lib/errors/friendlyError'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Button } from '@/components/ui/Button'
import { Banner } from '@/components/ui/Banner'

const REASON_PRESETS = [
  'impersonation.start.reason.ticket',
  'impersonation.start.reason.bug',
  'impersonation.start.reason.ownerRequest',
  'impersonation.start.reason.paymentIssue',
] as const

/** The page each role starts on, as after its own sign-in (src/app/login/page.tsx). */
const HOME_BY_ROLE: Record<string, string> = { admin: '/dashboard', manager: '/dashboard', user: '/pos/sales' }

interface ImpersonationStartModalProps {
  tenantId: string
  tenantName: string
  onClose: () => void
}

/**
 * Entry point for superadmin impersonation. A reason is mandatory: the project's
 * multi-tenant audit requires that platform access to tenant data is never silent.
 * The operator picks whose screen to see: the owner or an admin, a store manager, or a cashier. The server gives the
 * session exactly that person's role, permissions and outlets.
 */
export function ImpersonationStartModal({ tenantId, tenantName, onClose }: ImpersonationStartModalProps) {
  const { t } = useLanguage()
  const [reason, setReason] = useState('')
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const candidates = trpc.impersonation.candidates.useQuery({ tenantId }, { staleTime: 0 })
  const startMutation = trpc.impersonation.start.useMutation()

  const list = candidates.data ?? []
  const chosen = list.find((c) => c.userId === pickedId) ?? list[0]

  const roleLabel = (role: string, isOwner: boolean) =>
    isOwner ? t('impersonation.role.owner') : t(`impersonation.role.${role}`)

  const handleStart = async () => {
    const trimmed = reason.trim()
    if (trimmed.length < 3) {
      setError(t('impersonation.start.reasonRequired'))
      return
    }
    if (!chosen) {
      setError(t('impersonation.start.noCandidates'))
      return
    }

    setError(null)
    try {
      const result = await startMutation.mutateAsync({ tenantId, targetUserId: chosen.userId, reason: trimmed })

      // Display-only: authorization comes from the server session projection.
      enterImpersonationDisplay(
        { id: result.targetUserId, name: result.targetName, email: result.targetEmail, role: result.targetRole },
        result.impersonatorId,
      )

      // Full reload so every cached query from the platform view is discarded.
      window.location.href = HOME_BY_ROLE[result.targetRole] ?? '/dashboard'
    } catch (err) {
      setError(friendlyError(err, t('common.error')))
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('impersonation.start.title')}
      description={tenantName}
      size="md"
      testId="impersonation-start"
      footer={
        <ModalFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={handleStart} loading={startMutation.isPending} disabled={!chosen}>
            {t('impersonation.start.confirm')}
          </Button>
        </ModalFooter>
      }
    >
      <p className="mb-4 text-sm leading-relaxed text-muted">{t('impersonation.start.description')}</p>

      <p className="mb-1.5 text-sm font-semibold text-fg">{t('impersonation.start.asLabel')}</p>
      {candidates.isLoading ? (
        <p className="mb-4 text-sm text-muted">{t('common.loading')}</p>
      ) : list.length === 0 ? (
        <Banner tone="warning" className="mb-4">
          {t('impersonation.start.noCandidates')}
        </Banner>
      ) : (
        <div
          role="radiogroup"
          aria-label={t('impersonation.start.asLabel')}
          className="mb-4 max-h-56 space-y-1.5 overflow-y-auto"
        >
          {list.map((c) => {
            const active = chosen?.userId === c.userId
            return (
              <label
                key={c.userId}
                className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 transition-colors ${
                  active ? 'border-primary bg-primary/5' : 'border-border hover:bg-surface-muted'
                }`}
              >
                <input
                  type="radio"
                  name="impersonation-target"
                  checked={active}
                  onChange={() => setPickedId(c.userId)}
                  className="accent-primary"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-fg">{c.name}</span>
                  <span className="block truncate text-xs text-muted">
                    {c.email}
                    {c.outletName ? ` · ${c.outletName}` : ''}
                  </span>
                </span>
                <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold text-fg">
                  {roleLabel(c.role, c.isOwner)}
                </span>
              </label>
            )
          })}
        </div>
      )}

      {chosen && chosen.role !== 'admin' && (
        <Banner tone="info" className="mb-4">
          {t('impersonation.start.limitedNote')}
        </Banner>
      )}

      <label htmlFor="impersonation-reason" className="mb-1.5 block text-sm font-semibold text-fg">
        {t('impersonation.start.reasonLabel')}
      </label>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {REASON_PRESETS.map((preset) => {
          const label = t(preset)
          const active = reason === label
          return (
            <button
              key={preset}
              type="button"
              onClick={() => setReason(label)}
              className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                active ? 'bg-primary text-white' : 'bg-surface-muted text-fg hover:bg-border'
              }`}
            >
              {label}
            </button>
          )
        })}
      </div>
      <textarea
        id="impersonation-reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        rows={2}
        maxLength={500}
        placeholder={t('impersonation.start.reasonPlaceholder')}
        className="w-full resize-none rounded-lg border border-border bg-surface px-3 py-2 text-sm text-fg focus:border-primary focus:outline-none"
      />

      {error && (
        <Banner tone="danger" className="mt-3">
          {error}
        </Banner>
      )}
    </Modal>
  )
}
