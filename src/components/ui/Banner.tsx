'use client'

import { ReactNode } from 'react'
import { AlertTriangle, CircleAlert, Info, X } from 'lucide-react'
import { useLanguage } from '@/lib/i18n/LanguageContext'

const tones = {
  info: { box: 'border-info-border bg-info-bg text-info-fg', icon: Info },
  warning: { box: 'border-warning-border bg-warning-bg text-warning-fg', icon: AlertTriangle },
  danger: { box: 'border-danger-border bg-danger-bg text-danger-fg', icon: CircleAlert },
}

/** A message that stays until it is dealt with: a form error, a read-only notice, a pending setup step. */
export function Banner({
  tone = 'info',
  title,
  children,
  action,
  onDismiss,
  className = '',
}: {
  tone?: keyof typeof tones
  title?: string
  children?: ReactNode
  action?: ReactNode
  onDismiss?: () => void
  className?: string
}) {
  const { t } = useLanguage()
  const { box, icon: Icon } = tones[tone]
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={`flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${box} ${className}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className={title ? 'mt-0.5' : ''}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('common.close')}
          className="-m-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-black/5"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      )}
    </div>
  )
}
