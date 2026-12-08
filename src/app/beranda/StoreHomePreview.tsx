'use client'

import Link from 'next/link'
import { trpc } from '@/lib/trpc/client'
import { StoreHome } from './StoreHome'

/** The superadmin's look at a store's home page before it is turned on (or after), on Laku POS's own host. */
export function StoreHomePreview({ domain }: { domain: string }) {
  const q = trpc.superAdmin.storeHomePreview.useQuery({ domain }, { retry: false })
  if (q.isPending) return <div className="min-h-screen bg-[#F3F5F4]" />
  if (q.error || !q.data) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F3F5F4] px-5 text-center text-[#07110B]">
        <p className="text-lg font-semibold">
          {q.data === null ? `Tidak ada toko dengan domain ${domain}.` : 'Pratinjau ini hanya untuk superadmin.'}
        </p>
        <Link
          href={`/login?redirect=${encodeURIComponent(`/beranda?toko=${domain}`)}`}
          className="font-semibold text-[#0F5F56] underline"
        >
          Masuk
        </Link>
      </div>
    )
  }
  return <StoreHome store={q.data} preview={q.data.enabled ? undefined : q.data.domain} />
}
