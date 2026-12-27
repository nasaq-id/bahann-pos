'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { useLanguage } from '@/lib/i18n/LanguageContext'

/** Most units one fill from the counter may bring in (the server's COUNTER_FILL_MAX). */
export const COUNTER_FILL_MAX = 999

export interface StockFillTarget {
  id: string
  name: string
  /** What the screen shows in stock: 0, or below 0 after sales made offline. */
  stock: number
}

/**
 * A tracked product with nothing in stock is still found by the search, but is sold only after its stock is filled
 * in. Any cashier may fill it here; the fill is recorded under their name in the stock history, in the activity
 * log and in the owner's notices. Offline, it waits on the device and is sent before the sales that need it.
 */
export function StockFillModal({
  target,
  offline,
  busy,
  error,
  stockPageHref,
  onClose,
  onSubmit,
}: {
  target: StockFillTarget | null
  offline: boolean
  busy: boolean
  error: string | null
  /** The stock page, for people who may open it; null hides the link. */
  stockPageHref: string | null
  onClose: () => void
  onSubmit: (quantity: number, note: string) => void
}) {
  const { t } = useLanguage()
  const [quantity, setQuantity] = useState('')
  const [note, setNote] = useState('')
  const [lastTarget, setLastTarget] = useState<string | null>(null)
  // A new product starts with an empty form.
  if ((target?.id ?? null) !== lastTarget) {
    setLastTarget(target?.id ?? null)
    setQuantity('')
    setNote('')
  }

  const qty = Number(quantity)
  const valid = Number.isInteger(qty) && qty >= 1 && qty <= COUNTER_FILL_MAX
  const submit = () => {
    if (valid && !busy) onSubmit(qty, note.trim())
  }

  return (
    <Modal
      isOpen={!!target}
      onClose={busy ? () => {} : onClose}
      title={t('pos.stockFill.title')}
      description={t('pos.stockFill.description').replace('{name}', target?.name ?? '')}
      size="sm"
      testId="stock-fill-modal"
      footer={
        <ModalFooter
          left={
            stockPageHref ? (
              <Link href={stockPageHref} className="font-medium text-primary underline-offset-2 hover:underline">
                {t('pos.stockFill.openStockPage')}
              </Link>
            ) : undefined
          }
        >
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={!valid || busy} data-testid="stock-fill-submit">
            {busy ? t('stock.record.saving') : t('pos.stockFill.submit')}
          </Button>
        </ModalFooter>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {error && <Banner tone="danger">{error}</Banner>}
        {target && target.stock < 0 && (
          <Banner tone="warning">{t('pos.stockFill.below').replace('{n}', String(target.stock))}</Banner>
        )}
        <Input
          label={t('pos.stockFill.quantity')}
          type="number"
          inputMode="numeric"
          min={1}
          max={COUNTER_FILL_MAX}
          step={1}
          autoFocus
          fullWidth
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          className="h-12 text-lg tabular-nums"
          data-testid="stock-fill-quantity"
          error={
            quantity && !valid ? t('pos.stockFill.quantityRange').replace('{max}', String(COUNTER_FILL_MAX)) : undefined
          }
        />
        <Input
          label={t('pos.stockFill.note')}
          placeholder={t('pos.stockFill.notePlaceholder')}
          maxLength={200}
          fullWidth
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="h-12"
          data-testid="stock-fill-note"
        />
        <p className="text-sm text-muted">{t(offline ? 'pos.stockFill.recordedOffline' : 'pos.stockFill.recorded')}</p>
        {/* Enter in either field submits. */}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  )
}
