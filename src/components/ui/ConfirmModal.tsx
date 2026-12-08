'use client'

import { ReactNode } from 'react'
import { Modal } from './Modal'
import { ModalFooter } from './ModalFooter'
import { Button } from './Button'
import { useLanguage } from '@/lib/i18n/LanguageContext'

interface ConfirmModalProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: () => void
  title: string
  /** What happens, in one or two sentences. */
  message?: ReactNode
  confirmLabel: string
  /** Defaults to "Batal"; "Kembali" when the confirm itself is "Batalkan …". */
  cancelLabel?: string
  danger?: boolean
  loading?: boolean
  /** Extra fields (a reason) between the message and the footer. */
  children?: ReactNode
  confirmDisabled?: boolean
}

/** Replaces window.confirm(): a small dialog with the app's footer. */
export function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger = false,
  loading = false,
  children,
  confirmDisabled,
}: ConfirmModalProps) {
  const { t } = useLanguage()
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <ModalFooter>
          <Button variant="outline" onClick={onClose} disabled={loading}>
            {cancelLabel ?? t('common.cancel')}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={loading}
            disabled={confirmDisabled}
          >
            {confirmLabel}
          </Button>
        </ModalFooter>
      }
    >
      {message && <div className="text-sm text-muted">{message}</div>}
      {children && <div className={message ? 'mt-3' : ''}>{children}</div>}
    </Modal>
  )
}
