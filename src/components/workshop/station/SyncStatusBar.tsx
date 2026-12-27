'use client'

import { useState } from 'react'
import { AlertTriangle, CheckCircle2, CloudOff, RefreshCw, Wifi } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { workshopErrorMessage } from '@/lib/workshop/errors'
import type { WsOutboxItem } from '@/lib/offline/database'
import { discardFailed, retryFailed, sync } from '@/lib/offline/workshop/station'
import type { StationNotes } from '@/lib/offline/workshop/useStation'

interface Props {
  status: { reachable: 'online' | 'offline'; syncing: boolean; lastSyncError: string | null }
  notes: StationNotes
  snapshotAt: string | null
}

const KIND_LABEL: Record<string, string> = {
  'customer.create': 'workshop.offline.kind.customer',
  'note.open': 'workshop.offline.kind.open',
  'note.update': 'workshop.offline.kind.update',
  'note.setItem': 'workshop.offline.kind.item',
  'note.cancel': 'workshop.offline.kind.cancel',
  'note.payCash': 'workshop.offline.kind.pay',
  'stock.fill': 'workshop.offline.kind.stockFill',
}

/** Online/offline, what is waiting to be sent, and what the server refused. */
export function SyncStatusBar({ status, notes, snapshotAt }: Props) {
  const { t, language } = useLanguage()
  const [showFailed, setShowFailed] = useState(false)
  const offline = status.reachable === 'offline'
  const waiting = notes.pending.length
  const time = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleTimeString(language === 'en' ? 'en-GB' : 'id-ID', { hour: '2-digit', minute: '2-digit' })
      : '—'

  const dataAt = t('workshop.offline.dataAt').replace('{time}', time(snapshotAt))
  const calm = !offline && waiting === 0 && notes.failed.length === 0 && notes.foreign === 0
  const syncButton = (
    <Button
      size="icon"
      variant="ghost"
      onClick={() => void sync({ snapshot: true })}
      disabled={status.syncing}
      aria-label={t('workshop.offline.syncNow')}
      title={t('workshop.offline.syncNow')}
    >
      <RefreshCw className={`h-4 w-4 ${status.syncing ? 'animate-spin' : ''}`} aria-hidden />
    </Button>
  )

  // The device's queue is still being read (it can take a few seconds after a reload): claim nothing yet.
  if (!notes.loaded) {
    return (
      <div role="status" className="flex items-center justify-end gap-1 text-xs text-muted">
        <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden />
        <span>{t('workshop.offline.checking')}</span>
      </div>
    )
  }

  // All sent and online: one quiet line, no coloured bar.
  if (calm) {
    return (
      <div role="status" className="flex items-center justify-end gap-1 text-xs text-muted">
        <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden />
        <span>{t('workshop.offline.allSent')}</span>
        <span aria-hidden>·</span>
        <span>{dataAt}</span>
        {syncButton}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div
        role="status"
        className={`flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border px-4 py-2 text-sm ${
          offline ? 'border-warning-border bg-warning-bg text-warning-fg' : 'border-border bg-surface-soft text-fg'
        }`}
      >
        <span className="flex items-center gap-1.5 font-semibold">
          {offline ? <CloudOff className="h-4 w-4" /> : <Wifi className="h-4 w-4" />}
          {offline ? t('workshop.offline.offline') : t('workshop.offline.online')}
        </span>
        <span>
          {waiting > 0 ? t('workshop.offline.waiting').replace('{n}', String(waiting)) : t('workshop.offline.allSent')}
        </span>
        <span className="text-xs opacity-80">{dataAt}</span>
        {notes.failed.length > 0 && (
          <button
            onClick={() => setShowFailed(!showFailed)}
            className="flex items-center gap-1 font-semibold text-danger underline"
          >
            <AlertTriangle className="h-4 w-4" />{' '}
            {t('workshop.offline.failedCount').replace('{n}', String(notes.failed.length))}
          </button>
        )}
        {notes.foreign > 0 && (
          <span className="text-xs text-danger">
            {t('workshop.offline.foreign').replace('{n}', String(notes.foreign))}
          </span>
        )}
        <span className="ml-auto">{syncButton}</span>
      </div>
      {offline && <p className="text-xs text-warning-fg">{t('workshop.offline.offlineHelp')}</p>}

      {showFailed && notes.failed.length > 0 && (
        <div className="space-y-2 rounded-xl border border-danger-border bg-danger-bg p-3">
          <p className="text-sm font-semibold text-danger">{t('workshop.offline.failedTitle')}</p>
          {notes.failed.map((item: WsOutboxItem) => (
            <div key={item.seq} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">{t(KIND_LABEL[item.kind] ?? item.kind)}</span>
              <span className="text-danger">{workshopErrorMessage(new Error(item.error ?? ''), language)}</span>
              <span className="ml-auto flex gap-2">
                <Button size="sm" variant="secondary" onClick={() => void retryFailed(item)}>
                  {t('workshop.offline.retry')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void discardFailed(item.seq!)}>
                  {t('workshop.offline.discard')}
                </Button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
