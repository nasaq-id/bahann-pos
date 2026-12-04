'use client'

import { useState } from 'react'
import { SectionCard } from '@/components/ui/SectionCard'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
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
  if (!data) return null
  const form = draft ?? { days: String(data.days), km: String(data.km), message: data.message ?? data.defaultMessage }
  const change = (patch: Partial<typeof form>) => setDraft({ ...form, ...patch })

  const submit = async () => {
    try {
      await save.mutateAsync({ days: Number(form.days), km: Number(form.km), message: form.message.trim() || null })
      await Promise.all([utils.workshop.reminders.settings.invalidate(), utils.workshop.reminders.list.invalidate(), utils.workshop.reminders.count.invalidate()])
      setDraft(null)
      showToast(t('reminders.settings.saved'), 'success')
    } catch (err) {
      showToast(friendlyError(err, t('reminders.failed')), 'error')
    }
  }

  const days = Number(form.days)
  const km = Number(form.km)
  const valid = days >= 14 && days <= 365 && km >= 500 && km <= 20000

  return (
    <SectionCard title={t('reminders.settings.title')}>
      <form className="space-y-3" data-testid="reminder-settings" onSubmit={(e) => { e.preventDefault(); if (valid) submit() }}>
        <p className="text-sm text-gray-700 dark:text-gray-300">{t('reminders.settings.hint')}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input label={t('reminders.settings.days')} inputMode="numeric" value={form.days} fullWidth
            onChange={(e) => change({ days: e.target.value.replace(/\D/g, '') })} />
          <Input label={t('reminders.settings.km')} inputMode="numeric" value={form.km} fullWidth
            onChange={(e) => change({ km: e.target.value.replace(/\D/g, '') })} />
        </div>
        <label className="block">
          <span className="mb-1.5 block text-mobile-sm font-semibold text-[#2F3A35] dark:text-gray-300">{t('reminders.settings.message')}</span>
          <textarea rows={4} value={form.message} maxLength={1000} onChange={(e) => change({ message: e.target.value })}
            className="w-full resize-y rounded-lg border border-[#E4E6E7] bg-white px-3 py-2.5 text-sm text-[#17201D] focus:border-[#0F5F56] focus:outline-none dark:border-gray-600 dark:bg-gray-800 dark:text-white" />
        </label>
        <p className="text-xs text-gray-600 dark:text-gray-400">{t('reminders.settings.placeholders')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => change({ message: data.defaultMessage })}>{t('reminders.settings.reset')}</Button>
          <Button type="submit" size="sm" disabled={!valid || save.isPending}>{t('reminders.settings.save')}</Button>
        </div>
      </form>
    </SectionCard>
  )
}
