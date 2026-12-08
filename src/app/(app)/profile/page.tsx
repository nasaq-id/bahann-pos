'use client'

import { useState } from 'react'
import { PageHeader } from '@/components/ui/PageHeader'
import { SectionCard } from '@/components/ui/SectionCard'
import { Input } from '@/components/ui/Input'
import { PinInput } from '@/components/ui/PinInput'
import { trpc } from '@/lib/trpc/client'
import { useToast } from '@/components/ui/Toast'
import { Button } from '@/components/ui/Button'
import { Banner } from '@/components/ui/Banner'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { CheckCircle, KeyRound, Lock } from 'lucide-react'
import { friendlyError } from '@/lib/errors/friendlyError'

export default function ProfilePage() {
  const { t } = useLanguage()
  const { showToast } = useToast()
  const utils = trpc.useUtils()

  // Check if user has PIN set
  const { data: pinData, isLoading: pinLoading } = trpc.users.hasPin.useQuery()

  // Set PIN form
  const [showPinForm, setShowPinForm] = useState(false)
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [pinFormError, setPinFormError] = useState('')

  const setPinMutation = trpc.users.setPin.useMutation({
    onSuccess: () => {
      showToast(t('profile.pin.saved'), 'success')
      setShowPinForm(false)
      setNewPin('')
      setConfirmPin('')
      setCurrentPassword('')
      setPinFormError('')
      utils.users.hasPin.invalidate()
    },
    onError: (err) => {
      setPinFormError(friendlyError(err, t('profile.pin.failed')))
    },
  })

  const handleSetPin = async () => {
    setPinFormError('')

    if (newPin.length < 4) {
      setPinFormError(t('profile.pin.tooShort'))
      return
    }
    if (newPin !== confirmPin) {
      setPinFormError(t('profile.pin.mismatch'))
      return
    }
    if (!currentPassword) {
      setPinFormError(t('profile.pin.passwordNeeded'))
      return
    }

    await setPinMutation.mutateAsync({
      pin: newPin,
      currentPassword,
    })
  }

  const closePinForm = () => {
    setShowPinForm(false)
    setNewPin('')
    setConfirmPin('')
    setCurrentPassword('')
    setPinFormError('')
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 md:space-y-6">
      <PageHeader title={t('profile.title')} subtitle={t('profile.subtitle')} />

      <SectionCard
        title={t('profile.pin.title')}
        description={t('profile.pin.body')}
        action={
          pinData?.hasPin ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-success-bg px-2.5 py-1 text-xs font-semibold text-success">
              <CheckCircle className="h-3.5 w-3.5" aria-hidden />
              {t('profile.pin.set')}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-warning-bg px-2.5 py-1 text-xs font-semibold text-warning">
              <KeyRound className="h-3.5 w-3.5" aria-hidden />
              {t('profile.pin.notSet')}
            </span>
          )
        }
      >
        {pinLoading ? (
          <div className="h-12 animate-pulse rounded-xl bg-surface-soft" />
        ) : !showPinForm ? (
          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowPinForm(true)}
              iconLeft={<KeyRound className="h-4 w-4" aria-hidden />}
            >
              {pinData?.hasPin ? t('profile.pin.change') : t('profile.pin.setUp')}
            </Button>
          </div>
        ) : (
          <div className="space-y-5">
            {pinFormError && <Banner tone="danger">{pinFormError}</Banner>}
            <PinInput
              length={6}
              value={newPin}
              onChange={setNewPin}
              label={t('profile.pin.new')}
              error={pinFormError && newPin.length < 4 ? t('profile.pin.tooShort') : undefined}
            />

            <PinInput
              length={6}
              value={confirmPin}
              onChange={setConfirmPin}
              label={t('profile.pin.confirm')}
              error={confirmPin && newPin !== confirmPin ? t('profile.pin.mismatch') : undefined}
            />

            <Input
              type="password"
              label={t('profile.pin.password')}
              placeholder={t('profile.pin.passwordPlaceholder')}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              fullWidth
              error={pinFormError && !currentPassword ? t('profile.pin.passwordNeeded') : undefined}
            />

            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={closePinForm}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleSetPin}
                loading={setPinMutation.isPending}
                disabled={newPin.length < 4 || newPin !== confirmPin}
                iconLeft={<Lock className="h-4 w-4" aria-hidden />}
              >
                {t('profile.pin.save')}
              </Button>
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  )
}
