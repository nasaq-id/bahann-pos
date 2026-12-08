'use client'

import { useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { BUSINESS_TYPE_OPTIONS } from '@/lib/business/business-type-options'
import type { BusinessType } from '@/domain/catalog/value-objects/business-type'
import { friendlyError } from '@/lib/errors/friendlyError'
import { WhatsAppSettingsCard } from '@/components/settings/WhatsAppSettingsCard'
import { Check, ImageUp, Store, Trash2 } from 'lucide-react'

/**
 * Business type is what decides the enabled modules and the defaults for new
 * products, so it has to be changeable — the setup screen has always promised
 * "you can change your business type anytime in Settings", but until now there was
 * no way to do it outside the database.
 */
export default function BusinessSettingsPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()

  const { data: profile, isLoading } = trpc.businessProfile.getMyProfile.useQuery()
  const [selected, setSelected] = useState<BusinessType | null>(null)

  const updateMutation = trpc.businessProfile.update.useMutation({
    onSuccess: async () => {
      await utils.businessProfile.getMyProfile.invalidate()
      showToast(t('settings.business.updated'), 'success')
      setSelected(null)
    },
    onError: (err) => showToast(friendlyError(err), 'error'),
  })

  const moduleMutation = trpc.businessProfile.setOptionalModule.useMutation({
    onSuccess: async (_data, vars) => {
      await utils.businessProfile.getMyProfile.invalidate()
      showToast(t(vars.enabled ? 'settings.business.workshopOn' : 'settings.business.workshopOff'), 'success')
    },
    onError: (err) => showToast(friendlyError(err), 'error'),
  })
  const workshopOn = profile?.enabledModules.includes('workshop') ?? false

  const { data: actions } = trpc.transactions.myActions.useQuery()
  const approvalMutation = trpc.businessProfile.setCorrectionApproval.useMutation({
    onSuccess: async (data) => {
      await utils.transactions.myActions.invalidate()
      showToast(t(data.required ? 'settings.business.approvalOn' : 'settings.business.approvalOff'), 'success')
    },
    onError: (err) => showToast(friendlyError(err), 'error'),
  })
  const approvalRequired = actions?.approvalRequired ?? true

  // The store's name and logo in the sidebar (migration 071).
  const { data: branding } = trpc.businessProfile.branding.useQuery()
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const nameValue = nameDraft ?? branding?.displayName ?? ''
  const fileRef = useRef<HTMLInputElement>(null)
  const brandingSaved = async (message: string) => {
    await utils.businessProfile.branding.invalidate()
    showToast(t(message), 'success')
  }
  const brandingError = (err: unknown) => {
    const code = (err as { message?: string })?.message
    showToast(
      code === 'LOGO_TYPE'
        ? t('settings.branding.logoType')
        : code === 'LOGO_SIZE'
          ? t('settings.branding.logoSize')
          : friendlyError(err),
      'error',
    )
  }
  const nameMutation = trpc.businessProfile.setDisplayName.useMutation({
    onSuccess: async () => {
      setNameDraft(null)
      await brandingSaved('settings.branding.nameSaved')
    },
    onError: brandingError,
  })
  const logoMutation = trpc.businessProfile.uploadLogo.useMutation({
    onSuccess: () => brandingSaved('settings.branding.logoSaved'),
    onError: brandingError,
  })
  const removeLogoMutation = trpc.businessProfile.removeLogo.useMutation({
    onSuccess: () => brandingSaved('settings.branding.logoRemoved'),
    onError: brandingError,
  })
  const pickLogo = (file: File | undefined) => {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      showToast(t('settings.branding.logoType'), 'error')
      return
    }
    if (file.size > 512 * 1024) {
      showToast(t('settings.branding.logoSize'), 'error')
      return
    }
    const reader = new FileReader()
    reader.onload = () => logoMutation.mutate({ base64: String(reader.result), mimeType: file.type })
    reader.readAsDataURL(file)
  }

  const currentType = profile?.businessType ?? null
  const pending = selected && selected !== currentType ? selected : null

  const handleSave = () => {
    if (!pending) {
      showToast(t('settings.business.unchanged'), 'error')
      return
    }
    updateMutation.mutate({ businessType: pending })
  }

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('settings.business.title')} subtitle={t('settings.business.pageSubtitle')} />

      <SectionCard title={t('settings.branding.title')} description={t('settings.branding.body')}>
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <Input
              id="brand-name"
              label={t('settings.branding.name')}
              value={nameValue}
              maxLength={40}
              placeholder="Laku POS"
              onChange={(e) => setNameDraft(e.target.value)}
              fullWidth
            />
            <p className="mt-1 text-xs text-muted">{t('settings.branding.nameHint')}</p>
          </div>
          <div>
            <span className="mb-2 block text-sm font-semibold text-muted">{t('settings.branding.logo')}</span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-white">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={branding?.logoUrl || '/logo.svg'}
                  alt={t('settings.branding.logo')}
                  className="h-10 w-10 object-contain"
                />
              </span>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  pickLogo(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <Button
                size="sm"
                variant="outline"
                loading={logoMutation.isPending}
                onClick={() => fileRef.current?.click()}
                iconLeft={<ImageUp className="h-4 w-4" aria-hidden />}
              >
                {logoMutation.isPending ? t('settings.branding.uploading') : t('settings.branding.upload')}
              </Button>
              {branding?.logoUrl && (
                <Button
                  size="sm"
                  variant="outline"
                  loading={removeLogoMutation.isPending}
                  onClick={() => removeLogoMutation.mutate()}
                  iconLeft={<Trash2 className="h-4 w-4" aria-hidden />}
                >
                  {t('settings.branding.remove')}
                </Button>
              )}
            </div>
            <p className="mt-1 text-xs text-muted">{t('settings.branding.logoHint')}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5 rounded-xl border border-dashed border-border-strong px-3 py-2">
            <Store className="h-4 w-4 shrink-0 text-muted" aria-hidden />
            <span className="text-xs text-muted">{t('settings.branding.preview')}</span>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={branding?.logoUrl || '/logo.svg'} alt="" className="h-7 w-7 rounded-md object-contain" />
            <span className="truncate text-sm font-semibold text-fg">{nameValue.trim() || 'Laku POS'}</span>
          </div>
          <Button
            size="sm"
            className="ml-auto"
            disabled={!branding || nameDraft === null}
            loading={nameMutation.isPending}
            onClick={() => nameMutation.mutate({ displayName: nameValue })}
          >
            {t('common.save')}
          </Button>
        </div>
      </SectionCard>

      <SectionCard title={t('settings.business.typeTitle')} description={t('settings.business.description')}>
        {isLoading ? (
          <p className="text-sm text-muted">{t('common.loading')}</p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {BUSINESS_TYPE_OPTIONS.map((option) => {
                const isCurrent = currentType === option.type
                const isSelected = (pending ?? currentType) === option.type

                return (
                  <button
                    key={option.type}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setSelected(option.type)}
                    className={`btn-tile relative cursor-pointer rounded-xl border-2 p-4 text-left transition-colors ${
                      isSelected
                        ? 'border-primary bg-primary-soft'
                        : 'border-border bg-white hover:border-border-strong'
                    }`}
                  >
                    {isCurrent && (
                      <span className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-white">
                        <Check className="h-3 w-3" aria-hidden />
                        {t('settings.business.currentBadge')}
                      </span>
                    )}
                    <div className="flex items-center gap-3 pr-16">
                      <option.icon className="h-6 w-6 shrink-0 text-primary" aria-hidden />
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-fg">{t(`businessType.${option.key}.title`)}</h3>
                        <p className="text-xs text-muted">{t(`businessType.${option.key}.description`)}</p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {option.modules.map((mod) => (
                        <span
                          key={mod}
                          className="rounded-full bg-surface-soft px-2 py-0.5 text-xs font-semibold text-muted"
                        >
                          {t(`businessType.module.${mod}`)}
                        </span>
                      ))}
                    </div>
                  </button>
                )
              })}
            </div>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-warning">{t('settings.business.warning')}</p>
              <Button
                variant="primary"
                size="sm"
                className="sm:ml-auto"
                onClick={handleSave}
                disabled={!pending}
                loading={updateMutation.isPending}
              >
                {updateMutation.isPending ? t('settings.business.saving') : t('settings.business.save')}
              </Button>
            </div>
          </div>
        )}
      </SectionCard>

      <SectionCard title={t('settings.business.corrections')}>
        <p className="text-sm font-semibold text-fg">{t('settings.business.approvalTitle')}</p>
        <p className="mt-1 text-xs text-muted">
          {t(approvalRequired ? 'settings.business.approvalBodyOn' : 'settings.business.approvalBodyOff')}
        </p>
        <div className="mt-4 flex justify-end">
          <Button
            variant={approvalRequired ? 'outline' : 'primary'}
            size="sm"
            disabled={!actions}
            loading={approvalMutation.isPending}
            onClick={() => approvalMutation.mutate({ required: !approvalRequired })}
          >
            {approvalRequired ? t('settings.business.approvalTurnOff') : t('settings.business.approvalTurnOn')}
          </Button>
        </div>
      </SectionCard>

      <WhatsAppSettingsCard />

      {/* Lanjutan: things set once and rarely touched */}
      <SectionCard
        title={t('settings.business.advanced')}
        description={t('settings.business.advancedBody')}
        collapsible
      >
        <p className="text-sm font-semibold text-fg">{t('settings.business.workshopTitle')}</p>
        <p className="mt-1 text-xs text-muted">{t('settings.business.workshopBody')}</p>
        <div className="mt-4 flex justify-end">
          <Button
            variant={workshopOn ? 'outline' : 'primary'}
            size="sm"
            disabled={!profile}
            loading={moduleMutation.isPending}
            onClick={() => moduleMutation.mutate({ module: 'workshop', enabled: !workshopOn })}
          >
            {workshopOn ? t('settings.business.turnOff') : t('settings.business.turnOn')}
          </Button>
        </div>
      </SectionCard>
    </div>
  )
}
