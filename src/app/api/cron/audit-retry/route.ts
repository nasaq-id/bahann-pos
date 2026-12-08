import { NextResponse } from 'next/server'
import { retryFailedAuditLogs } from '@/lib/audit'
import { logger } from '@/lib/logger'

// Vercel Cron calls this nightly with Authorization: Bearer <CRON_SECRET>.
//
// Writes the audit entries the database refused earlier (audit_log_failures, migration 082) into audit_logs
// again. An entry that still fails stays there with its error; the superadmin panel shows how many wait.
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await retryFailedAuditLogs()
    if (result.stillFailing > 0) logger.warn('audit retry cron: entries still refused', result)
    else logger.success('audit retry cron', result)
    return NextResponse.json(result)
  } catch (error) {
    logger.error('audit retry cron failed', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'failed' }, { status: 500 })
  }
}
