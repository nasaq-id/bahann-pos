/**
 * Bank Transfer Display Component
 *
 * Shows bank account details for manual transfer
 */

'use client'

import { useState, useEffect } from 'react'
import { AlertTriangle, Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { ModalFooter } from '@/components/ui/ModalFooter'

interface BankTransferDisplayProps {
  bankAccount?: Record<string, unknown> | null
  amount: number
  transactionId: string
  expiresAt?: Date
  onCancel?: () => void
  onConfirm?: () => void
}

export function BankTransferDisplay({
  bankAccount,
  amount,
  transactionId,
  expiresAt,
  onCancel,
  onConfirm,
}: BankTransferDisplayProps) {
  const [copied, setCopied] = useState<string | null>(null)
  const [timeRemaining, setTimeRemaining] = useState<string>('')

  useEffect(() => {
    if (!expiresAt) return

    const interval = setInterval(() => {
      const now = new Date()
      const remaining = expiresAt.getTime() - now.getTime()

      if (remaining <= 0) {
        setTimeRemaining('Expired')
        clearInterval(interval)
      } else {
        const hours = Math.floor(remaining / (1000 * 60 * 60))
        const minutes = Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60))
        setTimeRemaining(`${hours} jam ${minutes} menit`)
      }
    }, 1000)

    return () => clearInterval(interval)
  }, [expiresAt])

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text)
    setCopied(field)
    setTimeout(() => setCopied(null), 2000)
  }

  if (!bankAccount) {
    return (
      <div className="text-center py-4 md:py-8">
        <p className="text-red-600">Data rekening bank tidak ditemukan</p>
      </div>
    )
  }

  const bankName = String(bankAccount.bankName || '-')
  const accountNumber = String(bankAccount.accountNumber || '-')
  const accountHolder = String(bankAccount.accountHolder || '-')

  return (
    <div className="space-y-4">
      {/* Bank Account Info */}
      <div className="rounded-xl bg-primary p-4 text-white md:p-5">
        <div className="space-y-4">
          {/* Bank Name */}
          <div>
            <p className="mb-1 text-sm text-white/85">Nama Bank</p>
            <p className="text-base md:text-2xl font-bold">{bankName}</p>
          </div>

          {/* Account Number */}
          <div>
            <p className="mb-1 text-sm text-white/85">Nomor Rekening</p>
            <div className="flex items-center justify-between bg-white/10 rounded-lg p-3">
              <p className="text-sm md:text-xl font-mono font-bold tracking-wider">{accountNumber}</p>
              <button
                onClick={() => copyToClipboard(accountNumber, 'account')}
                className="inline-flex items-center gap-1.5 min-h-10 rounded-full bg-white/20 px-3 transition-colors hover:bg-white/30"
              >
                {copied === 'account' ? (
                  <>
                    <Check className="w-4 h-4" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" /> Copy
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Account Holder */}
          <div>
            <p className="mb-1 text-sm text-white/85">Atas Nama</p>
            <p className="text-xs md:text-lg font-semibold">{accountHolder}</p>
          </div>
        </div>
      </div>

      {/* Payment Amount */}
      <div className="rounded-xl border border-border bg-surface-soft p-4">
        <p className="text-sm font-medium text-muted mb-2">Jumlah Transfer</p>
        <div className="flex items-center justify-between">
          <p className="text-2xl font-bold tabular-nums text-fg md:text-3xl">
            {new Intl.NumberFormat('id-ID', {
              style: 'currency',
              currency: 'IDR',
              minimumFractionDigits: 0,
            }).format(amount)}
          </p>
          <button
            onClick={() => copyToClipboard(amount.toString(), 'amount')}
            className="inline-flex items-center gap-1.5 min-h-10 rounded-full border border-border bg-white px-4 font-medium text-fg transition-colors hover:bg-surface-muted"
          >
            {copied === 'amount' ? (
              <>
                <Check className="w-4 h-4" /> Copied
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" /> Copy
              </>
            )}
          </button>
        </div>
        <p className="text-xs text-muted mt-2">Transfer dengan nominal EXACT (tidak lebih, tidak kurang)</p>
      </div>

      {/* Transaction Info */}
      <div className="space-y-2 rounded-xl bg-surface-soft p-4">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-muted">ID Transaksi</span>
          <span className="text-sm font-mono text-fg">{transactionId}</span>
        </div>

        {expiresAt && (
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-muted">Berlaku hingga</span>
            <span className={`text-sm font-semibold ${timeRemaining === 'Expired' ? 'text-danger' : 'text-success'}`}>
              {timeRemaining || 'Calculating...'}
            </span>
          </div>
        )}
      </div>

      {/* Instructions */}
      <details className="rounded-xl border border-border p-4">
        <summary className="cursor-pointer font-semibold text-fg">Cara pembayaran</summary>
        <ol className="mt-3 space-y-2 text-sm text-muted">
          <li className="flex gap-2">
            <span className="font-bold">1.</span>
            <span>Buka aplikasi mobile banking atau internet banking Anda</span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">2.</span>
            <span>Pilih menu &quot;Transfer&quot; atau &quot;Transfer Antar Bank&quot;</span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">3.</span>
            <span>
              Masukkan nomor rekening: <strong>{accountNumber}</strong>
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">4.</span>
            <span>
              Pastikan nama penerima: <strong>{accountHolder}</strong>
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">5.</span>
            <span>
              Masukkan nominal transfer:{' '}
              <strong>
                {new Intl.NumberFormat('id-ID', {
                  style: 'currency',
                  currency: 'IDR',
                  minimumFractionDigits: 0,
                }).format(amount)}
              </strong>
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">6.</span>
            <span>
              Isi berita transfer dengan: <strong>{transactionId}</strong>
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">7.</span>
            <span>Konfirmasi dan selesaikan transfer</span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">8.</span>
            <span>Screenshot atau simpan bukti transfer</span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">9.</span>
            <span>Tunjukkan bukti transfer ke kasir untuk konfirmasi</span>
          </li>
        </ol>
      </details>

      {/* Important Notice */}
      <div className="rounded-xl border border-warning-border bg-warning-bg p-4">
        <h4 className="mb-2 flex items-center gap-1.5 font-semibold text-warning-fg">
          <AlertTriangle className="h-4 w-4" /> Penting:
        </h4>
        <ul className="space-y-1 text-sm text-warning-fg">
          <li>• Transfer harus EXACT sesuai nominal yang tertera</li>
          <li>• Sertakan ID transaksi di berita transfer</li>
          <li>• Simpan bukti transfer untuk konfirmasi</li>
          <li>• Pembayaran akan diverifikasi manual oleh kasir</li>
        </ul>
      </div>

      {/* Action Buttons */}
      <ModalFooter className="border-t border-border pt-4">
        {onCancel && (
          <Button variant="outline" size="lg" onClick={onCancel}>
            Batal
          </Button>
        )}
        {onConfirm && (
          <Button variant="primary" size="lg" onClick={onConfirm}>
            Sudah Transfer - Konfirmasi
          </Button>
        )}
      </ModalFooter>
    </div>
  )
}
