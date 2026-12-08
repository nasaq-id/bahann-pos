import { ReactNode } from 'react'

/**
 * The one footer for every dialog: an optional left slot (a total, "Hapus diskon"), then the dismiss button and the
 * primary, right-aligned, in that DOM order (Batal first, so Tab reaches the primary last). On a phone both buttons
 * share one full-width row, the primary on the right.
 */
export function ModalFooter({
  left,
  children,
  className = '',
}: {
  left?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div className={`flex flex-col gap-2 sm:flex-row sm:items-center ${className}`}>
      {left && <div className="min-w-0 text-sm text-muted sm:mr-auto">{left}</div>}
      <div className="flex w-full gap-2 sm:ml-auto sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">{children}</div>
    </div>
  )
}
