'use client'

import { createContext, ReactNode, useContext, useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { trpc } from '@/lib/trpc/client'
import { hasPermission, PERMISSIONS } from '@/lib/rbac/permissions'
import type { SetupGuide, SetupStep, SetupStepKey } from '@/domain/services/SetupGuide'
import { isStepPage } from './setupSteps'

// The owner's setup guide, shared by the sidebar status, the top-bar button on phones, the panel and
// the banner on the page a step leads to (the "tour"). Modelled on the Asisten Cerdas of Edura Teacher:
// one next step with one button, progress per phase, and it opens by itself only when something changed.

const TOUR_KEY = 'lakupos.setup.tour'
// Per account on this device; the stored user has no id, so its email names it.
const seenKey = (account: string) => `lakupos.setup.seen.${account}`
const hiddenKey = (account: string) => `lakupos.setup.hidden.${account}`

function read(storage: 'localStorage' | 'sessionStorage', key: string): string | null {
  try { return window[storage].getItem(key) } catch { return null }
}
function write(storage: 'localStorage' | 'sessionStorage', key: string, value: string | null) {
  try {
    if (value === null) window[storage].removeItem(key)
    else window[storage].setItem(key, value)
  } catch { /* storage blocked: the guide still works, it just forgets */ }
}

/** The required steps that are done, as one comparable string. */
const doneSignature = (guide: SetupGuide) =>
  guide.phases.flatMap((p) => p.steps).filter((s) => s.done && !s.optional).map((s) => s.key).join(',')

interface SetupGuideContextValue {
  guide: SetupGuide | undefined
  /** The sidebar status and the top-bar button show (owner or admin, guide loaded, not hidden). */
  visible: boolean
  open: boolean
  setOpen: (open: boolean) => void
  /** The step the owner went to from the guide; its page shows a banner until it is closed. */
  tour: SetupStepKey | null
  startStep: (step: SetupStep) => void
  endTour: () => void
  /** Hide the guide once the store is ready. It comes back by itself if a required step is undone. */
  hide: () => void
}

const SetupGuideContext = createContext<SetupGuideContextValue | null>(null)

export function useSetupGuide() {
  return useContext(SetupGuideContext)
}

export function SetupGuideProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const utils = trpc.useUtils()
  const queryClient = useQueryClient()

  const [user, setUser] = useState<{ email: string; role: string } | null>(null)
  const [open, setOpen] = useState(false)
  const [tour, setTour] = useState<SetupStepKey | null>(null)
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    try {
      const u = JSON.parse(localStorage.getItem('user') ?? 'null')
      if (u?.email) setUser({ email: u.email, role: u.role ?? '' })
      if (u?.email) setHidden(read('localStorage', hiddenKey(u.email)) === '1')
    } catch { /* no user: the layout sends them to login */ }
    setTour(read('sessionStorage', TOUR_KEY) as SetupStepKey | null)
  }, [])

  const { data: impersonation } = trpc.impersonation.current.useQuery(undefined, { staleTime: 15_000, retry: false })
  // Owners and admins set a store up; a superadmin only inside a store they are impersonating.
  const enabled = !!user && hasPermission(user.role, PERMISSIONS.SETTINGS_MANAGE)
    && (user.role !== 'super_admin' || impersonation?.impersonating === true)

  const { data: guide } = trpc.businessProfile.setupGuide.useQuery(undefined, { enabled, retry: false, staleTime: 20_000 })
  const watching = enabled && (!guide?.ready || tour !== null)

  // A step is done by what the store has, so look again after each page change and after anything is saved.
  useEffect(() => {
    if (watching) void utils.businessProfile.setupGuide.invalidate()
  }, [pathname, watching, utils])
  useEffect(() => {
    if (!watching) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return
      clearTimeout(timer)
      timer = setTimeout(() => void utils.businessProfile.setupGuide.invalidate(), 1200)
    })
    return () => { unsubscribe(); clearTimeout(timer) }
  }, [watching, queryClient, utils])

  // Open by itself once to welcome a store that is not ready, and again when a step got done. Not on
  // the cashier pages (a sale is in progress there), and not on a step's page, whose banner says it.
  const signature = guide && !guide.ready ? doneSignature(guide) : null
  useEffect(() => {
    if (!user || signature === null) return
    const before = read('localStorage', seenKey(user.email))
    write('localStorage', seenKey(user.email), signature)
    if (pathname.startsWith('/pos')) return
    const seen = new Set((before ?? '').split(','))
    const progressed = signature.split(',').some((k) => k && !seen.has(k))
    // The step's own page already says so in its banner.
    const tourStep = guide?.phases.flatMap((p) => p.steps).find((s) => s.key === read('sessionStorage', TOUR_KEY))
    const onTourPage = !!tourStep && isStepPage(tourStep, pathname)
    if (before === null || (progressed && !onTourPage)) setOpen(true)
    // Only a change of progress decides, not every page the owner opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, signature])

  const startStep = (step: SetupStep) => {
    write('sessionStorage', TOUR_KEY, step.key)
    setTour(step.key)
    setOpen(false)
    router.push(step.href)
  }
  const endTour = () => {
    write('sessionStorage', TOUR_KEY, null)
    setTour(null)
  }
  const hide = () => {
    if (user) write('localStorage', hiddenKey(user.email), '1')
    setHidden(true)
    setOpen(false)
    endTour()
  }

  const visible = enabled && !!guide && !(hidden && guide.ready)

  return (
    <SetupGuideContext.Provider value={{ guide, visible, open: open && !!guide, setOpen, tour, startStep, endTour, hide }}>
      {children}
    </SetupGuideContext.Provider>
  )
}
