'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { trpc } from '@/lib/trpc/client'
import { useStoreHost } from '@/components/auth/AuthShell'

/**
 * On a store's own domain (e.g. mrbengkel.com) the browser tab shows the store's name and its tab icon (else its
 * logo) instead of Laku POS.
 * Done in the browser so every page stays static: the root layout's metadata is Laku POS's, and this puts the
 * store's back after each navigation and whenever something rewrites the title.
 */
export function StoreDocumentBrand() {
  const host = useStoreHost()
  const pathname = usePathname()
  const { data: store } = trpc.businessProfile.storeBranding.useQuery(
    { host: host ?? '' },
    { enabled: !!host, staleTime: Infinity, retry: false },
  )

  useEffect(() => {
    if (!store) return
    const icon = store.iconUrl ?? store.logoUrl
    const apply = () => {
      if (document.title !== store.name) document.title = store.name
      if (!icon) return
      for (const rel of ['icon', 'apple-touch-icon']) {
        const links = document.head.querySelectorAll<HTMLLinkElement>(`link[rel="${rel}"]`)
        if (links.length === 0) {
          const link = document.createElement('link')
          link.rel = rel
          link.href = icon
          document.head.appendChild(link)
        }
        links.forEach((link) => {
          if (link.href !== icon) {
            link.href = icon
            link.removeAttribute('type')
          }
        })
      }
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true })
    return () => observer.disconnect()
  }, [store, pathname])

  return null
}
