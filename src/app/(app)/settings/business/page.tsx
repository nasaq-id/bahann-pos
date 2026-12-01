'use client'

import { useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { BUSINESS_TYPE_OPTIONS } from '@/lib/business/business-type-options'
import type { BusinessType } from '@/domain/catalog/value-objects/business-type'
import { friendlyError } from '@/lib/errors/friendlyError'
import { WhatsAppSettingsCard } from '@/components/settings/WhatsAppSettingsCard'
import { Check, ImageUp, ShieldCheck, Store, Trash2, Wrench } from 'lucide-react'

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
    showToast(code === 'LOGO_TYPE' ? t('settings.branding.logoType') : code === 'LOGO_SIZE' ? t('settings.branding.logoSize') : friendlyError(err), 'error')
  }
  const nameMutation = trpc.businessProfile.setDisplayName.useMutation({
    onSuccess: async () => { setNameDraft(null); await brandingSaved('settings.branding.nameSaved') },
    onError: brandingError,
  })
  const logoMutation = trpc.businessProfile.uploadLogo.useMutation({ onSuccess: () => brandingSaved('settings.branding.logoSaved'), onError: brandingError })
  const removeLogoMutation = trpc.businessProfile.removeLogo.useMutation({ onSuccess: () => brandingSaved('settings.branding.logoRemoved'), onError: brandingError })
  const pickLogo = (file: File | undefined) => {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { showToast(t('settings.branding.logoType'), 'error'); return }
    if (file.size > 512 * 1024) { showToast(t('settings.branding.logoSize'), 'error'); return }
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
    <div className="space-y-4 pt-2 md:pt-0">
      <PageHeader title={t('settings.business.title')} subtitle={t('settings.business.description')} />

      <SectionCard title={t('settings.business.current')}>
        {isLoading ? (
          <p className="text-sm text-gray-400">{t('common.loading')}</p>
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
                    onClick={() => setSelected(option.type)}
                    className={`btn-tile relative cursor-pointer rounded-lg border-2 p-4 text-left transition-all ${
                      isSelected
                        ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/30'
                        : 'border-gray-200 bg-white hover:border-gray-300 dark:border-gray-700 dark:bg-gray-800 dark:hover:border-gray-600'
                    }`}
                  >
                    {isCurrent && (
                      <span className="absolute right-3 top-3 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-bold text-green-700 dark:bg-green-900/40 dark:text-green-300">
                        <Check className="w-3 h-3" />
                      </span>
                    )}
                    <div className="flex items-center gap-3">
                      <option.icon className="w-6 h-6 text-[#0F5F56]" aria-hidden />
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-gray-900 dark:text-gray-100">
                          {t(`businessType.${option.key}.title`)}
                        </h3>
                        <p className="text-xs text-gray-500 dark:text-gray-400">
                          {t(`businessType.${option.key}.description`)}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {option.modules.map((mod) => (
                        <span
                          key={mod}
                          className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-500 dark:bg-gray-700 dark:text-gray-400"
                        >
                          {t(`businessType.module.${mod}`)}
                        </span>
                      ))}
                    </div>
                  </button>
                )
              })}
            </div>

            <p className="text-xs text-amber-600 dark:text-amber-400">
              {t('settings.business.warning')}
            </p>

            <div className="flex justify-end">
              <Button
                variant="primary"
                onClick={handleSave}
                disabled={!pending || updateMutation.isPending}
              >
                {updateMutation.isPending ? t('settings.business.saving') : t('settings.business.save')}
              </Button>
            </div>
          </div>
        )}
      </SectionCard>

      <SectionCard title={t('settings.branding.title')}>
        <p className="mb-4 text-xs text-gray-600 dark:text-gray-400">{t('settings.branding.body')}</p>
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <label htmlFor="brand-name" className="mb-1.5 block text-xs font-semibold text-gray-700 dark:text-gray-300">{t('settings.branding.name')}</label>
            <div className="flex gap-2">
              <input
                id="brand-name"
                value={nameValue}
                maxLength={40}
                placeholder="Laku POS"
                onChange={(e) => setNameDraft(e.target.value)}
                className="min-w-0 flex-1 border border-gray-300 bg-white px-4 py-2.5 text-sm text-gray-900 placeholder-gray-500 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
              />
              <Button size="sm" disabled={!branding || nameDraft === null || nameMutation.isPending}
                onClick={() => nameMutation.mutate({ displayName: nameValue })}>
                {t('common.save')}
              </Button>
            </div>
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{t('settings.branding.nameHint')}</p>
          </div>
          <div>
            <span className="mb-1.5 block text-xs font-semibold text-gray-700 dark:text-gray-300">{t('settings.branding.logo')}</span>
            <div className="flex items-center gap-3">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-gray-200 bg-white dark:border-gray-600">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={branding?.logoUrl || '/logo.svg'} alt={t('settings.branding.logo')} className="h-12 w-12 object-contain" />
              </span>
              <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
                onChange={(e) => { pickLogo(e.target.files?.[0]); e.target.value = '' }} />
              <Button size="sm" variant="outline" disabled={logoMutation.isPending} onClick={() => fileRef.current?.click()}>
                <ImageUp className="mr-1.5 h-4 w-4" />{logoMutation.isPending ? t('settings.branding.uploading') : t('settings.branding.upload')}
              </Button>
              {branding?.logoUrl && (
                <Button size="sm" variant="outline" disabled={removeLogoMutation.isPending} onClick={() => removeLogoMutation.mutate()}>
                  <Trash2 className="mr-1.5 h-4 w-4" />{t('settings.branding.remove')}
                </Button>
              )}
            </div>
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{t('settings.branding.logoHint')}</p>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-dashed border-gray-300 px-3 py-2.5 dark:border-gray-600">
          <Store className="h-4 w-4 text-gray-600" />
          <span className="text-xs text-gray-600 dark:text-gray-400">{t('settings.branding.preview')}</span>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={branding?.logoUrl || '/logo.svg'} alt="" className="h-7 w-7 rounded-md object-contain" />
          <span className="truncate text-[15px] font-semibold text-gray-900 dark:text-gray-100">{nameValue.trim() || 'Laku POS'}</span>
        </div>
      </SectionCard>

      <SectionCard title={t('settings.business.corrections')}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-gray-900 dark:text-gray-100"><ShieldCheck className="w-4 h-4" /> {t('settings.business.approvalTitle')}</h3>
            <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
              {t(approvalRequired ? 'settings.business.approvalBodyOn' : 'settings.business.approvalBodyOff')}
            </p>
          </div>
          <Button
            variant={approvalRequired ? 'outline' : 'primary'}
            size="sm"
            disabled={!actions || approvalMutation.isPending}
            onClick={() => approvalMutation.mutate({ required: !approvalRequired })}
          >
            {approvalRequired ? t('settings.business.approvalTurnOff') : t('settings.business.approvalTurnOn')}
          </Button>
        </div>
      </SectionCard>

      <WhatsAppSettingsCard />

      <SectionCard title={t('settings.business.optionalModules')}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-gray-900 dark:text-gray-100"><Wrench className="w-4 h-4" /> {t('settings.business.workshopTitle')}</h3>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{t('settings.business.workshopBody')}</p>
          </div>
          <Button
            variant={workshopOn ? 'outline' : 'primary'}
            size="sm"
            disabled={!profile || moduleMutation.isPending}
            onClick={() => moduleMutation.mutate({ module: 'workshop', enabled: !workshopOn })}
          >
            {workshopOn ? t('settings.business.turnOff') : t('settings.business.turnOn')}
          </Button>
        </div>
      </SectionCard>
    </div>
  )
}
