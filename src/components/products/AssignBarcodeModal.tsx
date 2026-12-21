'use client'

import { useState } from 'react'
import { ScanBarcode } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Button } from '@/components/ui/Button'
import { Banner } from '@/components/ui/Banner'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { trpc } from '@/lib/trpc/client'
import { barcodeErrorText } from '@/lib/products/barcodeErrors'

export interface AssignableProduct {
  id: string
  name: string
  sku: string
  barcode?: string | null
  category?: string | null
  itemType?: string | null
}

interface Props {
  /** The scanned code nothing in the catalogue carries yet. */
  code: string
  products: AssignableProduct[]
  /** Called with the product once the code is on it; the caller adds it to the cart or the note. */
  onAssigned: (product: AssignableProduct) => void
  onClose: () => void
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/**
 * A scan the counter does not know: pick the item it belongs to and the code is put on it (products.assignBarcode),
 * so the shop's barcodes fill in while it sells. Items that already have a code and services are not offered.
 */
export function AssignBarcodeModal({ code, products, onAssigned, onClose }: Props) {
  const { t } = useLanguage()
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const assign = trpc.products.assignBarcode.useMutation()

  const words = norm(query).split(' ').filter(Boolean)
  const matches = products
    .filter((p) => p.itemType !== 'SERVICE')
    .filter((p) => {
      if (words.length === 0) return true
      const hay = norm(`${p.name} ${p.sku} ${p.category ?? ''}`)
      return words.every((w) => hay.includes(w))
    })
    // Items still without a barcode first: the scanned box is most likely one of them.
    .sort((a, b) => Number(!!a.barcode) - Number(!!b.barcode) || a.name.localeCompare(b.name))
    .slice(0, 40)

  const pick = async (product: AssignableProduct) => {
    if (product.barcode) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError(t('products.barcodes.error.offline'))
      return
    }
    setError('')
    try {
      const saved = await assign.mutateAsync({ productId: product.id, barcode: code.trim() })
      onAssigned({ ...product, barcode: saved.barcode })
    } catch (err) {
      setError(barcodeErrorText(err, t))
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t('products.barcodes.assign.title')}
      description={t('products.barcodes.assign.body').replace('{code}', code.trim())}
      size="lg"
      testId="assign-barcode-modal"
      footer={
        <ModalFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </ModalFooter>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2 rounded-2xl border border-border bg-surface-soft px-4 py-3 font-mono text-lg font-semibold text-fg">
          <ScanBarcode className="h-5 w-5 text-primary" aria-hidden />
          {code.trim()}
        </div>
        {error && <Banner tone="danger">{error}</Banner>}
        <input
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('products.barcodes.assign.search')}
          aria-label={t('products.barcodes.assign.search')}
          className="h-12 w-full rounded-full border border-border bg-white px-4 text-base outline-none focus:border-primary"
        />
        <ul className="max-h-[45vh] divide-y divide-border overflow-y-auto rounded-2xl border border-border bg-white">
          {matches.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-muted">{t('products.barcodes.assign.empty')}</li>
          )}
          {matches.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                disabled={!!p.barcode || assign.isPending}
                onClick={() => void pick(p)}
                className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-primary-soft disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium text-fg">{p.name}</span>
                  <span className="block text-xs text-muted">
                    {p.sku}
                    {p.category ? ` · ${p.category}` : ''}
                  </span>
                </span>
                {p.barcode && (
                  <span className="shrink-0 text-xs text-muted">{t('products.barcodes.assign.hasBarcode')}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  )
}
