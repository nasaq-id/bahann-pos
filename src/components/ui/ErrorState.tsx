'use client'

import { type ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button } from './Button'
import { useLanguage } from '@/lib/i18n/LanguageContext'

interface ErrorStateProps {
  icon?: ReactNode
  title?: string
  description?: string
  onRetry?: () => void
}

/** In place of a list that failed to load, with a retry. */
export function ErrorState({ icon, title, description, onRetry }: ErrorStateProps) {
  const { t } = useLanguage()
  return (
    <div role="alert" className="flex flex-col items-center justify-center px-4 py-12 text-center md:py-16">
      <div className="mb-3 text-danger-border [&>svg]:h-10 [&>svg]:w-10 md:[&>svg]:h-12 md:[&>svg]:w-12">
        {icon ?? <AlertTriangle />}
      </div>
      <p className="mb-1 text-sm font-semibold text-fg md:text-base">{title ?? t('common.loadFailed')}</p>
      <p className="max-w-xs text-xs leading-relaxed text-muted md:text-sm">
        {description ?? t('common.loadFailedBody')}
      </p>
      {onRetry && (
        <div className="mt-4">
          <Button
            variant="outline"
            size="sm"
            onClick={onRetry}
            iconLeft={<RefreshCw className="h-4 w-4" aria-hidden />}
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
    </div>
  )
}
