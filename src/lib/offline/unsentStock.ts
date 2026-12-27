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

/**
 * Units filled in at an outlet on the quick cashier while offline and not yet on the server. Added to the stock the
 * cache reports, so the product can be sold at once; a fill the server refused no longer counts.
 */
export function useUnsentFills(outletId: string | undefined): Map<string, number> {
  const [state, setState] = useState<{ outletId: string; filled: Map<string, number> } | null>(null)
  useEffect(() => {
    if (!outletId) return
    const sub = liveQuery(() =>
      offlineDb.stockFills
        .where('synced')
        .equals(0)
        .filter((f) => f.outletId === outletId && f.failed !== 1)
        .toArray(),
    ).subscribe({
      next: (fills) => {
        const filled = new Map<string, number>()
        for (const fill of fills) filled.set(fill.productId, (filled.get(fill.productId) ?? 0) + fill.quantity)
        setState({ outletId, filled })
      },
      error: (err) => logger.error('Unsent stock fills query failed', err),
    })
    return () => sub.unsubscribe()
  }, [outletId])
  return state && state.outletId === outletId ? state.filled : EMPTY
}
