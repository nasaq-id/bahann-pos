'use client'

import { useState, useEffect, useRef, type ReactNode } from 'react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { Banner } from '@/components/ui/Banner'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { CONTRACT_PLAN } from '@/lib/plans'
import {
  Gift,
  CreditCard,
  ClipboardList,
  CheckCircle,
  Check,
  Upload,
  Clock,
  XCircle,
  Image as ImageIcon,
  Copy,
  ExternalLink,
  PartyPopper,
} from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { friendlyError } from '@/lib/errors/friendlyError'

const PLANS = [
  {
    value: 'free',
    label: 'Gratis',
    price: 0,
    color: 'bg-surface-soft text-muted',
    features: ['1 Outlet', '1 Kasir', 'POS Dasar', 'Maks. 100 transaksi/bulan', 'Laporan Harian', 'Tanpa kartu kredit'],
  },
  {
    value: 'warung',
    label: 'Warung',
    price: 99000,
    color: 'bg-primary-soft text-primary-hover',
    popular: true,
    features: [
      '1 Outlet',
      '2 Kasir',
      'Transaksi Tidak Terbatas',
      'POS + Inventori',
      'Laporan Harian & Mingguan',
      'Mode Offline',
      'Support WhatsApp',
    ],
  },
  {
    value: 'starter',
    label: 'Starter',
    price: 299000,
    color: 'bg-info-bg text-info',
    features: [
      '1 Outlet',
      '3 Pengguna',
      'Fitur POS Lengkap',
      'Inventori Lanjutan',
      'Laporan + Ekspor',
      'Mode Offline',
      'Support Email & WA',
      'Backup Cloud',
    ],
  },
  {
    value: 'professional',
    label: 'Professional',
    price: 1200000,
    color: 'bg-primary text-white',
    features: [
      '3 Outlet',
      '10 Pengguna',
      'Semua Fitur Starter',
      'Multi-outlet Inventori',
      'Audit Log',
      'Akses API',
      'Laporan Kustom',
      'Support Prioritas',
      'Integrasi QRIS',
    ],
  },
  {
    value: 'business',
    label: 'Business',
    price: 0,
    priceLabel: 'Hubungi Kami',
    color: 'bg-warning-bg text-warning',
    features: [
      'Outlet Tidak Terbatas',
      'Pengguna Tidak Terbatas',
      'Semua Fitur Pro',
      'API Access',
      'Custom Integrasi',
      'SLA 99.9%',
    ],
  },
  {
    value: 'enterprise',
    label: 'Enterprise',
    price: 0,
    priceLabel: 'Hubungi Kami',
    color: 'bg-fg text-white',
    features: [
      'Semua Fitur Business',
      'White-label',
      'On-premise Option',
      'Training Tim',
      'Custom SLA',
      'Account Manager',
    ],
  },
] as const

function PlanBadge({ plan }: { plan: string }) {
  const p = PLANS.find((p) => p.value === plan) || PLANS[0]
  return <span className={`px-2.5 py-1 text-xs font-bold rounded-full ${p.color}`}>{p.label}</span>
}

function fmtRupiah(n: number) {
  return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(n)
}

const STATUS_STYLE: Record<string, { icon: ReactNode; label: string; color: string }> = {
  pending: {
    icon: <Clock className="h-4 w-4" aria-hidden />,
    label: 'subscriptions.status.pending',
    color: 'text-warning bg-warning-bg border-warning/30',
  },
  approved: {
    icon: <CheckCircle className="h-4 w-4" aria-hidden />,
    label: 'subscriptions.status.approved',
    color: 'text-success bg-success-bg border-success/30',
  },
  rejected: {
    icon: <XCircle className="h-4 w-4" aria-hidden />,
    label: 'subscriptions.status.rejected',
    color: 'text-danger bg-danger-bg border-danger/30',
  },
}

/** A link that looks like the kit's buttons (the kit Button is a <button>). */
const linkButton = {
  primary:
    'inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-full border border-primary-hover bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-hover',
  outline:
    'inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-full border border-border bg-white px-4 py-2 text-sm font-medium text-muted transition-colors hover:text-primary',
}

/** A copy-to-clipboard icon button with a tick once copied. */
function CopyButton({ copied, onCopy }: { copied: boolean; onCopy: () => void }) {
  const { t } = useLanguage()
  return (
    <Button variant="ghost" size="icon" onClick={onCopy} aria-label={t('subscriptions.copy')}>
      {copied ? (
        <CheckCircle className="h-4 w-4 text-success" aria-hidden />
      ) : (
        <Copy className="h-4 w-4 text-muted" aria-hidden />
      )}
    </Button>
  )
}

// ─── Billing History ───────────────────────────────────────────────────────────
function BillingHistory() {
  const { t } = useLanguage()
  const { data: history, isLoading } = trpc.users.getBillingHistory.useQuery()
  if (isLoading || !history || history.length === 0) return null

  return (
    <SectionCard title={t('subscriptions.history.title')}>
      <ul className="divide-y divide-border">
        {history.map((item) => (
          <li key={item.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
            <div className="mt-0.5 shrink-0 text-muted">
              {item.is_trial ? (
                <Gift className="h-5 w-5" aria-hidden />
              ) : item.amount && item.amount > 0 ? (
                <CreditCard className="h-5 w-5" aria-hidden />
              ) : (
                <ClipboardList className="h-5 w-5" aria-hidden />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <PlanBadge plan={item.plan} />
                {item.previous_plan && item.previous_plan !== item.plan && (
                  <span className="text-xs text-muted">
                    {t('subscriptions.history.from').replace(
                      '{plan}',
                      PLANS.find((p) => p.value === item.previous_plan)?.label || item.previous_plan,
                    )}
                  </span>
                )}
                {item.is_trial && (
                  <span className="rounded-full bg-info-bg px-2 py-0.5 text-xs font-semibold text-info">Trial</span>
                )}
              </div>
              {item.note && <p className="mt-1 text-xs text-muted">{item.note}</p>}
            </div>
            <div className="shrink-0 text-right">
              {item.amount && item.amount > 0 ? (
                <p className="text-sm font-semibold text-fg tabular-nums">{fmtRupiah(item.amount)}</p>
              ) : (
                <p className="text-sm font-semibold text-success">{t('subscriptions.free')}</p>
              )}
              <p className="mt-0.5 text-xs text-muted">
                {new Date(item.created_at).toLocaleDateString('id-ID', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </SectionCard>
  )
}

// ─── User Self-Service View ────────────────────────────────────────────────────
function UserUpgradeView() {
  const { t } = useLanguage()
  const { data: planData, isLoading, refetch: refetchPlan } = trpc.auth.getPlan.useQuery()
  const { data: myRequests, refetch: refetchRequests } = trpc.paymentRequests.myRequests.useQuery()
  const { data: paymentConfig } = trpc.paymentRequests.paymentConfig.useQuery()
  const createMutation = trpc.paymentRequests.create.useMutation({ onSuccess: () => refetchRequests() })
  const uploadMutation = trpc.paymentRequests.uploadProof.useMutation({ onSuccess: () => refetchRequests() })
  const checkPaymentMutation = trpc.paymentRequests.checkMyPayment.useMutation()
  const previewAmountMutation = trpc.paymentRequests.previewCryptoAmount.useMutation()
  const previewBankMutation = trpc.paymentRequests.previewBankAmount.useMutation()

  const currentPlan = planData?.plan || 'free'
  const currentIndex = PLANS.findIndex((p) => p.value === currentPlan)
  const pendingRequest = myRequests?.find((r) => r.status === 'pending')

  const [checkoutPlan, setCheckoutPlan] = useState<string | null>(null)
  const [paymentMethod, setPaymentMethod] = useState<'bank_transfer' | 'qris' | 'crypto'>('bank_transfer')
  const [cryptoToken, setCryptoToken] = useState<'usdc' | 'usdt' | 'sol'>('usdc')
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [copied, setCopied] = useState<string | null>(null)
  const [successModal, setSuccessModal] = useState<{ plan: string } | null>(null)
  const [previewAmount, setPreviewAmount] = useState<number | null>(null)
  const [bankUniqueAmount, setBankUniqueAmount] = useState<number | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const prevPendingRef = useRef<string | null>(null)

  // Auto-poll every 15s when there's a pending crypto request — triggers on-chain check
  useEffect(() => {
    if (!pendingRequest) return
    const isCryptoPending = !!pendingRequest.cryptoToken
    const interval = setInterval(async () => {
      if (isCryptoPending) {
        try {
          await checkPaymentMutation.mutateAsync()
        } catch {
          /* ignore */
        }
      }
      refetchRequests()
    }, 15000)
    return () => clearInterval(interval)
  }, [pendingRequest, refetchRequests]) // eslint-disable-line react-hooks/exhaustive-deps

  // Detect when a pending request gets approved
  useEffect(() => {
    if (pendingRequest) {
      prevPendingRef.current = pendingRequest.id
    } else if (prevPendingRef.current && myRequests) {
      const justApproved = myRequests.find((r) => r.id === prevPendingRef.current && r.status === 'approved')
      if (justApproved) {
        setSuccessModal({ plan: justApproved.plan })
        refetchPlan()
      }
      prevPendingRef.current = null
    }
  }, [pendingRequest, myRequests, refetchPlan])

  const bankName = paymentConfig?.bank?.name || ''
  const bankAcct = paymentConfig?.bank?.account || ''
  const bankHolder = paymentConfig?.bank?.holder || ''
  const waNumber = paymentConfig?.supportWa || ''
  const qrisImageUrl = paymentConfig?.qrisImageUrl || ''

  const checkoutPlanData = PLANS.find((p) => p.value === checkoutPlan)
  const isCrypto = paymentMethod === 'crypto'
  const cryptoPriceUsd = checkoutPlan ? paymentConfig?.crypto?.prices?.[checkoutPlan] : null
  const actualPaymentMethod = isCrypto ? (`crypto_${cryptoToken}` as const) : paymentMethod

  useEffect(() => {
    if (!checkoutPlan || !isCrypto) {
      setPreviewAmount(null)
      return
    }
    setPreviewAmount(null)
    previewAmountMutation
      .mutateAsync({
        plan: checkoutPlan as any,
        token: cryptoToken,
      })
      .then((r) => setPreviewAmount(r.cryptoAmount))
      .catch(() => {})
  }, [checkoutPlan, cryptoToken, isCrypto]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!checkoutPlan || isCrypto) {
      setBankUniqueAmount(null)
      return
    }
    setBankUniqueAmount(null)
    previewBankMutation
      .mutateAsync({
        plan: checkoutPlan as any,
      })
      .then((r) => setBankUniqueAmount(r.uniqueAmount))
      .catch(() => {})
  }, [checkoutPlan, paymentMethod, isCrypto]) // eslint-disable-line react-hooks/exhaustive-deps

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text)
    setCopied(key)
    setTimeout(() => setCopied(null), 2000)
  }

  const handleUpgradeClick = (planValue: string) => {
    if (pendingRequest) return
    setCheckoutPlan(planValue)
  }

  const handleSubmitRequest = async () => {
    if (!checkoutPlan || !checkoutPlanData) return
    try {
      const result = await createMutation.mutateAsync({
        plan: checkoutPlan as any,
        amount: bankUniqueAmount || (checkoutPlanData.price as number),
        paymentMethod: actualPaymentMethod as any,
        ...(isCrypto && previewAmount ? { cryptoAmount: previewAmount } : {}),
        ...(!isCrypto && bankUniqueAmount ? { uniqueAmount: bankUniqueAmount } : {}),
      })
      if (result.waNotifLink) {
        window.open(result.waNotifLink, '_blank')
      }
    } catch {
      /* error shown via mutation state */
    }
  }

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>, requestId: string) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) {
      setUploadError(t('subscriptions.proof.tooBig'))
      return
    }
    setUploadError('')

    setUploading(true)
    try {
      const reader = new FileReader()
      reader.onload = async () => {
        const base64 = (reader.result as string).split(',')[1]
        await uploadMutation.mutateAsync({
          requestId,
          proofBase64: base64,
          fileName: file.name,
        })
        setUploading(false)
      }
      reader.readAsDataURL(file)
    } catch {
      setUploading(false)
    }
  }

  if (isLoading) return <p className="py-16 text-center text-sm text-muted">{t('common.loading')}</p>

  const closeCheckout = () => {
    setCheckoutPlan(null)
    setPreviewAmount(null)
    setBankUniqueAmount(null)
  }
  const tokenDigits = (token: string, sol: number) => (token === 'sol' ? sol : 4)
  // The first plan above the current one is the suggested next step: its button is the page's one primary.
  const nextPlan = PLANS.find((p, i) => i > currentIndex && p.value !== 'enterprise')?.value
  const amountBox = (label: string, value: number | null, copyKey: string, note: string) => (
    <div className="mt-3 rounded-lg border border-primary/20 bg-primary-soft p-3">
      <p className="text-xs text-primary-hover">{label}</p>
      {value ? (
        <div className="flex items-center gap-1">
          <span className="text-lg font-bold text-fg tabular-nums">{fmtRupiah(value)}</span>
          <CopyButton copied={copied === copyKey} onCopy={() => copyToClipboard(value.toString(), copyKey)} />
        </div>
      ) : (
        <p className="animate-pulse text-sm text-muted">{t('subscriptions.checkout.computing')}</p>
      )}
      <p className="mt-1 text-xs text-primary-hover">{note}</p>
    </div>
  )

  return (
    <div className="space-y-4 md:space-y-6">
      <Modal
        isOpen={!!successModal}
        onClose={() => setSuccessModal(null)}
        title={t('subscriptions.success.title')}
        size="sm"
        footer={
          <ModalFooter>
            <Button variant="primary" onClick={() => setSuccessModal(null)}>
              {t('subscriptions.success.ok')}
            </Button>
          </ModalFooter>
        }
      >
        <div className="flex flex-col items-center gap-2 text-center">
          <PartyPopper className="h-8 w-8 text-primary" aria-hidden />
          <p className="text-sm text-muted">{t('subscriptions.success.body')}</p>
          {successModal && <PlanBadge plan={successModal.plan} />}
        </div>
      </Modal>

      <PageHeader
        title={t('subscriptions.title')}
        subtitle={t('subscriptions.subtitle')}
        action={
          <div className="flex items-center gap-2 rounded-full border border-border bg-white px-4 py-2">
            <span className="text-sm text-muted">{t('subscriptions.activePlan')}</span>
            <PlanBadge plan={currentPlan} />
          </div>
        }
      />

      {uploadError && (
        <Banner tone="danger" onDismiss={() => setUploadError('')}>
          {uploadError}
        </Banner>
      )}

      {/* A request waiting for payment or for the admin */}
      {pendingRequest && (
        <Banner
          tone="warning"
          title={pendingRequest.cryptoToken ? t('subscriptions.pending.crypto') : t('subscriptions.pending.fiat')}
        >
          <p className="mt-1 flex flex-wrap items-center gap-2">
            <PlanBadge plan={pendingRequest.plan} />
            {!pendingRequest.cryptoToken && (
              <span>
                {fmtRupiah(pendingRequest.amount)} ·{' '}
                {new Date(pendingRequest.createdAt).toLocaleDateString('id-ID', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            )}
          </p>

          {pendingRequest.cryptoToken && pendingRequest.cryptoAmount && paymentConfig?.crypto?.walletAddress ? (
            <div className="mt-3 space-y-3">
              <div className="flex justify-center">
                <div className="rounded-xl border border-border bg-white p-2.5">
                  <QRCodeSVG
                    value={paymentConfig!.crypto.walletAddress}
                    size={120}
                    level="M"
                    bgColor="#ffffff"
                    fgColor="#000000"
                  />
                </div>
              </div>
              <div>
                <p className="mb-1 text-xs">
                  {t('subscriptions.crypto.sendTo').replace('{token}', pendingRequest.cryptoToken.toUpperCase())}
                </p>
                <div className="flex items-center gap-1">
                  <code className="flex-1 break-all rounded-lg border border-border bg-white px-2 py-1.5 font-mono text-xs text-fg">
                    {paymentConfig!.crypto.walletAddress}
                  </code>
                  <CopyButton
                    copied={copied === 'pw'}
                    onCopy={() => copyToClipboard(paymentConfig!.crypto.walletAddress, 'pw')}
                  />
                </div>
              </div>
              <div>
                <p className="text-xs">
                  {t('subscriptions.crypto.exactAmount').replace('{token}', pendingRequest.cryptoToken.toUpperCase())}
                </p>
                <div className="flex items-center gap-1">
                  <span className="text-lg font-bold tabular-nums">
                    {pendingRequest.cryptoAmount?.toFixed(tokenDigits(pendingRequest.cryptoToken, 6))}
                  </span>
                  <CopyButton
                    copied={copied === 'pa'}
                    onCopy={() =>
                      copyToClipboard(
                        pendingRequest.cryptoAmount!.toFixed(tokenDigits(pendingRequest.cryptoToken!, 6)),
                        'pa',
                      )
                    }
                  />
                </div>
              </div>
              <p className="text-xs">{t('subscriptions.crypto.autoVerify')}</p>
            </div>
          ) : (
            !pendingRequest.cryptoToken &&
            (pendingRequest.proofUrl ? (
              <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium">
                <ImageIcon className="h-4 w-4" aria-hidden />
                {t('subscriptions.proof.uploaded')}
              </p>
            ) : (
              <div className="mt-3">
                <input
                  type="file"
                  ref={fileInputRef}
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleFileUpload(e, pendingRequest.id)}
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  loading={uploading}
                  iconLeft={<Upload className="h-4 w-4" aria-hidden />}
                >
                  {t('subscriptions.proof.upload')}
                </Button>
              </div>
            ))
          )}
        </Banner>
      )}

      {/* Checkout */}
      <Modal
        isOpen={!!(checkoutPlan && checkoutPlanData && !pendingRequest)}
        onClose={closeCheckout}
        title={checkoutPlanData ? t('subscriptions.checkout.title').replace('{plan}', checkoutPlanData.label) : ''}
        description={
          checkoutPlanData && 'price' in checkoutPlanData && checkoutPlanData.price > 0
            ? t('subscriptions.perMonth').replace('{price}', fmtRupiah(checkoutPlanData.price as number))
            : t('subscriptions.contactForPrice')
        }
        size="md"
        footer={
          <ModalFooter>
            <Button variant="outline" onClick={closeCheckout}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              onClick={handleSubmitRequest}
              loading={createMutation.isPending}
              disabled={(isCrypto && !previewAmount) || (!isCrypto && !bankUniqueAmount)}
            >
              {isCrypto ? t('subscriptions.checkout.sentCrypto') : t('subscriptions.checkout.sentTransfer')}
            </Button>
          </ModalFooter>
        }
      >
        <div className="space-y-4">
          {createMutation.error && <Banner tone="danger">{friendlyError(createMutation.error)}</Banner>}

          <div>
            <p className="mb-2 text-sm font-semibold text-muted">{t('subscriptions.checkout.method')}</p>
            <div
              role="radiogroup"
              aria-label={t('subscriptions.checkout.method')}
              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
            >
              {[
                { key: 'bank_transfer' as const, label: t('subscriptions.method.bank') },
                { key: 'qris' as const, label: 'QRIS' },
                ...(paymentConfig?.crypto?.enabled && cryptoPriceUsd
                  ? [{ key: 'crypto' as const, label: 'Crypto' }]
                  : []),
              ].map((m) => (
                <button
                  key={m.key}
                  type="button"
                  role="radio"
                  aria-checked={paymentMethod === m.key}
                  onClick={() => setPaymentMethod(m.key)}
                  className={`min-h-11 rounded-xl border-2 px-3 py-2 text-sm font-semibold transition-colors ${
                    paymentMethod === m.key
                      ? 'border-primary bg-primary-soft text-primary-hover'
                      : 'border-border text-muted hover:border-border-strong'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {paymentMethod === 'bank_transfer' && bankAcct && (
            <div className="rounded-xl border border-border bg-surface-soft p-4">
              <p className="text-xs text-muted">
                {t('subscriptions.bank.transferTo')} · {bankName}
              </p>
              <div className="flex items-center gap-1">
                <p className="text-lg font-bold tracking-wider text-fg">{bankAcct}</p>
                <CopyButton copied={copied === 'bank-acct'} onCopy={() => copyToClipboard(bankAcct, 'bank-acct')} />
              </div>
              <p className="text-xs text-muted">{t('subscriptions.bank.holder').replace('{name}', bankHolder)}</p>
              {amountBox(t('subscriptions.bank.amount'), bankUniqueAmount, 'bank-amount', t('subscriptions.exactNote'))}
            </div>
          )}

          {paymentMethod === 'qris' && (
            <div className="rounded-xl border border-border bg-surface-soft p-4 text-center">
              <p className="mb-2 text-sm text-muted">{t('subscriptions.qris.scan')}</p>
              {qrisImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={qrisImageUrl}
                  alt="QRIS"
                  className="mx-auto h-48 w-48 rounded-lg border border-border bg-white object-contain p-2"
                />
              ) : (
                <div className="mx-auto flex h-48 w-48 items-center justify-center rounded-lg border border-border bg-white">
                  <p className="text-xs text-muted">{t('subscriptions.qris.notSet')}</p>
                </div>
              )}
              {amountBox(t('subscriptions.qris.amount'), bankUniqueAmount, 'qris-amount', t('subscriptions.exactNote'))}
            </div>
          )}

          {isCrypto && paymentConfig?.crypto?.walletAddress && cryptoPriceUsd && (
            <div className="space-y-4 rounded-xl border border-border bg-surface-soft p-4">
              <SegmentedControl
                label={t('subscriptions.crypto.token')}
                value={cryptoToken}
                onChange={setCryptoToken}
                className="w-full [&>button]:flex-1"
                options={(['usdc', 'usdt', 'sol'] as const).map((token) => ({
                  value: token,
                  label: token.toUpperCase(),
                }))}
              />
              <div className="flex flex-col items-center gap-3">
                <div className="rounded-xl border border-border bg-white p-3">
                  <QRCodeSVG
                    value={paymentConfig!.crypto.walletAddress}
                    size={160}
                    level="M"
                    bgColor="#ffffff"
                    fgColor="#000000"
                  />
                </div>
                <div className="w-full">
                  <p className="mb-1 text-xs text-muted">{t('subscriptions.crypto.wallet')}</p>
                  <div className="flex items-center gap-1">
                    <code className="flex-1 break-all rounded-lg border border-border bg-white px-3 py-2 font-mono text-xs text-fg">
                      {paymentConfig!.crypto.walletAddress}
                    </code>
                    <CopyButton
                      copied={copied === 'wallet'}
                      onCopy={() => copyToClipboard(paymentConfig!.crypto.walletAddress, 'wallet')}
                    />
                  </div>
                </div>
              </div>
              <div className="rounded-lg border border-primary/20 bg-primary-soft p-3">
                <p className="text-xs text-primary-hover">
                  {t('subscriptions.crypto.exactAmount').replace('{token}', cryptoToken.toUpperCase())}
                </p>
                {previewAmount ? (
                  <>
                    <div className="flex items-center gap-1">
                      <span className="text-lg font-bold text-fg tabular-nums">
                        {previewAmount.toFixed(tokenDigits(cryptoToken, 8))} {cryptoToken.toUpperCase()}
                      </span>
                      <CopyButton
                        copied={copied === 'amount'}
                        onCopy={() => copyToClipboard(previewAmount.toFixed(tokenDigits(cryptoToken, 8)), 'amount')}
                      />
                    </div>
                    {cryptoToken === 'sol' && paymentConfig.crypto.solPriceUsd > 0 && (
                      <p className="text-xs text-primary-hover">
                        1 SOL ≈ ${paymentConfig.crypto.solPriceUsd.toFixed(2)} USD
                      </p>
                    )}
                  </>
                ) : (
                  <p className="animate-pulse text-sm text-muted">{t('subscriptions.checkout.computing')}</p>
                )}
              </div>
            </div>
          )}

          {/* How the payment is checked: read once, so it is folded */}
          <SectionCard title={t('subscriptions.checkout.howTitle')} collapsible className="shadow-none">
            <p className="text-sm text-muted">
              {isCrypto ? t('subscriptions.checkout.howCrypto') : t('subscriptions.checkout.howFiat')}
            </p>
          </SectionCard>
        </div>
      </Modal>

      {/* Plans */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-4 lg:grid-cols-3">
        {PLANS.map((plan, idx) => {
          const isCurrent = plan.value === currentPlan
          const isDowngrade = idx < currentIndex
          const isEnterprise = plan.value === 'enterprise'
          const hasPending = !!pendingRequest

          return (
            <div
              key={plan.value}
              className={`relative flex flex-col rounded-xl border-2 bg-white p-5 transition-shadow ${
                isCurrent
                  ? 'border-primary shadow-md'
                  : isDowngrade
                    ? 'border-border opacity-60'
                    : 'border-border hover:shadow-md'
              }`}
            >
              {'popular' in plan && plan.popular && !isCurrent && (
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-primary px-3 py-0.5 text-xs font-semibold text-white shadow">
                  {t('subscriptions.popular')}
                </span>
              )}
              {isCurrent && (
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-fg px-3 py-0.5 text-xs font-semibold text-white shadow">
                  {t('subscriptions.yourPlan')}
                </span>
              )}

              <div className="mb-3">
                <PlanBadge plan={plan.value} />
              </div>

              <div className="mb-4">
                {'priceLabel' in plan ? (
                  <span className="text-lg font-bold text-fg">{t('subscriptions.contactUs')}</span>
                ) : plan.price === 0 ? (
                  <span className="text-2xl font-bold text-fg">{t('subscriptions.free')}</span>
                ) : (
                  <div>
                    <span className="text-2xl font-bold text-fg tabular-nums">{fmtRupiah(plan.price)}</span>
                    <span className="ml-1 text-sm text-muted">{t('subscriptions.month')}</span>
                  </div>
                )}
              </div>

              <ul className="mb-5 flex-1 space-y-1.5">
                {plan.features.map((f) => (
                  <li key={f} className="flex items-center gap-2 text-sm text-muted">
                    <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                    {f}
                  </li>
                ))}
              </ul>

              {isCurrent ? (
                <p className="rounded-full border border-border py-2 text-center text-xs font-semibold text-muted">
                  {t('subscriptions.activeBadge')}
                </p>
              ) : isDowngrade ? (
                <p className="rounded-full border border-border py-2 text-center text-xs text-muted">
                  {t('subscriptions.noDowngrade')}
                </p>
              ) : isEnterprise ? (
                <a
                  href={waNumber ? `https://wa.me/${waNumber.replace(/\D/g, '')}` : '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkButton.outline}
                >
                  {t('subscriptions.contactWa')}
                </a>
              ) : (
                <Button
                  variant={plan.value === nextPlan && !hasPending ? 'primary' : 'outline'}
                  size="sm"
                  fullWidth
                  onClick={() => handleUpgradeClick(plan.value)}
                  disabled={hasPending}
                >
                  {hasPending
                    ? t('subscriptions.hasPending')
                    : t('subscriptions.upgradeTo').replace('{plan}', plan.label)}
                </Button>
              )}
            </div>
          )
        })}
      </div>

      {myRequests && myRequests.length > 0 && (
        <SectionCard title={t('subscriptions.requests.title')}>
          <div className="space-y-3">
            {myRequests.map((req) => {
              const st = STATUS_STYLE[req.status] || STATUS_STYLE.pending
              return (
                <div key={req.id} className={`flex items-start gap-3 rounded-xl border p-3 ${st.color}`}>
                  <div className="mt-0.5 shrink-0">{st.icon}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <PlanBadge plan={req.plan} />
                      <span className="text-xs font-medium">{t(st.label)}</span>
                    </div>
                    <p className="mt-1 text-xs">
                      {req.cryptoToken
                        ? `${req.cryptoAmount!.toFixed(tokenDigits(req.cryptoToken, 6))} ${req.cryptoToken.toUpperCase()} (Solana)`
                        : `${fmtRupiah(req.amount)} · ${req.paymentMethod === 'qris' ? 'QRIS' : t('subscriptions.method.bank')}`}
                    </p>
                    {req.cryptoTxHash && (
                      <a
                        href={`https://solscan.io/tx/${req.cryptoTxHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex items-center gap-1 text-xs underline"
                      >
                        <ExternalLink className="h-3 w-3" aria-hidden /> TX: {req.cryptoTxHash.slice(0, 12)}…
                      </a>
                    )}
                    {req.adminNote && (
                      <p className="mt-1 text-xs">
                        {t('subscriptions.requests.note').replace('{note}', req.adminNote)}
                      </p>
                    )}
                    {req.status === 'pending' && !req.cryptoToken && !req.proofUrl && (
                      <div className="mt-2">
                        <input
                          type="file"
                          id={`proof-${req.id}`}
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => handleFileUpload(e, req.id)}
                        />
                        <label htmlFor={`proof-${req.id}`} className={`${linkButton.outline} cursor-pointer`}>
                          <Upload className="h-4 w-4" aria-hidden />
                          {uploading ? t('subscriptions.proof.uploading') : t('subscriptions.proof.uploadShort')}
                        </label>
                      </div>
                    )}
                    {req.status === 'pending' && req.cryptoToken && (
                      <p className="mt-1.5 text-xs italic">{t('subscriptions.requests.waitingChain')}</p>
                    )}
                    {req.proofUrl && (
                      <a
                        href={req.proofUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-1 inline-flex items-center gap-1.5 text-xs underline"
                      >
                        <ImageIcon className="h-3.5 w-3.5" aria-hidden />
                        {t('subscriptions.proof.view')}
                      </a>
                    )}
                  </div>
                  <p className="shrink-0 text-right text-xs">
                    {new Date(req.createdAt).toLocaleDateString('id-ID', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })}
                  </p>
                </div>
              )
            })}
          </div>
        </SectionCard>
      )}

      <SectionCard title={t('subscriptions.how.title')} collapsible>
        <ol className="space-y-3 text-sm text-muted">
          {['subscriptions.how.step1', 'subscriptions.how.step2', 'subscriptions.how.step3'].map((key, i) => (
            <li key={key} className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-soft text-xs font-bold text-primary-hover">
                {i + 1}
              </span>
              <span>{t(key)}</span>
            </li>
          ))}
        </ol>
      </SectionCard>

      <BillingHistory />
    </div>
  )
}

// ─── Super Admin View ──────────────────────────────────────────────────────────
function SuperAdminView() {
  const { t } = useLanguage()
  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader title={t('subscriptions.admin.title')} subtitle={t('subscriptions.admin.subtitle')} />
      <Banner
        tone="info"
        action={
          <a href="/admin/payments" className={linkButton.outline}>
            {t('subscriptions.admin.open')}
          </a>
        }
      >
        {t('subscriptions.admin.moved')}
      </Banner>
      <BillingHistory />
    </div>
  )
}

// ─── Contract client view ─────────────────────────────────────────────────────
// Contract clients are not offered the website plans: their terms live in a signed agreement.
function ContractPlanView() {
  const { t } = useLanguage()
  const { data: paymentConfig } = trpc.paymentRequests.paymentConfig.useQuery()
  const waNumber = paymentConfig?.supportWa || ''

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('subscriptions.title')}
        subtitle={t('subscriptions.contract.subtitle')}
        action={
          <span className="rounded-full bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary-hover">
            {t('subscriptions.contract.badge')}
          </span>
        }
      />
      <SectionCard title={t('subscriptions.contract.title')}>
        <p className="text-sm leading-relaxed text-muted">{t('subscriptions.contract.body')}</p>
        {waNumber && (
          <div className="mt-4 flex justify-end">
            <a
              href={`https://wa.me/${waNumber.replace(/\D/g, '')}`}
              target="_blank"
              rel="noopener noreferrer"
              className={linkButton.primary}
            >
              {t('subscriptions.contract.contact')}
            </a>
          </div>
        )}
      </SectionCard>
      <BillingHistory />
    </div>
  )
}

// ─── Root Page ─────────────────────────────────────────────────────────────────
export default function SubscriptionsPage() {
  const { t } = useLanguage()
  const { data: profile, isLoading } = trpc.auth.getProfile.useQuery()
  const { data: planData, isLoading: planLoading } = trpc.auth.getPlan.useQuery()

  if (isLoading || planLoading) return <p className="py-16 text-center text-sm text-muted">{t('common.loading')}</p>
  if (profile?.role === 'super_admin') return <SuperAdminView />
  if (planData?.plan === CONTRACT_PLAN) return <ContractPlanView />
  return <UserUpgradeView />
}
