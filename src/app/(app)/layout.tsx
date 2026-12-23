'use client'

import { AppLayout } from '@/components/layout/AppLayout'
import { EmailVerificationBanner } from '@/components/layout/EmailVerificationBanner'
import { PlanExpiryBanner } from '@/components/layout/PlanExpiryBanner'
import { ImpersonationBanner } from '@/components/layout/ImpersonationBanner'
import { ImpersonationGuard } from '@/components/layout/ImpersonationGuard'
import { useEffect, useState } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import { trpc } from '@/lib/trpc/client'
import { isRouteEnabled } from '@/lib/business/modules'
import { canOpenRoute, homeRoute } from '@/lib/rbac/routes'

/**
 * Routes that only make sense inside a tenant. A platform superadmin reaches
 * these by impersonating a tenant, which is audited — otherwise they would land
 * on tenant pages showing their own tenant's data mixed into the platform view.
 */
const TENANT_ROUTE_PREFIXES = [
  '/dashboard',
  '/pos',
  '/warehouse',
  '/reports',
  '/products',
  '/outlets',
  '/transactions',
  '/payments',
  '/expenses',
  '/promotions',
  '/eod',
  '/alerts',
  '/approvals',
  '/settings',
]

export default function AppGroupLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  // The signed-in role, read once from the saved login; null until the browser has it.
  const [role, setRole] = useState<string | null>(null)

  // Skip profile check on the setup page itself to avoid redirect loop
  const isSetupPage = pathname === '/setup'

  const { data: profile, isLoading: profileLoading } = trpc.businessProfile.getMyProfile.useQuery(undefined, {
    enabled: !isSetupPage,
  })

  // Server-authoritative: never inferred from localStorage.
  const { data: impersonationState } = trpc.impersonation.current.useQuery(undefined, {
    staleTime: 15_000,
    retry: false,
  })

  useEffect(() => {
    const user = localStorage.getItem('user')
    if (!user) {
      router.push('/login')
      return
    }

    // Redirect to setup if no business profile exists (and not already on setup page)
    if (!isSetupPage && !profileLoading && profile === null) {
      router.push('/setup')
      return
    }

    // A superadmin who is not impersonating belongs on the platform panel only.
    // Wait for the query to resolve before acting, so a slow response can never
    // bounce someone who is legitimately impersonating.
    if (impersonationState && !impersonationState.impersonating) {
      let role = ''
      try {
        role = JSON.parse(user).role ?? ''
      } catch {
        return
      }

      const isTenantRoute = TENANT_ROUTE_PREFIXES.some(
        (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
      )

      if (role === 'super_admin' && isTenantRoute) {
        router.replace('/admin')
        return
      }
    }

    // A route owned by a module this business type does not enable (the warehouse
    // for a service business, say) is not reachable, so a bookmark cannot open a
    // surface the sidebar no longer offers. Only acts once the profile is known.
    let savedRole = ''
    try {
      savedRole = JSON.parse(user).role ?? ''
    } catch {
      /* treated as no role */
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the saved login exists only in the browser
    setRole(savedRole)
    if (!isSetupPage && profile && !isRouteEnabled(pathname, profile.enabledModules)) {
      router.replace(homeRoute(savedRole))
      return
    }

    // A page that is not the role's (a cashier on the dashboard or reports, say) goes to the role's own start page.
    if (!canOpenRoute(savedRole, pathname)) {
      router.replace(homeRoute(savedRole))
    }
  }, [router, profile, profileLoading, isSetupPage, impersonationState, pathname])

  // Show loading while checking profile (except on setup page), and instead of a page the role may not open, so its
  // data is never asked for while the redirect happens.
  if ((!isSetupPage && profileLoading) || role === null || !canOpenRoute(role, pathname)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <ImpersonationGuard />
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500" />
      </div>
    )
  }

  // First-run setup is a page of its own, like login: no sidebar or menu to wander off into yet.
  if (isSetupPage)
    return (
      <>
        <ImpersonationGuard />
        {children}
      </>
    )

  return (
    <AppLayout>
      <ImpersonationGuard />
      <ImpersonationBanner />
      <EmailVerificationBanner />
      <PlanExpiryBanner />
      {children}
    </AppLayout>
  )
}
