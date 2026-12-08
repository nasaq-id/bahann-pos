'use client'

import { useState } from 'react'
import { Plus } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { workshopErrorMessage } from '@/lib/workshop/errors'
import { StampProgramSettings } from '@/components/workshop/StampProgramSettings'
import { ReminderSettings } from '@/components/workshop/ReminderSettings'

export default function WorkshopSettingsPage() {
  const { t, language } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()
  const mechanics = trpc.workshop.mechanics.list.useQuery({ includeInactive: true })
  const save = trpc.workshop.mechanics.save.useMutation()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')

  const run = async (input: { id?: string; name: string; phone?: string | null; isActive: boolean }) => {
    try {
      await save.mutateAsync(input)
      await utils.workshop.mechanics.list.invalidate()
      return true
    } catch (err) {
      showToast(workshopErrorMessage(err, language), 'error')
      return false
    }
  }

  const add = async () => {
    if (await run({ name, phone: phone || null, isActive: true })) {
      setName('')
      setPhone('')
      showToast(t('workshop.settings.mechanicAdded'), 'success')
    }
  }

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('workshop.settings.title')} subtitle={t('workshop.settings.subtitle')} />

      <StampProgramSettings />

      <ReminderSettings />

      <SectionCard title={t('workshop.settings.mechanics')}>
        <form
          className="mb-4 grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault()
            add()
          }}
        >
          <Input label={t('workshop.name')} value={name} onChange={(e) => setName(e.target.value)} fullWidth />
          <Input
            label={t('workshop.phone')}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            fullWidth
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!name.trim()}
            loading={save.isPending}
            iconLeft={<Plus className="h-4 w-4" aria-hidden />}
          >
            {t('common.add')}
          </Button>
        </form>

        {mechanics.data?.length === 0 && <p className="text-sm text-muted">{t('workshop.settings.noMechanics')}</p>}
        <div className="divide-y divide-border">
          {mechanics.data?.map((m) => (
            <div key={m.id} className="flex items-center justify-between gap-3 py-3">
              <div className={m.isActive ? '' : 'opacity-60'}>
                <p className="text-sm font-medium text-fg">{m.name}</p>
                {m.phone && <p className="text-xs text-muted">{m.phone}</p>}
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => run({ id: m.id, name: m.name, phone: m.phone, isActive: !m.isActive })}
              >
                {m.isActive ? t('workshop.settings.deactivate') : t('workshop.settings.activate')}
              </Button>
            </div>
          ))}
        </div>
      </SectionCard>
    </div>
  )
}
