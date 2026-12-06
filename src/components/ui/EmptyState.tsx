import { type ReactNode } from 'react'
import { Inbox, SearchX } from 'lucide-react'

interface EmptyStateProps {
  icon?: ReactNode
  title: string
  description?: string
  /** At most one action: create the first one, or clear the filter. */
  action?: ReactNode
  /** A filter matched nothing (a different icon; the wording comes from the caller). */
  variant?: 'empty' | 'filtered'
}

export function EmptyState({ icon, title, description, action, variant = 'empty' }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-12 text-center md:py-16">
      <div className="mb-3 text-muted-soft [&>svg]:h-10 [&>svg]:w-10 md:[&>svg]:h-12 md:[&>svg]:w-12">
        {icon ?? (variant === 'filtered' ? <SearchX /> : <Inbox />)}
      </div>
      <p className="mb-1 text-sm font-semibold text-fg md:text-base">{title}</p>
      {description && <p className="max-w-xs text-xs leading-relaxed text-muted md:text-sm">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
