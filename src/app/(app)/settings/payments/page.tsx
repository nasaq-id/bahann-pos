'use client'

import { useState, useRef, useEffect, type ReactNode } from 'react'
import { isValidQris, qrisMerchant } from '@/lib/payment/qrisPayload'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Banner } from '@/components/ui/Banner'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { useToast } from '@/components/ui/Toast'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { Upload, Check } from 'lucide-react'
import { friendlyError } from '@/lib/errors/friendlyError'
import { PaymentMethodSwitches } from '@/components/payment/PaymentMethodSwitches'

type Section = 'bank' | 'ewallet' | 'qris'

/** Ways a store takes money besides cash: one card per method, each saved on its own (R15). */
export default function PaymentSettingsPage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const [errors, setErrors] = useState<Partial<Record<Section, string>>>({})
  const qrisInputRef = useRef<HTMLInputElement>(null)
  const [isDragging, setIsDragging] = useState(false)

  const utils = trpc.useUtils()
  const { data: settings, isLoading, refetch } = trpc.payments.getSettings.useQuery()

  const [bankForm, setBankForm] = useState({ bankName: '', accountNumber: '', accountHolder: '', isActive: true })
  const [ewalletForm, setEwalletForm] = useState({ phone: '', isActive: true })
  const [qrisForm, setQrisForm] = useState<{
    imageBase64: string
    merchantName: string
    isActive: boolean
    qrisPayload?: string | null
  }>({ imageBase64: '', merchantName: '', isActive: true })
  // What reading the QR in the chosen image found: the store's QRIS text, or nothing readable.
  const [qrisRead, setQrisRead] = useState<{
    state: 'idle' | 'reading' | 'ok' | 'unreadable'
    merchant?: string | null
    nmid?: string | null
  }>({ state: 'idle' })

  useEffect(() => {
    if (!settings) return
    setBankForm({
      bankName: settings.bankTransfer.bankName,
      accountNumber: settings.bankTransfer.accountNumber,
      accountHolder: settings.bankTransfer.accountHolder,
      isActive: settings.bankTransfer.isActive,
    })
    setEwalletForm({ phone: settings.ewallet.phone, isActive: settings.ewallet.isActive })
    setQrisForm({
      imageBase64: settings.qris.imageBase64,
      merchantName: settings.qris.merchantName,
      isActive: settings.qris.isActive,
    })
  }, [settings])

  const saved = (section: Section, message: string) => () => {
    refetch()
    // A method saved with its details may now be ready to switch on.
    void utils.payments.methodSwitches.invalidate()
    setErrors((e) => ({ ...e, [section]: undefined }))
    showToast(t(message), 'success')
  }
  const failed = (section: Section) => (e: unknown) => setErrors((x) => ({ ...x, [section]: friendlyError(e) }))

  const updateBank = trpc.payments.updateBankTransfer.useMutation({
    onSuccess: saved('bank', 'settings.payments.bank.saved'),
    onError: failed('bank'),
  })
  const updateEwallet = trpc.payments.updateEWallet.useMutation({
    onSuccess: saved('ewallet', 'settings.payments.ewallet.saved'),
    onError: failed('ewallet'),
  })
  const updateQRIS = trpc.payments.updateQRIS.useMutation({
    onSuccess: saved('qris', 'settings.payments.qris.saved'),
    onError: failed('qris'),
  })

  /** Reads the QR in the image, so checkout can fill in each sale's amount (migration 074). */
  async function readQrisText(file: File): Promise<string | null> {
    const holder = document.createElement('div')
    holder.id = `qris-read-${Date.now()}`
    holder.style.display = 'none'
    document.body.appendChild(holder)
    try {
      const { Html5Qrcode } = await import('html5-qrcode')
      const scanner = new Html5Qrcode(holder.id, { verbose: false })
      const text = await scanner.scanFile(file, false)
      scanner.clear()
      return text
    } catch {
      return null
    } finally {
      holder.remove()
    }
  }

  function handleQRISFile(file: File) {
    if (file.size > 2 * 1024 * 1024) {
      setErrors((x) => ({ ...x, qris: t('settings.payments.qris.tooBig') }))
      return
    }
    setErrors((x) => ({ ...x, qris: undefined }))
    const reader = new FileReader()
    reader.onload = () => setQrisForm((f) => ({ ...f, imageBase64: reader.result as string, qrisPayload: null }))
    reader.readAsDataURL(file)
    setQrisRead({ state: 'reading' })
    readQrisText(file).then((text) => {
      if (text && isValidQris(text)) {
        const m = qrisMerchant(text)
        setQrisForm((f) => ({ ...f, qrisPayload: text.trim(), merchantName: f.merchantName || m.name || '' }))
        setQrisRead({ state: 'ok', merchant: m.name, nmid: m.nmid })
      } else {
        setQrisRead({ state: 'unreadable' })
      }
    })
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setIsDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) handleQRISFile(file)
  }

  const bankConfigured = !!settings?.bankTransfer.accountNumber
  const ewalletConfigured = !!settings?.ewallet.phone
  const qrisConfigured = !!settings?.qris.imageBase64
  const status = (configured: boolean) => (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${configured ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning'}`}
    >
      {configured && <Check className="h-3.5 w-3.5" aria-hidden />}
      {configured ? t('settings.payments.active') : t('settings.payments.notSet')}
    </span>
  )
  const preview = (children: ReactNode) => (
    <div className="rounded-xl border border-border bg-surface-soft p-4">
      <p className="mb-2 text-xs font-semibold text-muted">{t('settings.payments.preview')}</p>
      {children}
    </div>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('settings.payments.title')} subtitle={t('settings.payments.subtitle')} />

      {isLoading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-surface-soft" />
          ))}
        </div>
      ) : (
        <>
          <PaymentMethodSwitches />

          {/* ── Bank transfer ── */}
          <SectionCard
            id="pay-bank"
            title={t('settings.payments.bank.title')}
            description={
              bankConfigured
                ? `${settings!.bankTransfer.bankName} · ${maskAccount(settings!.bankTransfer.accountNumber)}`
                : t('settings.payments.bank.body')
            }
            action={status(bankConfigured)}
          >
            <div className="space-y-4">
              {errors.bank && <Banner tone="danger">{errors.bank}</Banner>}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <Input
                  label={t('settings.payments.bank.name')}
                  value={bankForm.bankName}
                  onChange={(e) => setBankForm((f) => ({ ...f, bankName: e.target.value }))}
                  placeholder={t('settings.payments.bank.namePlaceholder')}
                  fullWidth
                />
                <Input
                  label={t('settings.payments.bank.number')}
                  inputMode="numeric"
                  value={bankForm.accountNumber}
                  onChange={(e) => setBankForm((f) => ({ ...f, accountNumber: e.target.value }))}
                  placeholder="1234567890"
                  fullWidth
                />
                <Input
                  label={t('settings.payments.bank.holder')}
                  value={bankForm.accountHolder}
                  onChange={(e) => setBankForm((f) => ({ ...f, accountHolder: e.target.value }))}
                  placeholder={t('settings.payments.bank.holderPlaceholder')}
                  fullWidth
                />
              </div>

              {(bankForm.bankName || bankForm.accountNumber || bankForm.accountHolder) &&
                preview(
                  <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
                    <div>
                      <p className="text-xs text-muted">{t('settings.payments.bank.name')}</p>
                      <p className="font-bold text-fg">{bankForm.bankName || '—'}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted">{t('settings.payments.bank.number')}</p>
                      <p className="font-mono font-bold tracking-wider text-fg">{bankForm.accountNumber || '—'}</p>
                    </div>
                    <div>
                      <p className="text-xs text-muted">{t('settings.payments.bank.holder')}</p>
                      <p className="font-semibold text-fg">{bankForm.accountHolder || '—'}</p>
                    </div>
                  </div>,
                )}

              <div className="flex justify-end">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => updateBank.mutate(bankForm)}
                  loading={updateBank.isPending}
                  disabled={!bankForm.bankName || !bankForm.accountNumber || !bankForm.accountHolder}
                >
                  {t('common.save')}
                </Button>
              </div>
            </div>
          </SectionCard>

          {/* ── E-wallet ── */}
          <SectionCard
            id="pay-ewallet"
            title={t('settings.payments.ewallet.title')}
            description={
              ewalletConfigured
                ? t('settings.payments.ewallet.number').replace('{phone}', settings!.ewallet.phone)
                : t('settings.payments.ewallet.body')
            }
            action={status(ewalletConfigured)}
          >
            <div className="space-y-4">
              {errors.ewallet && <Banner tone="danger">{errors.ewallet}</Banner>}
              <div className="md:max-w-sm">
                <Input
                  label={t('settings.payments.ewallet.phone')}
                  inputMode="tel"
                  value={ewalletForm.phone}
                  onChange={(e) => setEwalletForm((f) => ({ ...f, phone: e.target.value }))}
                  placeholder="08123456789"
                  fullWidth
                />
                <p className="mt-1 text-xs text-muted">{t('settings.payments.ewallet.hint')}</p>
              </div>

              {ewalletForm.phone &&
                preview(
                  <div className="flex gap-4 text-sm">
                    <div className="flex-1">
                      <p className="text-xs text-muted">GoPay</p>
                      <p className="font-mono font-bold text-fg">{ewalletForm.phone}</p>
                    </div>
                    <div className="flex-1">
                      <p className="text-xs text-muted">DANA</p>
                      <p className="font-mono font-bold text-fg">{ewalletForm.phone}</p>
                    </div>
                  </div>,
                )}

              <div className="flex justify-end">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => updateEwallet.mutate(ewalletForm)}
                  loading={updateEwallet.isPending}
                  disabled={!ewalletForm.phone}
                >
                  {t('common.save')}
                </Button>
              </div>
            </div>
          </SectionCard>

          {/* ── QRIS ── */}
          <SectionCard
            id="pay-qris"
            title={t('settings.payments.qris.title')}
            description={
              qrisConfigured
                ? t('settings.payments.qris.merchantLine').replace(
                    '{name}',
                    settings!.qris.merchantName || t('settings.payments.qris.store'),
                  )
                : t('settings.payments.qris.body')
            }
            action={status(qrisConfigured)}
          >
            <div className="space-y-4">
              {errors.qris && <Banner tone="danger">{errors.qris}</Banner>}

              <SectionCard title={t('settings.payments.qris.howTo')} collapsible className="shadow-none">
                <ul className="list-inside list-disc space-y-1 text-sm text-muted">
                  <li>{t('settings.payments.qris.howTo1')}</li>
                  <li>{t('settings.payments.qris.howTo2')}</li>
                  <li>{t('settings.payments.qris.howTo3')}</li>
                </ul>
              </SectionCard>

              <div className="md:max-w-sm">
                <Input
                  label={t('settings.payments.qris.merchant')}
                  value={qrisForm.merchantName}
                  onChange={(e) => setQrisForm((f) => ({ ...f, merchantName: e.target.value }))}
                  placeholder={t('settings.payments.qris.merchantPlaceholder')}
                  fullWidth
                />
              </div>

              {/* Drag & drop upload */}
              <div>
                <p className="mb-2 text-sm font-semibold text-muted">{t('settings.payments.qris.image')}</p>
                <input
                  ref={qrisInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/jpg"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) handleQRISFile(f)
                  }}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => qrisInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setIsDragging(true)
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={onDrop}
                  className={`flex w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-4 transition-colors md:p-6 ${
                    isDragging
                      ? 'border-primary bg-primary-soft'
                      : 'border-border-strong hover:border-primary hover:bg-surface-soft'
                  }`}
                >
                  <Upload className="h-6 w-6 text-muted md:h-8 md:w-8" aria-hidden />
                  <span className="text-sm font-medium text-fg">{t('settings.payments.qris.drop')}</span>
                  <span className="text-xs text-muted">{t('settings.payments.qris.dropHint')}</span>
                </button>
              </div>

              {(qrisForm.imageBase64 || settings?.qris.imageBase64) && (
                <div className="flex flex-col items-center gap-2">
                  <div className="rounded-xl border border-border bg-white p-4 shadow-sm">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrisForm.imageBase64 || settings?.qris.imageBase64}
                      alt={t('settings.payments.qris.previewAlt')}
                      className="h-56 w-56 object-contain"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted">
                      {qrisForm.imageBase64
                        ? t('settings.payments.qris.newImage')
                        : t('settings.payments.qris.savedImage')}
                    </span>
                    {qrisForm.imageBase64 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-danger"
                        onClick={() => setQrisForm((f) => ({ ...f, imageBase64: '' }))}
                      >
                        {t('settings.payments.qris.remove')}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {/* Whether checkout can fill in the amount */}
              {qrisRead.state === 'reading' && (
                <p className="text-xs text-muted">{t('settings.payments.qris.reading')}</p>
              )}
              {qrisRead.state === 'ok' && (
                <p className="rounded-xl border border-primary/20 bg-primary-soft px-3 py-2 text-xs text-primary-hover">
                  <span className="font-semibold">
                    {t('settings.payments.qris.read')}
                    {qrisRead.merchant ? `: ${qrisRead.merchant}` : ''}
                    {qrisRead.nmid ? ` · NMID ${qrisRead.nmid}` : ''}.
                  </span>{' '}
                  {t('settings.payments.qris.readBody')}
                </p>
              )}
              {qrisRead.state === 'unreadable' && (
                <Banner tone="warning">{t('settings.payments.qris.unreadable')}</Banner>
              )}
              {qrisRead.state === 'idle' && settings?.qris.imageBase64 && (
                <p className="text-xs text-muted">
                  {settings.qris.hasPayload ? t('settings.payments.qris.autoOn') : t('settings.payments.qris.autoOff')}
                </p>
              )}

              <div className="flex justify-end">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => updateQRIS.mutate(qrisForm)}
                  loading={updateQRIS.isPending}
                  disabled={!qrisForm.imageBase64 || qrisRead.state === 'reading'}
                >
                  {t('settings.payments.qris.save')}
                </Button>
              </div>
            </div>
          </SectionCard>
        </>
      )}
    </div>
  )
}

function maskAccount(num: string) {
  if (!num || num.length < 5) return num
  return num.slice(0, 3) + '·'.repeat(num.length - 5) + num.slice(-2)
}
