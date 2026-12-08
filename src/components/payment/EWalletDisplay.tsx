'use client'

import { useState, useEffect } from 'react'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { trpc } from '@/lib/trpc/client'

interface EWalletDisplayProps {
  amount: number
  transactionId: string
  expiresAt?: Date
  onCancel?: () => void
  onConfirm?: () => void
}

const WALLETS = [
  { name: 'GoPay', dot: 'bg-green-500', color: 'from-green-500 to-green-600' },
  { name: 'DANA', dot: 'bg-blue-500', color: 'from-blue-500 to-blue-600' },
]

export function EWalletDisplay({ amount, transactionId, expiresAt, onCancel, onConfirm }: EWalletDisplayProps) {
  const { data: settings } = trpc.payments.getSettings.useQuery()
  const ewalletPhone = settings?.ewallet.phone || process.env.NEXT_PUBLIC_SUPPORT_WA || '-'

  const [copied, setCopied] = useState<string | null>(null)
  const [timeRemaining, setTimeRemaining] = useState<string>('')
  const [selectedWallet, setSelectedWallet] = useState<string>('GoPay')

  useEffect(() => {
    if (!expiresAt) return
    const interval = setInterval(() => {
      const remaining = expiresAt.getTime() - Date.now()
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

  const wallet = WALLETS.find((w) => w.name === selectedWallet)!

  return (
    <div className="space-y-4">
      {/* Wallet Selector */}
      <div className="flex gap-3">
        {WALLETS.map((w) => (
          <button
            key={w.name}
            onClick={() => setSelectedWallet(w.name)}
            className={`flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full border font-semibold text-sm transition-all ${
              selectedWallet === w.name
                ? 'border-primary bg-primary-soft text-primary'
                : 'border-border bg-white text-muted hover:border-border-strong'
            }`}
          >
            <span className={`h-2.5 w-2.5 rounded-full ${w.dot}`} /> {w.name}
          </button>
        ))}
      </div>

      {/* Phone Number Card */}
      <div className="rounded-xl bg-primary p-4 text-white md:p-5">
        <div className="space-y-4">
          <div>
            <p className="mb-1 text-sm text-white/85">Kirim ke nomor {selectedWallet}</p>
            <div className="flex items-center justify-between bg-white/10 rounded-lg p-3">
              <p className="text-base md:text-2xl font-mono font-bold tracking-wider">{ewalletPhone}</p>
              <button
                onClick={() => copyToClipboard(ewalletPhone, 'phone')}
                className="inline-flex items-center gap-1.5 min-h-10 rounded-full bg-white/20 px-3 transition-colors hover:bg-white/30 text-sm"
              >
                {copied === 'phone' ? (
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
        </div>
      </div>

      {/* Amount */}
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
        <p className="text-xs text-muted mt-2">Transfer dengan nominal EXACT</p>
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
        <summary className="cursor-pointer font-semibold text-fg">Cara pembayaran ({selectedWallet})</summary>
        <ol className="mt-3 space-y-2 text-sm text-muted">
          <li className="flex gap-2">
            <span className="font-bold">1.</span>
            <span>Buka aplikasi {selectedWallet} di HP Anda</span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">2.</span>
            <span>Pilih menu "Kirim" atau "Transfer"</span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">3.</span>
            <span>
              Masukkan nomor: <strong>{ewalletPhone}</strong>
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">4.</span>
            <span>
              Masukkan nominal:{' '}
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
            <span className="font-bold">5.</span>
            <span>
              Isi catatan/berita: <strong>{transactionId}</strong>
            </span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">6.</span>
            <span>Konfirmasi dan selesaikan transfer</span>
          </li>
          <li className="flex gap-2">
            <span className="font-bold">7.</span>
            <span>Tunjukkan bukti transfer ke kasir</span>
          </li>
        </ol>
      </details>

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
