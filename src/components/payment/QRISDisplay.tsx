/**
 * QRIS payment: the store's QRIS (with the amount filled in when its text is known, migration 074), what the customer
 * pays, and the confirmation with the reference from the payment notification.
 */

'use client'

import { useState } from 'react'
import Image from 'next/image'
import { QRCodeSVG } from 'qrcode.react'
import { Button } from '@/components/ui/Button'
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

export function QRISDisplay({ qrisImage, qrisString, amount, uniqueCode = 0, transactionId, loading, onCancel, onConfirm }: QRISDisplayProps) {
  const [reference, setReference] = useState('')
  const ready = normalizeReference(reference).length >= 4

  return (
    <div className="space-y-4">
      <div className="text-center">
        <h2 className="text-lg font-bold text-gray-900 md:text-xl">Scan QRIS untuk bayar</h2>
        <p className="mt-1 text-sm text-gray-600">
          {qrisString ? 'Nominal sudah terisi di aplikasi pelanggan.' : 'Pelanggan mengetik nominal di bawah ini di aplikasinya.'}
        </p>
      </div>

      <div className="flex justify-center">
        <div className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm">
          {qrisString ? (
            <QRCodeSVG value={qrisString} size={256} level="M" marginSize={2} aria-label="QRIS dengan nominal" />
          ) : (
            <div className="relative h-64 w-64">
              <Image src={qrisImage} alt="QRIS toko" fill className="object-contain" priority />
            </div>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-[#0F5F56]/20 bg-[#F1F8F6] p-4">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-medium text-gray-700">Yang dibayar pelanggan</span>
          <span className="text-2xl font-bold text-[#0F5F56] tabular-nums">{formatCurrency(amount)}</span>
        </div>
        {uniqueCode > 0 && (
          <p className="mt-1 text-xs text-gray-700">
            Termasuk kode unik {formatCurrency(uniqueCode)}, karena ada pembayaran QRIS lain dengan nominal yang sama belum dikonfirmasi.
            Penjualan tetap tercatat {formatCurrency(amount - uniqueCode)}.
          </p>
        )}
        <p className="mt-2 font-mono text-xs text-gray-600">{transactionId}</p>
      </div>

      {onConfirm && (
        <div>
          <label htmlFor="qris-reference" className="block text-sm font-semibold text-gray-900">Kode referensi dari notifikasi pembayaran</label>
          <p className="mt-0.5 text-xs text-gray-600">
            Cek dana masuk {formatCurrency(amount)} di aplikasi merchant (bank/e-wallet), lalu ketik nomor referensinya. Cukup 6 karakter terakhir.
          </p>
          <input id="qris-reference" value={reference} onChange={(e) => setReference(e.target.value)} autoComplete="off" inputMode="text"
            onKeyDown={(e) => { if (e.key === 'Enter' && ready && !loading) onConfirm(normalizeReference(reference)) }}
            placeholder="Contoh: 7A21F9"
            className="mt-2 h-11 w-full border border-gray-300 bg-white px-4 font-mono text-base uppercase tracking-wider text-gray-900 focus:border-[#0F5F56] focus:outline-none focus:ring-2 focus:ring-[#8ECFC2]/35" />
        </div>
      )}

      <div className="flex gap-3">
        {onCancel && (
          <Button variant="secondary" size="lg" onClick={onCancel} className="flex-1">Batal</Button>
        )}
        {onConfirm && (
          <Button variant="primary" size="lg" onClick={() => onConfirm(normalizeReference(reference))} disabled={!ready || loading} className="flex-1">
            {loading ? 'Memproses...' : 'Dana masuk, konfirmasi'}
          </Button>
        )}
      </div>
    </div>
  )
}
