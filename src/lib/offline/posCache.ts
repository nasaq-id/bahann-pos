import { offlineDb } from './database'
import { logger } from '@/lib/logger'

/**
 * The quick cashier's offline copy of products, outlets and stock per outlet, in IndexedDB.
 * Keys: 'products', 'outlets', 'inventory:<outletId>', 'shift:<outletId>' (the cashier's open shift, so a sale
 * made offline after a reload still belongs to it).
 */
export type PosCacheKey = 'products' | 'outlets' | `inventory:${string}` | `shift:${string}`

// Where the same lists lived in localStorage before; moved over on first read, then removed.
const LEGACY_KEYS: Record<string, (key: PosCacheKey) => string> = {
  products: () => 'lakupos-products-cache',
  outlets: () => 'lakupos-outlets-cache',
  inventory: (key) => `lakupos-inventory-cache:${key.slice('inventory:'.length)}`,
}

function legacyKey(key: PosCacheKey): string | null {
  const legacy = LEGACY_KEYS[key.split(':')[0]]
  return legacy ? legacy(key) : null
}

/** The signed-in user's email: a cache saved by another login on this device is not used. */
function cacheOwner(): string {
  try {
    return JSON.parse(localStorage.getItem('user') ?? '{}').email ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

export async function writePosCache(key: PosCacheKey, value: unknown): Promise<void> {
  try {
    await offlineDb.posCache.put({ key, owner: cacheOwner(), value, savedAt: Date.now() })
    const legacy = legacyKey(key)
    try {
      if (legacy) localStorage.removeItem(legacy)
    } catch {}
  } catch (err) {
    // The live data still works; only the offline fallback is stale.
    logger.warn(`Could not save the offline copy of ${key}`, { error: String(err) })
  }
}

export async function readPosCache<T>(key: PosCacheKey): Promise<T | undefined> {
  try {
    const row = await offlineDb.posCache.get(key)
    if (row) return row.owner === cacheOwner() ? (row.value as T) : undefined

    const legacyName = legacyKey(key)
    const legacy = legacyName ? localStorage.getItem(legacyName) : null
    if (!legacy) return undefined
    const value = JSON.parse(legacy) as T
    await writePosCache(key, value)
    return value
  } catch (err) {
    logger.warn(`Could not read the offline copy of ${key}`, { error: String(err) })
    return undefined
  }
}
