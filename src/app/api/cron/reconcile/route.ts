import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/infra/supabase/server'
import { logger } from '@/lib/logger'

// Vercel Cron calls this nightly with Authorization: Bearer <CRON_SECRET>.
//
// Checks that daily sales, stock, payments, sale history and refunds still agree with the sales themselves
// (public.reconcile_all, migrations 068 and 083) and keeps the result per tenant in reconciliation_runs, where the
// superadmin panel shows it. It reads only; differences are for a person to look at.
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // QRIS / transfer checkouts past their expiry give their held stock back first (migration 083).
  const expired = await supabaseAdmin.rpc('pos_expire_checkouts', {})
  if (expired.error) logger.error('reconcile cron: expiring checkouts failed', { error: expired.error.message })
  else if (Number(expired.data) > 0) logger.info('reconcile cron: expired checkouts', { count: expired.data })

  const { data, error } = await supabaseAdmin.rpc('reconcile_all')
  if (error) {
    logger.error('reconcile cron failed', { error: error.message })
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const result = data as { tenantsChecked: number; tenantsWithIssues: number }
  if (result.tenantsWithIssues > 0) logger.warn('reconcile cron: differences found', result)
  else logger.success('reconcile cron: all tenants agree', result)
  return NextResponse.json(result)
}
