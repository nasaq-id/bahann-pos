'use client'

import { useEffect, useState } from 'react'

/** The signed-in role from the saved login (localStorage `user`); null until read in the browser. */
export function useSavedRole(): string | null {
  const [role, setRole] = useState<string | null>(null)
  useEffect(() => {
    let saved = ''
    try {
      saved = JSON.parse(localStorage.getItem('user') ?? '{}').role ?? ''
    } catch {
      /* no saved login */
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the saved login exists only in the browser
    setRole(saved)
  }, [])
  return role
}
