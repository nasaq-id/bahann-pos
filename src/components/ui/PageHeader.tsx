import { ReactNode } from 'react'

interface PageHeaderProps {
  title: string
  subtitle?: ReactNode
  /** The page's actions: at most one filled primary and three outline buttons. */
  action?: ReactNode
}

/** The one title of a page (the top bar has none), on phones too. Actions sit right; on a phone they wrap under it. */
export function PageHeader({ title, subtitle, action }: PageHeaderProps) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <h1 className="text-xl font-bold leading-tight tracking-tight text-fg md:text-2xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {action && <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:justify-end">{action}</div>}
    </div>
  )
}
