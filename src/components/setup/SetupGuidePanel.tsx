'use client'

import { useEffect } from 'react'
import { ArrowDown, ArrowRight, Check, ChevronRight, X } from 'lucide-react'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import type { SetupGuide, SetupPhase, SetupStep } from '@/domain/services/SetupGuide'
import { useSetupGuide } from './SetupGuideContext'
import { GUIDE_ICON, STEP_ICONS, stepNumber, stepText } from './setupSteps'

/** "x dari y" with the step's count of what is still missing, when there is one. */
function remainingText(t: (k: string) => string, step: SetupStep) {
  return step.remaining ? t(`setupGuide.step.${step.key}.remaining`).replace('{n}', String(step.remaining)) : null
}

/** A phase whose only open steps are optional is not "done": it says so instead. */
function phaseState(guide: SetupGuide, phase: SetupPhase): 'done' | 'optional' | 'current' | 'later' {
  if (phase.steps.every((s) => s.done)) return 'done'
  if (phase.done) return 'optional'
  return guide.current?.phase === phase.key ? 'current' : 'later'
}

/** The whole guide: the next step with its one button, then every phase and step. Opened from the sidebar. */
export function SetupGuidePanel() {
  const ctx = useSetupGuide()
  const { t } = useLanguage()
  const open = ctx?.open ?? false
  const close = () => ctx?.setOpen(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') ctx?.setOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, ctx])

  if (!ctx?.guide || !open) return null
  const { guide, startStep, hide } = ctx
  const current = guide.current
  const percent = Math.round((guide.requiredDone / guide.requiredTotal) * 100)
  const phaseName = (key: string) => t(`setupGuide.phase.${key}`)
  const CurrentIcon = current ? STEP_ICONS[current.key] : GUIDE_ICON

  return (
    <div className="fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-black/45 backdrop-blur-[2px]" onClick={close} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-guide-title"
        data-testid="setup-guide-panel"
        className="absolute inset-x-0 bottom-0 flex max-h-[92vh] flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
      >
        <div className="relative flex-shrink-0 bg-[#0f5f56] px-5 pb-4 pt-4 text-white">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/85">{t('setupGuide.eyebrow')}</span>
            <button type="button" onClick={close} aria-label={t('setupGuide.close')}
              className="-mr-2 flex h-10 w-10 items-center justify-center rounded-full text-white/90 transition-colors hover:bg-white/15">
              <X className="h-5 w-5" />
            </button>
          </div>
          <h2 id="setup-guide-title" className="mt-1 text-lg font-bold leading-snug">
            {guide.ready
              ? t('setupGuide.readyTitle')
              : t('setupGuide.phaseOf').replace('{n}', String(guide.phaseNumber)).replace('{total}', String(guide.phases.length)).replace('{phase}', phaseName(guide.current!.phase))}
          </h2>
          <p className="mt-0.5 text-sm text-white/85">
            {guide.ready
              ? t('setupGuide.readyBody')
              : t('setupGuide.progress').replace('{done}', String(guide.requiredDone)).replace('{total}', String(guide.requiredTotal))}
          </p>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/20" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className="h-full rounded-full bg-[#F6C979] transition-[width] duration-500" style={{ width: `${percent}%` }} />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {current && (
            <div className="mb-5 rounded-xl border border-[#0f5f56]/25 bg-[#E8F3F0] p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#0b4e48]">
                {t('setupGuide.next').replace('{n}', String(stepNumber(guide, current)))}
              </p>
              <div className="mt-2 flex items-start gap-3">
                <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-[#0f5f56] text-white">
                  <CurrentIcon className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="font-semibold text-[#17201d]">{t(stepText(current, 'title'))}</p>
                  <p className="mt-0.5 text-sm leading-relaxed text-[#3f4a44]">{t(stepText(current, 'body'))}</p>
                  {remainingText(t, current) && (
                    <p className="mt-1 text-sm font-semibold text-[#8a4b00]">{remainingText(t, current)}</p>
                  )}
                </div>
              </div>
              <p className="mt-3 text-xs font-medium text-[#0b4e48]">
                {t('setupGuide.clickBelow')} <ArrowDown className="inline-block h-3.5 w-3.5 align-[-2px] motion-safe:animate-bounce" aria-hidden="true" />
              </p>
              <button type="button" onClick={() => startStep(current)} data-testid="setup-guide-cta"
                className="mt-1.5 inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#0f5f56] px-4 text-sm font-bold text-white shadow-sm transition-colors hover:bg-[#0b4e48] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0f5f56]/40 focus-visible:ring-offset-2">
                {t(stepText(current, 'cta'))}
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}

          <ol className="space-y-4">
            {guide.phases.map((phase, i) => {
              const state = phaseState(guide, phase)
              return (
                <li key={phase.key}>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#5f675f]">
                      {t('setupGuide.phaseLabel').replace('{n}', String(i + 1))} · {phaseName(phase.key)}
                    </p>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      state === 'done' ? 'bg-green-100 text-green-800' : state === 'current' ? 'bg-[#F6C979]/40 text-[#6b3f00]' : 'bg-[#F4F5F5] text-[#5f675f]'
                    }`}>
                      {t(`setupGuide.phaseState.${state}`)}
                    </span>
                  </div>
                  <ul className="overflow-hidden rounded-xl border border-[#E4E6E7]">
                    {phase.steps.map((step) => {
                      const Icon = STEP_ICONS[step.key]
                      const isCurrent = current?.key === step.key
                      const number = stepNumber(guide, step)
                      return (
                        <li key={step.key} className="border-b border-[#E4E6E7] last:border-b-0">
                          <button type="button" onClick={() => startStep(step)}
                            className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-[#F4F5F5] ${isCurrent ? 'bg-[#E8F3F0]/60' : ''}`}>
                            <span className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                              step.done ? 'bg-green-600 text-white' : isCurrent ? 'bg-[#0f5f56] text-white' : 'border border-[#cfd4d1] bg-white text-[#5f675f]'
                            }`}>
                              {step.done ? <Check className="h-4 w-4" /> : number ?? <Icon className="h-3.5 w-3.5" />}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className={`block text-sm ${step.done ? 'text-[#5f675f]' : 'font-semibold text-[#17201d]'}`}>
                                {t(stepText(step, 'title'))}
                              </span>
                              {!step.done && remainingText(t, step) && (
                                <span className="block text-xs text-[#8a4b00]">{remainingText(t, step)}</span>
                              )}
                            </span>
                            {step.optional && !step.done && (
                              <span className="flex-shrink-0 rounded-full bg-[#F4F5F5] px-2 py-0.5 text-[11px] font-semibold text-[#5f675f]">{t('setupGuide.optional')}</span>
                            )}
                            <ChevronRight className="h-4 w-4 flex-shrink-0 text-[#8a9188]" />
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </li>
              )
            })}
          </ol>
        </div>

        <div className="flex flex-shrink-0 items-center gap-2 border-t border-[#E4E6E7] bg-[#FAFAFA] px-5 py-3">
          {guide.ready ? (
            <>
              <button type="button" onClick={hide}
                className="min-h-[44px] flex-1 rounded-lg border border-[#E4E6E7] bg-white px-3 text-sm font-semibold text-[#5f675f] transition-colors hover:bg-[#F4F5F5]">
                {t('setupGuide.hide')}
              </button>
              <button type="button" onClick={close}
                className="min-h-[44px] flex-1 rounded-lg bg-[#0f5f56] px-3 text-sm font-bold text-white transition-colors hover:bg-[#0b4e48]">
                {t('setupGuide.close')}
              </button>
            </>
          ) : (
            <p className="text-xs leading-relaxed text-[#5f675f]">{t('setupGuide.footer')}</p>
          )}
        </div>
      </div>
    </div>
  )
}
