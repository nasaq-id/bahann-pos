'use client'

import { useState } from 'react'
import { SectionCard } from '@/components/ui/SectionCard'
import { Button } from '@/components/ui/Button'
import { Input, Textarea } from '@/components/ui/Input'
import { Banner } from '@/components/ui/Banner'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'

/** The store's service reminder interval and WhatsApp message (migration 080), on Pengaturan → Bengkel. */
export function ReminderSettings() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const { data } = trpc.workshop.reminders.settings.useQuery()
  const save = trpc.workshop.reminders.saveSettings.useMutation()
  // The form starts from the saved settings and keeps what is typed; null until something is changed.
  const [draft, setDraft] = useState<{ days: string; km: string; message: string } | null>(null)
  const [error, setError] = useState('')
  if (!data) return null
  const form = draft ?? { days: String(data.days), km: String(data.km), message: data.message ?? data.defaultMessage }
  const change = (patch: Partial<typeof form>) => setDraft({ ...form, ...patch })

  const submit = async () => {
    try {
      await save.mutateAsync({ days: Number(form.days), km: Number(form.km), message: form.message.trim() || null })
      await Promise.all([
        utils.workshop.reminders.settings.invalidate(),
        utils.workshop.reminders.list.invalidate(),
        utils.workshop.reminders.count.invalidate(),
      ])
      setDraft(null)
      setError('')
      showToast(t('reminders.settings.saved'), 'success')
    } catch (err) {
      setError(friendlyError(err, t('reminders.failed')))
    }
  }

  const days = Number(form.days)
  const km = Number(form.km)
  const valid = days >= 14 && days <= 365 && km >= 500 && km <= 20000

  return (
    <SectionCard title={t('reminders.settings.title')} description={t('reminders.settings.hint')}>
      <form
        className="space-y-3"
        data-testid="reminder-settings"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) submit()
        }}
      >
        {error && <Banner tone="danger">{error}</Banner>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label={t('reminders.settings.days')}
            inputMode="numeric"
            value={form.days}
            fullWidth
            onChange={(e) => change({ days: e.target.value.replace(/\D/g, '') })}
          />
          <Input
            label={t('reminders.settings.km')}
            inputMode="numeric"
            value={form.km}
            fullWidth
            onChange={(e) => change({ km: e.target.value.replace(/\D/g, '') })}
          />
        </div>
        <div>
          <Textarea
            label={t('reminders.settings.message')}
            rows={4}
            value={form.message}
            maxLength={1000}
            fullWidth
            onChange={(e) => change({ message: e.target.value })}
          />
          <p className="mt-1 text-xs text-muted">{t('reminders.settings.placeholders')}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => change({ message: data.defaultMessage })}>
            {t('reminders.settings.reset')}
          </Button>
          <Button type="submit" size="sm" disabled={!valid} loading={save.isPending}>
            {t('reminders.settings.save')}
          </Button>
        </div>
      </form>
    </SectionCard>
  )
}
