'use client'

import { useEffect, useState } from 'react'
import { liveQuery } from 'dexie'
import { offlineDb } from '@/lib/offline/database'
import { logger } from '@/lib/logger'

/**
 * Quantities sold at an outlet in quick-cashier sales made offline and not yet on the server (waiting, or refused
 * and kept for review: the goods left either way). The stock the server or the cache reports does not count them
 * yet, so the cashier screen takes them off before checking a cart.
 */
export function useUnsentQuantities(outletId: string | undefined): Map<string, number> {
  const [state, setState] = useState<{ outletId: string; sold: Map<string, number> } | null>(null)
  useEffect(() => {
    if (!outletId) return
    const sub = liveQuery(() =>
      offlineDb.transactions
        .where('synced')
        .equals(0)
        .filter((tx) => tx.outletId === outletId)
        .toArray(),
    ).subscribe({
      next: (sales) => {
        const sold = new Map<string, number>()
        for (const sale of sales)
          for (const item of sale.items) sold.set(item.productId, (sold.get(item.productId) ?? 0) + item.quantity)
        setState({ outletId, sold })
      },
      error: (err) => logger.error('Unsent sales query failed', err),
    })
    return () => sub.unsubscribe()
  }, [outletId])
  return state && state.outletId === outletId ? state.sold : EMPTY
}

const EMPTY = new Map<string, number>()
