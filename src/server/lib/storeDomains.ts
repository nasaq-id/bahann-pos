// A store's own domain (tenants.custom_domain, migration 072): attaching it to the Vercel project when the server has
// a Vercel token (VERCEL_API_TOKEN), and checking that its DNS points at Vercel and that HTTPS answers.
import { promises as dns } from 'node:dns'

const PROJECT_ID = process.env.VERCEL_PROJECT_ID || 'prj_GWQtC1DrLZHIyBMiiSGjsyulABd4'
const TEAM_ID = process.env.VERCEL_TEAM_ID || 'team_tUzAbpJU8X4n5mrQJV03eZm9'
/** Vercel's addresses for an apex domain (the ones it recommends and its older general one). */
const VERCEL_IPS = ['216.198.79.1', '64.29.17.1', '76.76.21.21']

export interface DnsRecord {
  type: 'A' | 'CNAME'
  name: string
  value: string
}

/** The records to set at the registrar when Vercel cannot be asked: its general apex address and CNAME. */
export const GENERAL_RECORDS: DnsRecord[] = [
  { type: 'A', name: '@', value: '76.76.21.21' },
  { type: 'CNAME', name: 'www', value: 'cname.vercel-dns.com.' },
]

export const vercelAutomation = () => !!process.env.VERCEL_API_TOKEN

async function vercel(path: string, init?: RequestInit) {
  const url = `https://api.vercel.com${path}${path.includes('?') ? '&' : '?'}teamId=${TEAM_ID}`
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.VERCEL_API_TOKEN}`,
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  })
  const body = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, body: body as Record<string, unknown> }
}

/** Attaches the domain and its www to the project. Already attached counts as done. */
export async function attachDomain(domain: string): Promise<{ attached: boolean; error?: string }> {
  if (!vercelAutomation()) return { attached: false }
  for (const name of [domain, `www.${domain}`]) {
    const r = await vercel(`/v10/projects/${PROJECT_ID}/domains`, { method: 'POST', body: JSON.stringify({ name }) })
    const code = (r.body.error as { code?: string } | undefined)?.code
    if (!r.ok && code !== 'domain_already_in_use' && code !== 'domain_already_exists' && r.status !== 409) {
      return {
        attached: false,
        error: (r.body.error as { message?: string } | undefined)?.message ?? `Vercel ${r.status}`,
      }
    }
  }
  return { attached: true }
}

export async function detachDomain(domain: string): Promise<void> {
  if (!vercelAutomation()) return
  for (const name of [`www.${domain}`, domain])
    await vercel(`/v9/projects/${PROJECT_ID}/domains/${name}`, { method: 'DELETE' })
}

/** The records Vercel recommends for this domain, or the general ones when it cannot be asked. */
export async function recommendedRecords(domain: string): Promise<DnsRecord[]> {
  if (!vercelAutomation()) return GENERAL_RECORDS
  const [apex, www] = await Promise.all([
    vercel(`/v6/domains/${domain}/config?projectIdOrName=${PROJECT_ID}`),
    vercel(`/v6/domains/www.${domain}/config?projectIdOrName=${PROJECT_ID}`),
  ])
  const ips = ((apex.body.recommendedIPv4 as { rank: number; value: string[] }[] | undefined) ?? []).sort(
    (a, b) => a.rank - b.rank,
  )[0]?.value
  const cname = ((www.body.recommendedCNAME as { rank: number; value: string }[] | undefined) ?? []).sort(
    (a, b) => a.rank - b.rank,
  )[0]?.value
  if (!ips?.length || !cname) return GENERAL_RECORDS
  return [
    ...ips.map((value) => ({ type: 'A' as const, name: '@', value })),
    { type: 'CNAME', name: 'www', value: cname },
  ]
}

/** What the public internet sees: whether the domain's addresses are Vercel's, and whether its login page answers on HTTPS. */
export async function domainStatus(domain: string) {
  const ips = await dns.resolve4(domain).catch(() => [] as string[])
  const pointsToVercel = ips.length > 0 && ips.every((ip) => VERCEL_IPS.includes(ip))
  let https = false
  if (pointsToVercel) {
    try {
      const res = await fetch(`https://${domain}/login`, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
      https = res.status > 0 && res.status < 500
    } catch {
      https = false
    }
  }
  return { ips, pointsToVercel, https }
}
