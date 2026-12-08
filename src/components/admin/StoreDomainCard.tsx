'use client'

import { useState } from 'react'
import { CheckCircle2, ExternalLink, Globe, RefreshCw, XCircle } from 'lucide-react'
import { trpc } from '@/lib/trpc/client'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { friendlyError } from '@/lib/errors/friendlyError'

/**
 * A store's own domain on the superadmin tenant page (migration 072): set or clear it, see the DNS records to put at
 * the registrar, and check whether the domain already reaches Laku POS over HTTPS. tenantId is the owner's user id.
 */
export function StoreDomainCard({ tenantId }: { tenantId: string }) {
  const { t } = useLanguage()
  const utils = trpc.useUtils()
  const info = trpc.superAdmin.storeDomain.useQuery({ tenantId }, { retry: false })
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  const save = trpc.superAdmin.setStoreDomain.useMutation({
    onSuccess: async () => {
      setDraft(null)
      setError('')
      await utils.superAdmin.storeDomain.invalidate({ tenantId })
    },
    onError: (err) => {
      const m = err.message
      setError(
        m === 'DOMAIN_FORMAT'
          ? t('admin.domain.errorFormat')
          : m === 'DOMAIN_PLATFORM'
            ? t('admin.domain.errorPlatform')
            : m === 'DOMAIN_TAKEN'
              ? t('admin.domain.errorTaken')
              : m.startsWith('VERCEL:')
                ? `${t('admin.domain.errorVercel')} ${m.slice(7)}`
                : friendlyError(err),
      )
    },
  })
  const setHome = trpc.superAdmin.setStoreHome.useMutation({
    onSuccess: () => utils.superAdmin.storeDomain.invalidate({ tenantId }),
    onError: (err) => setError(friendlyError(err)),
  })
  const domain = info.data?.domain ?? null
  const homeEnabled = info.data?.homeEnabled ?? false
  const value = draft ?? domain ?? ''
  const status = info.data?.status
  const ok = (good: boolean, yes: string, no: string) => (
    <span className={`inline-flex items-center gap-1.5 text-sm ${good ? 'text-green-700' : 'text-amber-800'}`}>
      {good ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
      {good ? yes : no}
    </span>
  )

  return (
    <div className="glass-surface rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:p-5">
      <h2 className="flex items-center gap-2 text-sm font-bold text-gray-900">
        <Globe className="h-4 w-4" /> {t('admin.domain.title')}
      </h2>
      <p className="mt-1 text-xs text-gray-600">{t('admin.domain.body')}</p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={value}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="tokoanda.com"
          aria-label={t('admin.domain.title')}
          className="min-w-[220px] flex-1 border border-gray-300 bg-white px-4 py-2 text-sm text-gray-900 placeholder-gray-500"
        />
        <button
          disabled={save.isPending || draft === null || !value.trim()}
          onClick={() => save.mutate({ tenantId, domain: value })}
          className="rounded-[32px] bg-[#0F5F56] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0B4E48] disabled:opacity-50"
        >
          {save.isPending ? t('common.loading') : t('common.save')}
        </button>
        {domain && (
          <button
            disabled={save.isPending}
            onClick={() => save.mutate({ tenantId, domain: null })}
            className="rounded-[32px] border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            {t('admin.domain.remove')}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {domain && info.data && (
        <div className="mt-4 space-y-3">
          <div>
            <p className="text-xs font-semibold text-gray-700">{t('admin.domain.records')}</p>
            <div className="mt-1.5 max-w-xl overflow-hidden rounded-xl border-2 border-gray-200">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b-2 border-gray-200 bg-gray-100 text-xs font-bold uppercase tracking-wider text-gray-600">
                    <th className="px-3 py-2">{t('admin.domain.type')}</th>
                    <th className="px-3 py-2">{t('admin.domain.name')}</th>
                    <th className="px-3 py-2">{t('admin.domain.value')}</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-gray-900">
                  {info.data.records.map((r) => (
                    <tr key={`${r.type}-${r.value}`} className="border-t border-gray-100">
                      <td className="px-3 py-2">{r.type}</td>
                      <td className="px-3 py-2">{r.name}</td>
                      <td className="break-all px-3 py-2">{r.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!info.data.automation && (
              <p className="mt-2 text-xs text-gray-700">
                {t('admin.domain.manual')}{' '}
                <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-gray-900">
                  vercel domains add {domain} bahann-pos
                </code>{' '}
                {t('admin.domain.manualAnd')}{' '}
                <code className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-gray-900">
                  vercel domains add www.{domain} bahann-pos
                </code>
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {status && ok(status.pointsToVercel, t('admin.domain.dnsOk'), t('admin.domain.dnsWaiting'))}
            {status &&
              status.pointsToVercel &&
              ok(status.https, t('admin.domain.httpsOk'), t('admin.domain.httpsWaiting'))}
            <button
              onClick={() => info.refetch()}
              disabled={info.isFetching}
              className="inline-flex items-center gap-1.5 rounded-[32px] border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${info.isFetching ? 'animate-spin' : ''}`} /> {t('admin.domain.check')}
            </button>
          </div>
          {/* The store's home page at the domain's root (migration 081), off until the store has agreed */}
          <div className="border-t border-gray-100 pt-3">
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm font-semibold text-gray-900">{t('admin.domain.homeTitle')}</p>
              <button
                type="button"
                role="switch"
                aria-checked={homeEnabled}
                aria-label={t('admin.domain.homeTitle')}
                disabled={setHome.isPending}
                onClick={() => setHome.mutate({ tenantId, enabled: !homeEnabled })}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${homeEnabled ? 'bg-[#0F5F56]' : 'bg-gray-300'}`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left] ${homeEnabled ? 'left-[22px]' : 'left-0.5'}`}
                />
              </button>
              <span className={`text-sm font-semibold ${homeEnabled ? 'text-green-700' : 'text-gray-600'}`}>
                {homeEnabled ? t('admin.domain.homeOn') : t('admin.domain.homeOff')}
              </span>
              <a
                href={`/beranda?toko=${encodeURIComponent(domain)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-[32px] border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50"
              >
                <ExternalLink className="h-3.5 w-3.5" /> {t('admin.domain.homePreview')}
              </a>
            </div>
            <p className="mt-1 text-xs text-gray-600">{t('admin.domain.homeBody')}</p>
          </div>
          {status?.https && (
            <p className="text-sm text-gray-700">
              {t('admin.domain.live')}{' '}
              <a
                href={`https://${domain}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-[#0F5F56] underline"
              >
                https://{domain}
              </a>
            </p>
          )}
        </div>
      )}
    </div>
  )
}
