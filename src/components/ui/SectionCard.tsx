'use client'

import { ReactNode, useState } from 'react'
import { ChevronDown } from 'lucide-react'

interface SectionCardProps {
  children: ReactNode
  className?: string
  /** Numbered step label, e.g. step="1" stepLabel="Pilih Produk" */
  step?: string | number
  stepLabel?: string
  /** Plain title row (no step number) */
  title?: string
  /** One sentence under the title. */
  description?: ReactNode
  /** Optional element placed at the right of the title row */
  action?: ReactNode
  /** The title row opens and closes the body: for advanced settings and long how-tos. */
  collapsible?: boolean
  defaultOpen?: boolean
  testId?: string
  /** An anchor other pages and cards can link to (href="#id"). */
  id?: string
}

export function SectionCard({
  children,
  className = '',
  step,
  stepLabel,
  title,
  description,
  action,
  collapsible = false,
  defaultOpen = false,
  testId,
  id,
}: SectionCardProps) {
  const [open, setOpen] = useState(defaultOpen)
  const hasHeader = step != null || title || action
  const shown = !collapsible || open

  const heading = (
    <div className="min-w-0">
      {step != null && (
        <p className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-muted-soft">
          {step} · {stepLabel}
        </p>
      )}
      {title && <p className="text-base font-semibold text-fg">{title}</p>}
      {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
    </div>
  )

  return (
    <div
      id={id}
      data-testid={testId}
      className={`scroll-mt-20 glass-surface overflow-hidden rounded-xl border border-border bg-white shadow-sm ${className}`}
    >
      {hasHeader && (
        <div
          className={`flex items-center justify-between gap-3 px-4 pt-4 md:px-6 md:pt-5 ${shown ? 'border-b border-border pb-3 md:pb-4' : 'pb-4 md:pb-5'}`}
        >
          {collapsible ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-3 text-left"
            >
              {heading}
              <ChevronDown
                className={`h-5 w-5 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
                aria-hidden
              />
            </button>
          ) : (
            heading
          )}
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {shown && <div className="px-4 py-4 md:px-6 md:py-5">{children}</div>}
    </div>
  )
}
