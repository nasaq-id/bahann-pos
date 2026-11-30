import { NextResponse } from 'next/server'
import { logger } from '@/lib/logger'
import { dispatchWhatsApp } from '@/server/lib/whatsapp'

// Vercel Cron calls this daily with Authorization: Bearer <CRON_SECRET>.
//
// WhatsApp messages normally go out right after the sale or correction that queued them (src/server/trpc.ts); this
// sends whatever is still waiting, e.g. retries after Meta was down, for every store (migration 073).
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const result = await dispatchWhatsApp({ limit: 100 })
  if (result.failed > 0) logger.warn('whatsapp cron: some messages failed', { ...result })
  return NextResponse.json(result)
}
