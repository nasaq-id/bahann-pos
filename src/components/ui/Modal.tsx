'use client'

import { ReactNode, useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { useLanguage } from '@/lib/i18n/LanguageContext'

interface ModalProps {
  isOpen: boolean
  onClose: () => void
  title?: string
  /** One sentence under the title. */
  description?: ReactNode
  children: ReactNode
  /** sm: confirm, PIN · md: one-column form · lg: two-column form · xl: previews · full: the service-note workspace */
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full'
  showCloseButton?: boolean
  closeOnBackdropClick?: boolean
  /** Usually a <ModalFooter>: Batal on the left of the primary, both right-aligned. */
  footer?: ReactNode
  /** Accessible name when there is no visible title. */
  ariaLabel?: string
  testId?: string
}

const sizeClasses = {
  sm: 'sm:max-w-sm',
  md: 'sm:max-w-md',
  lg: 'sm:max-w-lg',
  xl: 'sm:max-w-2xl',
  full: 'sm:max-w-5xl sm:h-[92vh]',
}

// Open dialogs, newest last: Escape closes only the top one, and the page scrolls again when the last one closes.
const stack: string[] = []

/** Whether a Modal is open, for a page's own overlay that closes on Escape and must leave it to the Modal. */
export function isModalOpen(): boolean {
  return stack.length > 0
}

export function Modal({
  isOpen,
  onClose,
  title,
  description,
  children,
  size = 'md',
  showCloseButton = true,
  closeOnBackdropClick = true,
  footer,
  ariaLabel,
  testId,
}: ModalProps) {
  const { t } = useLanguage()
  const id = useId()
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })

  // A double-click on the button that opens a dialog must not close it again: its second click lands on the backdrop.
  const openedAtRef = useRef(0)
  const closeFromBackdrop = () => {
    if (Date.now() - openedAtRef.current < 500) return
    onClose()
  }

  useEffect(() => {
    if (!isOpen) return
    openedAtRef.current = Date.now()
    stack.push(id)
    document.body.style.overflow = 'hidden'
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && stack[stack.length - 1] === id) closeRef.current()
    }
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('keydown', handleEscape)
      const at = stack.lastIndexOf(id)
      if (at >= 0) stack.splice(at, 1)
      if (stack.length === 0) document.body.style.overflow = ''
    }
  }, [isOpen, id])

  if (!isOpen || typeof document === 'undefined') return null
  const titleId = `${id}-title`

  return createPortal(
    <div className="fixed inset-0 z-[70] overflow-y-auto" data-testid={testId}>
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-sm transition-opacity"
        onClick={closeOnBackdropClick ? closeFromBackdrop : undefined}
        aria-hidden="true"
      />

      <div className="flex min-h-full items-end justify-center p-0 sm:items-center sm:p-4">
        <div
          className={`relative flex w-full ${sizeClasses[size]} max-h-[95vh] flex-col rounded-t-2xl bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-2xl`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={title ? titleId : undefined}
          aria-label={title ? undefined : ariaLabel}
          onClick={(e) => e.stopPropagation()}
        >
          {(title || showCloseButton) && (
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-3 md:px-6 md:py-4">
              {title && (
                <div className="min-w-0 pt-1.5">
                  <h2 id={titleId} className="text-lg font-bold leading-snug text-fg">
                    {title}
                  </h2>
                  {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
                </div>
              )}
              {showCloseButton && (
                <button
                  type="button"
                  onClick={onClose}
                  className="-mr-2 ml-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-soft hover:text-fg"
                  aria-label={t('common.close')}
                >
                  <X className="h-5 w-5" aria-hidden />
                </button>
              )}
            </div>
          )}

          <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 md:px-6 md:py-5">{children}</div>

          {footer && (
            <div className="shrink-0 border-t border-border bg-white px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:rounded-b-2xl md:px-6">
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
