'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { homeRoute } from '@/lib/rbac/routes'

// The shift is opened and closed from the top bar's Shift button now (4 Dec 2026). Old links, bookmarks and the setup
// guide's step land on the role's start page with that modal open.
export default function EODPage() {
  const router = useRouter()
  useEffect(() => {
    let role = ''
    try {
      role = JSON.parse(localStorage.getItem('user') ?? '{}').role ?? ''
    } catch {
      /* no saved login */
    }
    router.replace(`${homeRoute(role)}?shift=open`)
  }, [router])
  return null
}
