'use client'

import { Suspense, useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Plus, Wrench, User, Clock, Package, CloudOff, X, ChevronRight } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Input'
import { EmptyState } from '@/components/ui/EmptyState'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { Banner } from '@/components/ui/Banner'
import { NewServiceNoteModal } from '@/components/workshop/NewServiceNoteModal'
import { isModalOpen } from '@/components/ui/Modal'
import { NoteEditor } from '@/components/workshop/station/NoteEditor'
import { SyncStatusBar } from '@/components/workshop/station/SyncStatusBar'
import { useStationCatalog, useStationNotes, useStationStatus } from '@/lib/offline/workshop/useStation'
import { offlineDb } from '@/lib/offline/database'
import { trpc } from '@/lib/trpc/client'
import { formatCurrency } from '@/lib/utils'
import { noteTotal } from '@/lib/offline/workshop/reducer'

const OUTLET_KEY = 'lakupos-outlet'

function timeAgo(iso: string, language: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
  const id = language !== 'en'
  if (minutes < 60) return id ? `${minutes} menit lalu` : `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return id ? `${hours} jam lalu` : `${hours} h ago`
  const days = Math.round(hours / 24)
  return id ? `${days} hari lalu` : `${days} d ago`
}

/**
 * The workshop cashier station: open notes and the note editor on one route, so
 * moving between them needs no server round trip and keeps working offline. The
 * note being edited is in ?note=, changed with history.pushState.
 */
function ServiceNotesStation() {
  const { t, language } = useLanguage()
  const params = useSearchParams()
  const noteId = params.get('note')
  const [chosenOutletId, setChosenOutletId] = useState(() => {
    if (typeof window === 'undefined') return ''
    try {
      return localStorage.getItem(OUTLET_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [isNewOpen, setIsNewOpen] = useState(false)
  const [, setTick] = useState(0)

  const status = useStationStatus()
  const online = status.reachable === 'online'
  const catalogAll = useStationCatalog()
  const outlets = catalogAll.outlets
  const outletId = outlets.some((o) => o.id === chosenOutletId) ? chosenOutletId : (outlets[0]?.id ?? '')
  const catalog = useStationCatalog(outletId)
  const station = useStationNotes(catalog.lookups)

  // Keep the open shift on this computer as soon as it exists, so cash can still
  // be taken if the internet drops before the next full refresh.
  const { data: liveShift } = trpc.shifts.getActive.useQuery(
    { outletId },
    { enabled: online && !!outletId, retry: false },
  )
  useEffect(() => {
    if (!liveShift || !outletId) return
    void offlineDb.transaction('rw', offlineDb.wsShifts, async () => {
      await offlineDb.wsShifts.where('outletId').equals(outletId).delete()
      await offlineDb.wsShifts.put({ id: liveShift.id, outletId, deviceId: liveShift.device_id ?? null })
    })
  }, [liveShift, outletId])

  const go = (id: string | null) => {
    window.history.pushState(null, '', id ? `/pos/notes?note=${id}` : '/pos/notes')
    setTick((x) => x + 1)
  }

  const chooseOutlet = (id: string) => {
    setChosenOutletId(id)
    try {
      localStorage.setItem(OUTLET_KEY, id)
    } catch {}
  }

  // Escape closes the open note, as any dialog, unless a dialog of its own (payment, discount…) is on top:
  // that one closes first.
  useEffect(() => {
    if (!noteId) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isModalOpen()) go(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId])

  // Open notes, plus notes paid or cancelled here that the server has not confirmed yet.
  const notes = station.notes
    .filter((n) => n.outletId === outletId && (n.status === 'open' || station.unsyncedNoteIds.has(n.id)))
    .sort((a, b) => a.openedAt.localeCompare(b.openedAt))
  const neverSynced = catalog.ready && !catalog.snapshotAt

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('workshop.notes.title')}
        subtitle={t('workshop.notes.subtitle')}
        action={
          <Button size="lg" onClick={() => setIsNewOpen(true)} disabled={!outletId}>
            <Plus className="h-4 w-4" aria-hidden /> {t('workshop.notes.new')}
          </Button>
        }
      />

      <SyncStatusBar status={status} notes={station} snapshotAt={catalog.snapshotAt} />

      {neverSynced && <Banner tone="warning">{t('workshop.offline.neverSynced')}</Banner>}

      {outlets.length > 1 && (
        <div className="max-w-xs">
          <Select
            label={t('workshop.notes.outlet')}
            value={outletId}
            onChange={(e) => chooseOutlet(e.target.value)}
            options={outlets.map((o) => ({ value: o.id, label: o.name }))}
          />
        </div>
      )}

      {catalog.ready && !neverSynced && notes.length === 0 && (
        <EmptyState
          icon={<Wrench className="w-10 h-10" />}
          title={t('workshop.notes.emptyTitle')}
          description={t('workshop.notes.emptyBody')}
        />
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {notes.map((note) => {
          const unsynced = station.unsyncedNoteIds.has(note.id)
          const label = [note.vehicle.brand, note.vehicle.model].filter(Boolean).join(' ')
          const total = noteTotal(note)
          return (
            <button
              key={note.id}
              onClick={() => go(note.id)}
              data-testid="note-card"
              className="btn-tile glass-panel group flex flex-col rounded-xl p-4 text-left transition-shadow hover:shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-2xl font-extrabold tracking-wider text-fg">{note.vehicle.plateNumber}</p>
                  {label && <p className="truncate text-sm text-muted">{label}</p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {note.customer?.isMember && (
                    <span className="rounded-full bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">
                      {t('workshop.member')}
                    </span>
                  )}
                  {note.status !== 'open' && (
                    <span className="rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold text-muted">
                      {note.status === 'paid' ? t('workshop.note.statusPaid') : t('workshop.note.statusCancelled')}
                    </span>
                  )}
                  {unsynced && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-warning-bg px-2 py-0.5 text-xs font-semibold text-warning-fg">
                      <CloudOff className="w-3 h-3" /> {t('workshop.offline.notSent')}
                    </span>
                  )}
                </div>
              </div>
              {note.complaint && <p className="mt-2 line-clamp-2 text-sm text-muted">{note.complaint}</p>}
              <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted">
                <p className="flex min-w-0 items-center gap-1.5">
                  <User className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{note.customer?.name ?? t('workshop.walkIn')}</span>
                </p>
                <p className="flex min-w-0 items-center gap-1.5">
                  <Wrench className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{note.mechanic?.name ?? t('workshop.noMechanic')}</span>
                </p>
                <p className="flex items-center gap-1.5">
                  <Package className="h-3.5 w-3.5 shrink-0" /> {note.items.length} {t('workshop.notes.items')}
                </p>
                <p className="flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 shrink-0" /> {timeAgo(note.openedAt, language)}
                </p>
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-border pt-3">
                <span className="text-lg font-bold tabular-nums text-fg">{formatCurrency(total)}</span>
                <span className="inline-flex min-h-10 items-center gap-0.5 text-sm font-semibold text-primary group-hover:underline">
                  {t('workshop.notes.open')} <ChevronRight className="h-3.5 w-3.5" />
                </span>
              </div>
            </button>
          )
        })}
      </div>

      {/* The open note, over the list (phones: full screen). ?note= keeps a link to it. */}
      {noteId && (
        <div
          className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) go(null)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('workshop.notes.noteTitle')}
            data-testid="note-modal"
            className="flex h-full w-full flex-col overflow-hidden bg-surface-soft shadow-2xl sm:h-[92vh] sm:max-w-5xl sm:rounded-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-white px-4 py-2.5 md:px-6">
              <p className="text-sm font-semibold text-muted">{t('workshop.notes.noteTitle')}</p>
              <button
                type="button"
                onClick={() => go(null)}
                aria-label={t('common.close')}
                className="-mr-2 flex h-11 w-11 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-muted hover:text-fg"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain px-4 pt-4 md:px-6 md:pt-6">
              <NoteEditor
                key={noteId}
                noteId={noteId}
                catalog={catalog}
                station={station}
                online={online}
                onBack={() => go(null)}
                inModal
              />
              <div className="h-4" />
            </div>
          </div>
        </div>
      )}

      {outletId && (
        <NewServiceNoteModal
          isOpen={isNewOpen}
          onClose={() => setIsNewOpen(false)}
          outletId={outletId}
          catalog={catalog}
          station={station}
          online={online}
          onOpened={(id) => {
            setIsNewOpen(false)
            go(id)
          }}
        />
      )}
    </div>
  )
}

export default function ServiceNotesPage() {
  return (
    <Suspense fallback={null}>
      <ServiceNotesStation />
    </Suspense>
  )
}
