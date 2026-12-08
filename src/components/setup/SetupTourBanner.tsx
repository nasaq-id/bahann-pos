'use client'

import { usePathname } from 'next/navigation'
import { ArrowRight, CheckCircle2, X } from 'lucide-react'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { useSetupGuide } from './SetupGuideContext'
import { GUIDE_ICON, STEP_ICONS, isStepPage, stepNumber, stepText } from './setupSteps'

/**
 * On the page a guide step leads to: what to do here, and once it is done, the way on to the next step.
 * Shows only after the owner came from the guide (the tour), and only on that step's page.
 */
export function SetupTourBanner() {
  const ctx = useSetupGuide()
  const pathname = usePathname()
  const { t } = useLanguage()
  if (!ctx?.guide || !ctx.tour) return null
  const { guide, tour, startStep, endTour, setOpen } = ctx
  const step = guide.phases.flatMap((p) => p.steps).find((s) => s.key === tour)
  if (!step || !isStepPage(step, pathname)) return null

  const number = stepNumber(guide, step)
  const next = guide.current
  const close = (
    <button
      type="button"
      onClick={endTour}
      aria-label={t('setupGuide.tour.close')}
      title={t('setupGuide.tour.close')}
      className="-mr-1 -mt-1 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-current opacity-80 transition-opacity hover:opacity-100"
    >
      <X className="h-4 w-4" />
    </button>
  )

  if (step.done) {
    return (
      <div
        role="status"
        data-testid="setup-tour-banner"
        className="mx-3 mt-3 rounded-xl border border-green-300 bg-green-50 p-3 text-green-950 sm:mx-4 lg:mx-6"
      >
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-5 w-5 flex-shrink-0 text-green-700" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">
              {t('setupGuide.tour.done').replace('{step}', t(stepText(step, 'title')))}
            </p>
            <p className="mt-0.5 text-sm text-green-900">
              {next ? (
                <>
                  {t('setupGuide.nextShort')} <span className="font-semibold">{t(stepText(next, 'title'))}</span>
                </>
              ) : (
                t('setupGuide.readyBody')
              )}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {next ? (
                <button
                  type="button"
                  onClick={() => startStep(next)}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-bold text-white transition-colors hover:bg-primary-hover"
                >
                  {t(stepText(next, 'cta'))} <ArrowRight className="h-4 w-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    endTour()
                    setOpen(true)
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-bold text-white transition-colors hover:bg-primary-hover"
                >
                  {t('setupGuide.tour.summary')}
                </button>
              )}
            </div>
          </div>
          {close}
        </div>
      </div>
    )
  }

  const Icon = STEP_ICONS[step.key]
  const remaining = step.remaining
    ? t(`setupGuide.step.${step.key}.remaining`).replace('{n}', String(step.remaining))
    : null
  return (
    <div
      role="status"
      data-testid="setup-tour-banner"
      className="mx-3 mt-3 rounded-xl border border-primary/30 bg-primary-soft p-3 text-fg sm:mx-4 lg:mx-6"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-primary text-white">
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold uppercase tracking-wider text-primary-hover">
            {number
              ? t('setupGuide.tour.stepOf')
                  .replace('{n}', String(number))
                  .replace('{total}', String(guide.requiredTotal))
              : t('setupGuide.optional')}
          </p>
          <p className="text-sm font-semibold">{t(stepText(step, 'title'))}</p>
          <p className="mt-0.5 text-sm leading-relaxed text-muted">{t(stepText(step, 'body'))}</p>
          {remaining && <p className="mt-0.5 text-sm font-semibold text-cat-gold-fg">{remaining}</p>}
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="mt-2 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-primary/30 bg-white px-3 text-sm font-semibold text-primary-hover transition-colors hover:bg-surface-soft"
          >
            <GUIDE_ICON className="h-4 w-4" /> {t('setupGuide.tour.allSteps')}
          </button>
        </div>
        {close}
      </div>
    </div>
  )
}
