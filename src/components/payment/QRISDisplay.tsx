/**
 * QRIS payment: the store's QRIS (with the amount filled in when its text is known, migration 074), what the customer
 * pays, and the confirmation with the reference from the payment notification.
 */

'use client'

import { useState } from 'react'
import Image from 'next/image'
import { QRCodeSVG } from 'qrcode.react'
import { Button } from '@/components/ui/Button'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { formatCurrency } from '@/lib/utils'
import { normalizeReference } from '@/lib/payment/qrisPayload'

interface QRISDisplayProps {
  /** The store's QRIS image, used when its text is not known. */
  qrisImage: string
  /** The QRIS text with the amount in it; drawn instead of the image when present. */
  qrisString?: string
  /** What the customer pays: the sale total plus the unique code. */
  amount: number
  uniqueCode?: number
  transactionId: string
  loading?: boolean
  onCancel?: () => void
  onConfirm?: (reference: string) => void
}

export function QRISDisplay({
  qrisImage,
  qrisString,
  amount,
  uniqueCode = 0,
  transactionId,
  loading,
  onCancel,
  onConfirm,
}: QRISDisplayProps) {
  const [reference, setReference] = useState('')
  const ready = normalizeReference(reference).length >= 4

  return (
    <div className="space-y-4">
      <div className="text-center">
        <p className="text-sm text-muted">
          {qrisString
            ? 'Nominal sudah terisi di aplikasi pelanggan.'
            : 'Pelanggan mengetik nominal di bawah ini di aplikasinya.'}
        </p>
      </div>

      <div className="flex justify-center">
        <div className="rounded-2xl border border-border bg-white p-4">
          {qrisString ? (
            <QRCodeSVG value={qrisString} size={256} level="M" marginSize={2} aria-label="QRIS dengan nominal" />
          ) : (
            <div className="relative h-64 w-64">
              <Image src={qrisImage} alt="QRIS toko" fill className="object-contain" priority />
            </div>
          )}
        </div>
      </div>

      <div className="rounded-xl border border-primary/20 bg-primary-soft p-4">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-medium text-muted">Yang dibayar pelanggan</span>
          <span className="text-2xl font-bold text-primary tabular-nums">{formatCurrency(amount)}</span>
        </div>
        {uniqueCode > 0 && (
          <p className="mt-1 text-xs text-muted">
            Termasuk kode unik {formatCurrency(uniqueCode)}, karena ada pembayaran QRIS lain dengan nominal yang sama
            belum dikonfirmasi. Penjualan tetap tercatat {formatCurrency(amount - uniqueCode)}.
          </p>
        )}
        <p className="mt-2 font-mono text-xs text-muted">{transactionId}</p>
      </div>

      {onConfirm && (
        <div>
          <label htmlFor="qris-reference" className="block text-sm font-semibold text-fg">
            Kode referensi dari notifikasi pembayaran
          </label>
          <p className="mt-0.5 text-xs text-muted">
            Cek dana masuk {formatCurrency(amount)} di aplikasi merchant (bank/e-wallet), lalu ketik nomor referensinya.
            Cukup 6 karakter terakhir.
          </p>
          <input
            id="qris-reference"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            autoComplete="off"
            inputMode="text"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && ready && !loading) onConfirm(normalizeReference(reference))
            }}
            placeholder="Contoh: 7A21F9"
            className="mt-2 h-11 w-full border border-border-strong bg-white px-4 font-mono text-base uppercase tracking-wider text-fg focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/35"
          />
        </div>
      )}

      <ModalFooter className="border-t border-border pt-4">
        {onCancel && (
          <Button variant="outline" size="lg" onClick={onCancel}>
            Batal
          </Button>
        )}
        {onConfirm && (
          <Button
            variant="primary"
            size="xl"
            onClick={() => onConfirm(normalizeReference(reference))}
            disabled={!ready || loading}
          >
            {loading ? 'Memproses...' : 'Dana masuk, konfirmasi'}
          </Button>
        )}
      </ModalFooter>
    </div>
  )
}
