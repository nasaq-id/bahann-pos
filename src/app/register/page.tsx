'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { trpc } from '@/lib/trpc/client'
import { BUSINESS_TYPE_OPTIONS } from '@/lib/business/business-type-options'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'
import { Check, CheckCircle2, Plus, X, XCircle } from 'lucide-react'
import {
  AuthHeading,
  AuthShell,
  AuthTabs,
  authFieldClass,
  authLabelClass,
  authLinkClass,
  authPrimaryButtonClass,
  authSecondaryButtonClass,
  PasswordInput,
} from '@/components/auth/AuthShell'

type Step = 1 | 2 | 3

export default function RegisterPage() {
  const router = useRouter()
  const { t, language } = useLanguage()
  const isId = language === 'id'
  const [step, setStep] = useState<Step>(1)
  const [formData, setFormData] = useState({
    email: '',
    password: '',
    confirmPassword: '',
    name: '',
    storeName: '',
    whatsappNumber: '',
  })
  const [additionalOutlets, setAdditionalOutlets] = useState<string[]>([])
  const [selectedType, setSelectedType] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [isLoading, setIsLoading] = useState(false)

  const registerMutation = trpc.auth.register.useMutation()

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value })
  }

  const updateAdditionalOutlet = (index: number, value: string) => {
    setAdditionalOutlets((current) => current.map((outlet, outletIndex) => (outletIndex === index ? value : outlet)))
  }

  const addAdditionalOutlet = () => {
    setAdditionalOutlets((current) => [...current, ''])
  }

  const removeAdditionalOutlet = (index: number) => {
    setAdditionalOutlets((current) => current.filter((_, outletIndex) => outletIndex !== index))
  }

  // Three short steps, as Shopify and majoo sign-ups do: the account, then the shop, then the business type.
  // Each step checks only its own fields, so a mistake shows up next to where it was typed.
  const goTo = (next: Step) => {
    setError('')
    setStep(next)
  }

  const handleAccountStep = (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    if (formData.password.length < 8) {
      setError(isId ? 'Password minimal 8 karakter' : 'Password must be at least 8 characters')
      return
    }

    if (formData.password !== formData.confirmPassword) {
      setError(isId ? 'Password tidak cocok' : 'Passwords do not match')
      return
    }

    setStep(2)
  }

  const handleShopStep = (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    if (!formData.whatsappNumber || formData.whatsappNumber.length < 9) {
      setError(isId ? 'Nomor WhatsApp wajib diisi (minimal 9 digit)' : 'WhatsApp number is required (min 9 digits)')
      return
    }

    setStep(3)
  }

  const handleRegister = async () => {
    setError('')

    if (!selectedType) {
      setError('Pilih jenis usaha terlebih dahulu')
      return
    }

    setIsLoading(true)

    try {
      await registerMutation.mutateAsync({
        email: formData.email,
        password: formData.password,
        name: formData.name,
        storeName: formData.storeName,
        initialOutletNames: additionalOutlets.map((outlet) => outlet.trim()).filter(Boolean),
        whatsappNumber: formData.whatsappNumber,
        businessType: selectedType,
      })

      setSuccess(true)
      setTimeout(() => router.push('/login?registered=true'), 2000)
    } catch (err: unknown) {
      // The email is only checked on sign-up: take the person back to the step where they typed it.
      if ((err as { data?: { code?: string } } | null)?.data?.code === 'CONFLICT') {
        setStep(1)
        setError(
          isId
            ? 'Email ini sudah terdaftar. Pakai email lain atau masuk.'
            : 'This email is already registered. Use another one or log in.',
        )
        return
      }
      setError(friendlyError(err, isId ? 'Pendaftaran gagal. Coba lagi.' : 'Registration failed. Please try again.'))
    } finally {
      setIsLoading(false)
    }
  }

  const errorBox = error && (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
    >
      <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> <span>{error}</span>
    </p>
  )

  const stepNames = isId ? ['Akun', 'Toko', 'Jenis usaha'] : ['Account', 'Shop', 'Business type']
  const stepHints = isId
    ? ['data login Anda', 'nama toko dan WhatsApp', 'pilih jenis usaha']
    : ['your login', 'shop name and WhatsApp', 'choose a business type']

  return (
    <AuthShell>
      <AuthHeading
        title={isId ? 'Buat akun baru' : 'Create an account'}
        subtitle={
          isId ? `Langkah ${step} dari 3 · ${stepHints[step - 1]}` : `Step ${step} of 3 · ${stepHints[step - 1]}`
        }
      />
      <AuthTabs active="register" />

      {/* Three-step progress */}
      {!success && (
        <ol
          className="mb-6 grid grid-cols-3 gap-2 lg:max-w-md"
          aria-label={isId ? 'Langkah pendaftaran' : 'Sign-up steps'}
        >
          {stepNames.map((name, i) => {
            const n = i + 1
            const reached = n <= step
            return (
              <li key={name} aria-current={n === step ? 'step' : undefined} className="space-y-1.5">
                <span
                  className={`block h-1 rounded-full ${reached ? 'bg-[#0F5F56] lg:bg-[#F6C979]' : 'bg-[#E4E6E7] lg:bg-white/15'}`}
                />
                <span
                  className={`block text-xs font-medium ${n === step ? 'text-[#0F5F56] lg:text-[#F6C979]' : reached ? 'text-[#2F3A35] lg:text-white/80' : 'text-[#8A9188] lg:text-white/50'}`}
                >
                  {n}. {name}
                </span>
              </li>
            )
          })}
        </ol>
      )}

      {success ? (
        <div className="py-8 text-center lg:max-w-md">
          <CheckCircle2 className="mx-auto mb-4 h-12 w-12 text-[#0F5F56] lg:text-[#F6C979]" />
          <h2 className="mb-1 text-xl font-bold text-[#17201D] lg:text-white">
            {isId ? 'Pendaftaran berhasil' : 'Registration complete'}
          </h2>
          <p className="text-sm text-[#5F675F] lg:text-white/70">
            {isId ? 'Mengalihkan ke halaman login…' : 'Redirecting to login…'}
          </p>
        </div>
      ) : step === 1 ? (
        <form onSubmit={handleAccountStep} className="space-y-4 lg:max-w-md">
          {errorBox}

          <div className="space-y-1.5">
            <label htmlFor="register-name" className={authLabelClass}>
              {isId ? 'Nama lengkap' : 'Full name'}
            </label>
            <input
              id="register-name"
              type="text"
              name="name"
              placeholder={isId ? 'Nama Anda' : 'Your name'}
              value={formData.name}
              onChange={handleChange}
              autoComplete="name"
              className={authFieldClass}
              required
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="register-email" className={authLabelClass}>
              Email
            </label>
            <input
              id="register-email"
              type="email"
              name="email"
              placeholder="nama@email.com"
              value={formData.email}
              onChange={handleChange}
              autoComplete="email"
              autoCapitalize="none"
              className={authFieldClass}
              required
            />
          </div>

          <PasswordInput
            id="register-password"
            name="password"
            label="Password"
            placeholder={isId ? 'Minimal 8 karakter' : 'At least 8 characters'}
            value={formData.password}
            onChange={handleChange}
            autoComplete="new-password"
          />
          <PasswordInput
            id="register-confirmPassword"
            name="confirmPassword"
            label={isId ? 'Ulangi password' : 'Repeat password'}
            placeholder={isId ? 'Ketik ulang password' : 'Type it again'}
            value={formData.confirmPassword}
            onChange={handleChange}
            autoComplete="new-password"
          />

          <button type="submit" className={authPrimaryButtonClass}>
            {isId ? 'Lanjut' : 'Continue'}
          </button>
        </form>
      ) : step === 2 ? (
        <form onSubmit={handleShopStep} className="space-y-4 lg:max-w-md">
          {errorBox}

          <div className="space-y-1.5">
            <label htmlFor="register-store" className={authLabelClass}>
              {isId ? 'Nama toko' : 'Shop name'}
            </label>
            <input
              id="register-store"
              type="text"
              name="storeName"
              placeholder={isId ? 'cth: Bengkel Jaya' : 'e.g. My Shop'}
              value={formData.storeName}
              onChange={handleChange}
              autoComplete="organization"
              className={authFieldClass}
              required
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="register-wa" className={authLabelClass}>
              {isId ? 'Nomor WhatsApp' : 'WhatsApp number'}
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 select-none text-sm font-medium text-[#5F675F] lg:text-white/60">
                +62
              </span>
              <input
                id="register-wa"
                type="tel"
                name="whatsappNumber"
                placeholder="8123456789"
                value={formData.whatsappNumber}
                onChange={handleChange}
                autoComplete="tel-national"
                className={`${authFieldClass} pl-14`}
                required
              />
            </div>
          </div>

          {/* More outlets are optional and rare, so they stay behind a small link */}
          <div className="space-y-2">
            {additionalOutlets.map((outlet, index) => (
              <div key={`${index}-${additionalOutlets.length}`} className="flex items-center gap-2">
                <input
                  type="text"
                  value={outlet}
                  onChange={(e) => updateAdditionalOutlet(index, e.target.value)}
                  placeholder={`Outlet ${index + 2}`}
                  aria-label={`Outlet ${index + 2}`}
                  className={authFieldClass}
                />
                <button
                  type="button"
                  onClick={() => removeAdditionalOutlet(index)}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#8A9188] hover:text-red-600 lg:text-white/55 lg:hover:text-red-300"
                  aria-label={isId ? 'Hapus outlet tambahan' : 'Remove additional outlet'}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={addAdditionalOutlet}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#0F5F56] hover:underline lg:text-white/80"
            >
              <Plus className="h-4 w-4" />{' '}
              {isId ? 'Punya lebih dari satu outlet? Tambahkan' : 'More than one outlet? Add it'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <button type="button" onClick={() => goTo(1)} className={authSecondaryButtonClass}>
              {isId ? 'Kembali' : 'Back'}
            </button>
            <button type="submit" className={authPrimaryButtonClass}>
              {isId ? 'Lanjut' : 'Continue'}
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-4 lg:max-w-md">
          {errorBox}
          <p className="text-sm text-[#5F675F] lg:text-white/70">
            {isId
              ? 'Menu dan fitur akan disesuaikan dengan jenis usaha Anda.'
              : 'Menus and features follow your business type.'}
          </p>

          <div className="radio-cards grid gap-2.5" role="radiogroup">
            {BUSINESS_TYPE_OPTIONS.map((bt) => {
              const isSelected = selectedType === bt.type
              return (
                <button
                  key={bt.type}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => setSelectedType(bt.type)}
                  className={`radio-card flex items-center gap-3 rounded-lg border p-4 text-left transition ${
                    isSelected
                      ? 'border-[#0F5F56] bg-[#E3F1EE]/60 lg:border-[#F6C979] lg:bg-white/10'
                      : 'border-[#E4E6E7] bg-white hover:border-[#CDD1D3] lg:border-white/15 lg:bg-white/[0.04] lg:hover:border-white/30'
                  }`}
                >
                  <bt.icon className="h-6 w-6 shrink-0 stroke-[1.75] text-[#0F5F56] lg:text-[#F6C979]" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[#17201D] lg:text-white">
                      {t(`businessType.${bt.key}.title`)}
                    </p>
                    <p className="text-xs text-[#5F675F] lg:text-white/60">{t(`businessType.${bt.key}.description`)}</p>
                  </div>
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${isSelected ? 'border-[#0F5F56] bg-[#0F5F56] text-white lg:border-[#F6C979] lg:bg-[#F6C979] lg:text-[#17201D]' : 'border-[#CDD1D3] lg:border-white/30'}`}
                  >
                    {isSelected && <Check className="h-3.5 w-3.5" />}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <button type="button" onClick={() => goTo(2)} className={authSecondaryButtonClass}>
              {isId ? 'Kembali' : 'Back'}
            </button>
            <button
              type="button"
              onClick={handleRegister}
              disabled={!selectedType || isLoading}
              className={authPrimaryButtonClass}
            >
              {isLoading ? (isId ? 'Mendaftar…' : 'Signing up…') : isId ? 'Daftar' : 'Sign up'}
            </button>
          </div>
        </div>
      )}

      {!success && (
        <p className="mt-6 text-center text-sm text-[#5F675F] lg:max-w-md lg:text-white/70">
          {isId ? 'Sudah punya akun?' : 'Already have an account?'}{' '}
          <Link href="/login" className={authLinkClass}>
            {isId ? 'Masuk' : 'Log in'}
          </Link>
        </p>
      )}
    </AuthShell>
  )
}
