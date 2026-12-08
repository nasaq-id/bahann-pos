'use client'

import { useState } from 'react'
import { MessageCircle, Plus, Send, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { SectionCard } from '@/components/ui/SectionCard'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'
import { formatWaNumber } from '@/lib/business/whatsappText'
import { formatDateTime } from '@/lib/utils'

const STATUS_CLASS: Record<string, string> = {
  sent: 'bg-success-bg text-success',
  pending: 'bg-warning-bg text-warning',
  sending: 'bg-warning-bg text-warning',
  failed: 'bg-danger-bg text-danger',
}

interface Form {
  numbers: string[]
  corrections: boolean
  receipts: boolean
}

/**
 * WhatsApp messages from the store (migration 073): the owner's numbers for voids, refunds and exchanges, the
 * customer's receipt, a test message, and the last messages sent. Owner and admin only.
 */
export function WhatsAppSettingsCard() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const { data: settings } = trpc.whatsapp.settings.useQuery()
  const { data: recent } = trpc.whatsapp.recent.useQuery(undefined, { refetchInterval: 30_000 })
  const [draft, setDraft] = useState<Form | null>(null)

  const saved: string[] = settings?.ownerNumbers ?? []
  const form: Form = draft ?? {
    numbers: saved.length
      ? saved.map(formatWaNumber)
      : settings?.suggestedNumber
        ? [formatWaNumber(settings.suggestedNumber)]
        : [''],
    corrections: settings?.notifyCorrections ?? false,
    receipts: settings?.sendReceipts ?? false,
  }
  const edit = (patch: Partial<Form>) => setDraft({ ...form, ...patch })
  // The account's own number, offered when no number is saved yet, is not saved until the owner presses Save.
  const suggested = !draft && saved.length === 0 && !!settings?.suggestedNumber
  const dirty = !!draft || suggested

  const errorText = (err: unknown) => {
    const code = (err as { message?: string })?.message
    if (code === 'WA_NUMBER') return t('settings.whatsapp.badNumber')
    if (code === 'WA_NO_NUMBER') return t('settings.whatsapp.noNumber')
    if (code === 'WA_NOT_CONNECTED') return t('settings.whatsapp.notConnected')
    return friendlyError(err)
  }
  const save = trpc.whatsapp.save.useMutation({
    onSuccess: async () => {
      setDraft(null)
      await utils.whatsapp.settings.invalidate()
      showToast(t('settings.whatsapp.saved'), 'success')
    },
    onError: (err) => showToast(errorText(err), 'error'),
  })
  const test = trpc.whatsapp.sendTest.useMutation({
    onSuccess: async (r) => {
      await utils.whatsapp.recent.invalidate()
      showToast(
        r.sent > 0 ? t('settings.whatsapp.testSent') : t('settings.whatsapp.testFailed'),
        r.sent > 0 ? 'success' : 'error',
      )
    },
    onError: (err) => showToast(errorText(err), 'error'),
  })

  const kindLabel = (kind: string, action: string | null) =>
    kind === 'correction' ? t(`settings.whatsapp.kind.${action ?? 'void'}`) : t(`settings.whatsapp.kind.${kind}`)

  return (
    <SectionCard
      title={t('settings.whatsapp.title')}
      description={
        settings?.configured ? t('settings.whatsapp.connectedBody') : t('settings.whatsapp.notConnectedBody')
      }
      action={
        settings && (
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${settings.configured ? 'bg-success-bg text-success' : 'bg-surface-soft text-muted'}`}
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden />
            {settings.configured ? t('settings.whatsapp.connected') : t('settings.whatsapp.notConnectedBadge')}
          </span>
        )
      }
    >
      <div className="space-y-5">
        <div>
          <p className="mb-2 text-sm font-semibold text-fg">{t('settings.whatsapp.ownerNumbers')}</p>
          <div className="space-y-2">
            {form.numbers.map((n, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  aria-label={`${t('settings.whatsapp.ownerNumbers')} ${i + 1}`}
                  inputMode="tel"
                  placeholder="0812-3456-7890"
                  value={n}
                  onChange={(e) => edit({ numbers: form.numbers.map((x, j) => (j === i ? e.target.value : x)) })}
                  fullWidth
                />
                {form.numbers.length > 1 && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('settings.whatsapp.removeNumber')}
                    onClick={() => edit({ numbers: form.numbers.filter((_, j) => j !== i) })}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </Button>
                )}
              </div>
            ))}
          </div>
          {suggested && <p className="mt-1.5 text-xs text-muted">{t('settings.whatsapp.suggested')}</p>}
          {form.numbers.length < 3 && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2 -ml-3"
              onClick={() => edit({ numbers: [...form.numbers, ''] })}
              iconLeft={<Plus className="h-4 w-4" aria-hidden />}
            >
              {t('settings.whatsapp.addNumber')}
            </Button>
          )}
        </div>

        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-primary"
            checked={form.corrections}
            onChange={(e) => edit({ corrections: e.target.checked })}
          />
          <span>
            <span className="block text-sm font-semibold text-fg">{t('settings.whatsapp.corrections')}</span>
            <span className="block text-xs text-muted">{t('settings.whatsapp.correctionsBody')}</span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-primary"
            checked={form.receipts}
            onChange={(e) => edit({ receipts: e.target.checked })}
          />
          <span>
            <span className="block text-sm font-semibold text-fg">{t('settings.whatsapp.receipts')}</span>
            <span className="block text-xs text-muted">{t('settings.whatsapp.receiptsBody')}</span>
          </span>
        </label>

        {recent && recent.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-semibold text-fg">{t('settings.whatsapp.recent')}</p>
            <ul className="divide-y divide-border rounded-xl border border-border text-xs">
              {recent.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
                  <span className="text-fg">
                    <span className="font-semibold">{kindLabel(m.kind, m.action)}</span>
                    {m.saleNumber && <span className="font-mono"> · {m.saleNumber}</span>}
                    <span className="text-muted">
                      {' '}
                      · {formatWaNumber(m.to)} · {formatDateTime(m.createdAt)}
                    </span>
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_CLASS[m.status] ?? ''}`}
                    title={m.error ?? undefined}
                  >
                    {t(`settings.whatsapp.status.${m.status}`)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* The test first, the save last: the card's one primary sits bottom right */}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!settings?.configured || dirty || test.isPending}
            loading={test.isPending}
            onClick={() => test.mutate()}
            iconLeft={<Send className="h-4 w-4" aria-hidden />}
          >
            {t('settings.whatsapp.test')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!settings || !dirty || save.isPending}
            loading={save.isPending}
            onClick={() =>
              save.mutate({
                ownerNumbers: form.numbers,
                notifyCorrections: form.corrections,
                sendReceipts: form.receipts,
              })
            }
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </SectionCard>
  )
}
