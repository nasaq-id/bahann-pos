'use client'

import Link from 'next/link'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { homeRoute } from '@/lib/rbac/routes'
import { useSavedRole } from '@/lib/rbac/useSavedRole'
import { useSetupGuide } from './SetupGuideContext'
import { GUIDE_ICON } from './setupSteps'

/** "Persiapan toko: 4 dari 7 langkah selesai · Fase 1/4 · Profil toko", for tooltips and screen readers. */
function useStatusLabel() {
  const ctx = useSetupGuide()
  const { t } = useLanguage()
  const guide = ctx?.guide
  if (!guide || guide.ready || !guide.current) return null
  const progress = t('setupGuide.statusAria')
    .replace('{done}', String(guide.requiredDone))
    .replace('{total}', String(guide.requiredTotal))
  const phase = t('setupGuide.phaseCompact')
    .replace('{n}', String(guide.phaseNumber))
    .replace('{total}', String(guide.phases.length))
    .replace('{phase}', t(`setupGuide.phase.${guide.current.phase}`))
  return { progress, phase, label: `${progress} · ${phase}` }
}

/**
 * The sidebar header's logo and store name. While the store is being set up, the logo opens the guide
 * (as Edura Teacher's logo opens its assistant): a ring around it fills with progress, a badge counts the
 * required steps left, and the phase sits under the store name. Once ready it is the plain header again.
 */
export function SetupBrand({ logo, name }: { logo: string; name: string }) {
  const ctx = useSetupGuide()
  const status = useStatusLabel()
  // The store name leads to the role's start page: the dashboard, or the counter for a cashier.
  const home = homeRoute(useSavedRole())
  const guide = ctx?.guide
  if (!ctx?.visible || !guide || !status) {
    return (
      <Link href={home} className="flex min-w-0 items-center gap-2.5 rounded-md">
        <img src={logo} alt="" className="h-7 w-7 flex-shrink-0 rounded-md object-contain" />
        <span className="truncate whitespace-nowrap text-[15px] font-semibold text-fg">{name}</span>
      </Link>
    )
  }

  const open = () => ctx.setOpen(true)
  const left = guide.requiredTotal - guide.requiredDone
  // Ring: r 16 in a 36 box, circumference 2πr.
  const circumference = 2 * Math.PI * 16
  const filled = (guide.requiredDone / guide.requiredTotal) * circumference
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <button
        type="button"
        onClick={open}
        title={status.label}
        aria-label={status.label}
        data-testid="setup-status"
        className="relative h-9 w-9 flex-shrink-0 rounded-full transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <svg viewBox="0 0 36 36" className="absolute inset-0 h-9 w-9 -rotate-90" aria-hidden="true">
          <circle cx="18" cy="18" r="16" fill="none" stroke="#0f5f56" strokeOpacity="0.15" strokeWidth="2.5" />
          <circle
            cx="18"
            cy="18"
            r="16"
            fill="none"
            stroke="#0f5f56"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={`${filled} ${circumference}`}
            className="transition-[stroke-dasharray] duration-500"
          />
        </svg>
        <img src={logo} alt="" className="absolute inset-[7px] h-[22px] w-[22px] rounded object-contain" />
        <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-xs font-bold text-white ring-2 ring-white">
          {left}
        </span>
      </button>
      <div className="min-w-0 leading-tight">
        <Link href={home} className="block truncate whitespace-nowrap text-[15px] font-semibold text-fg">
          {name}
        </Link>
        <button
          type="button"
          onClick={open}
          tabIndex={-1}
          aria-hidden="true"
          className="block max-w-full truncate whitespace-nowrap text-left text-xs font-semibold text-primary-hover hover:underline"
        >
          {status.phase}
        </button>
      </div>
    </div>
  )
}

/** On the icon rail the logo expands the sidebar, so the guide gets its own small button while the store is not ready. */
export function SetupRailButton() {
  const ctx = useSetupGuide()
  const status = useStatusLabel()
  if (!ctx?.visible || !ctx.guide || !status) return null
  const { guide, setOpen } = ctx
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      title={status.label}
      aria-label={status.label}
      data-testid="setup-status-rail"
      className="relative mx-auto mt-1 flex h-10 w-10 items-center justify-center rounded-lg text-primary transition-colors hover:bg-primary/[0.09]"
    >
      <GUIDE_ICON className="h-[18px] w-[18px]" />
      <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-xs font-bold text-white">
        {guide.requiredTotal - guide.requiredDone}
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
  const label = t('setupGuide.statusAria')
    .replace('{done}', String(guide.requiredDone))
    .replace('{total}', String(guide.requiredTotal))
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      title={label}
      aria-label={label}
      data-testid="setup-topbar"
      className="relative inline-flex h-10 w-10 items-center justify-center rounded-lg border border-primary/30 bg-primary-soft text-primary-hover transition-colors hover:bg-primary-soft md:hidden"
    >
      <GUIDE_ICON className="h-5 w-5" />
      <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-warning px-1 text-xs font-bold text-white">
        {guide.requiredTotal - guide.requiredDone}
      </span>
    </button>
  )
}
