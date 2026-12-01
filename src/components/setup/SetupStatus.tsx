'use client'

import { CheckCircle2, ChevronRight } from 'lucide-react'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { useSetupGuide } from './SetupGuideContext'
import { GUIDE_ICON, stepText } from './setupSteps'

/**
 * The store's setup status in the sidebar: the phase it is in, progress, and the next thing to do.
 * Opens the guide. On the icon rail it is one button with the count of required steps left.
 */
export function SetupSidebarStatus({ collapsed }: { collapsed: boolean }) {
  const ctx = useSetupGuide()
  const { t } = useLanguage()
  if (!ctx?.visible || !ctx.guide) return null
  const { guide, setOpen } = ctx
  const left = guide.requiredTotal - guide.requiredDone
  const percent = Math.round((guide.requiredDone / guide.requiredTotal) * 100)
  const label = guide.ready
    ? t('setupGuide.readyTitle')
    : t('setupGuide.statusAria').replace('{done}', String(guide.requiredDone)).replace('{total}', String(guide.requiredTotal))

  if (collapsed) {
    return (
      <button type="button" onClick={() => setOpen(true)} title={label} aria-label={label} data-testid="setup-status"
        className="relative mx-auto mt-1 flex h-10 w-10 items-center justify-center rounded-lg text-[#0f5f56] transition-colors hover:bg-[#0f5f56]/[0.09]">
        {guide.ready ? <CheckCircle2 className="h-[18px] w-[18px] text-green-700" /> : <GUIDE_ICON className="h-[18px] w-[18px]" />}
        {!guide.ready && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#b45309] px-1 text-[10px] font-bold text-white">
            {left}
          </span>
        )}
      </button>
    )
  }

  if (guide.ready) {
    return (
      <button type="button" onClick={() => setOpen(true)} data-testid="setup-status"
        className="mx-3 mt-2 flex items-center gap-2.5 rounded-lg border border-green-200 bg-green-50 px-3 py-2.5 text-left transition-colors hover:bg-green-100">
        <CheckCircle2 className="h-5 w-5 flex-shrink-0 text-green-700" />
        <span className="min-w-0 flex-1 text-sm font-semibold text-green-900">{t('setupGuide.readyTitle')}</span>
        <ChevronRight className="h-4 w-4 flex-shrink-0 text-green-800" />
      </button>
    )
  }

  const current = guide.current!
  return (
    <button type="button" onClick={() => setOpen(true)} data-testid="setup-status"
      className="mx-3 mt-2 block rounded-lg border border-[#0f5f56]/25 bg-[#E8F3F0] p-3 text-left transition-colors hover:bg-[#dcede8]">
      <span className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#0b4e48]">
          <GUIDE_ICON className="h-3.5 w-3.5" />
          {t('setupGuide.eyebrow')}
        </span>
        <span className="text-xs font-bold text-[#0b4e48]">{guide.requiredDone}/{guide.requiredTotal}</span>
      </span>
      <span className="mt-1 block text-[13px] font-semibold text-[#17201d]">
        {t('setupGuide.phaseShort').replace('{n}', String(guide.phaseNumber)).replace('{total}', String(guide.phases.length)).replace('{phase}', t(`setupGuide.phase.${current.phase}`))}
      </span>
      <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-[#0f5f56]/15">
        <span className="block h-full rounded-full bg-[#0f5f56] transition-[width] duration-500" style={{ width: `${percent}%` }} />
      </span>
      <span className="mt-2 flex items-center gap-1 text-xs text-[#3f4a44]">
        <span className="min-w-0 flex-1 truncate">
          {t('setupGuide.nextShort')} <span className="font-semibold text-[#17201d]">{t(stepText(current, 'title'))}</span>
        </span>
        <ChevronRight className="h-3.5 w-3.5 flex-shrink-0" />
      </span>
    </button>
  )
}

/** Phones keep the sidebar in a drawer, so the top bar carries a button to the guide while the store is not ready. */
export function SetupTopBarButton() {
  const ctx = useSetupGuide()
  const { t } = useLanguage()
  if (!ctx?.visible || !ctx.guide || ctx.guide.ready) return null
  const { guide, setOpen } = ctx
  const label = t('setupGuide.statusAria').replace('{done}', String(guide.requiredDone)).replace('{total}', String(guide.requiredTotal))
  return (
    <button type="button" onClick={() => setOpen(true)} title={label} aria-label={label} data-testid="setup-topbar"
      className="relative inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#0f5f56]/30 bg-[#E8F3F0] text-[#0b4e48] transition-colors hover:bg-[#dcede8] md:hidden">
      <GUIDE_ICON className="h-5 w-5" />
      <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#b45309] px-1 text-[10px] font-bold text-white">
        {guide.requiredTotal - guide.requiredDone}
      </span>
    </button>
  )
}
