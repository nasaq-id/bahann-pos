import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { storeDomain } from '@/lib/business/storeHosts'
import { supabaseAdmin } from '@/infra/supabase/server'
import { StoreHome } from './StoreHome'
import { StoreHomePreview } from './StoreHomePreview'

// The root of a store's own domain is rewritten here for visitors without a session (src/proxy.ts). The page shows
// only when the superadmin has turned it on for that store (tenants.store_home_enabled, migration 081); until then
// the domain keeps opening the login page. On Laku POS's own hosts, /beranda?toko=<domain> is the superadmin preview.
export const dynamic = 'force-dynamic'

export default async function StoreHomePage({ searchParams }: { searchParams: Promise<{ toko?: string }> }) {
  const h = await headers()
  const domain = storeDomain(h.get('x-forwarded-host') ?? h.get('host'))
  if (domain) {
    const { data } = await supabaseAdmin
      .from('tenants')
      .select('name, display_name, logo_url, store_home_enabled')
      .eq('custom_domain', domain)
      .maybeSingle()
    if (!data?.store_home_enabled) redirect('/login')
    return (
      <StoreHome
        store={{
          name: (data.display_name as string | null) || (data.name as string),
          logoUrl: (data.logo_url as string | null) ?? null,
        }}
      />
    )
  }
  const { toko } = await searchParams
  if (!toko) notFound()
  return <StoreHomePreview domain={toko} />
}
