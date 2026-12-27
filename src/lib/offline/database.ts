/**
 * IndexedDB Offline Database
 *
 * Stores transactions, products, and sync queue when offline.
 * Uses Dexie.js for better IndexedDB API.
 */

import Dexie, { Table } from 'dexie'
import { logger } from '@/lib/logger'
import type { PaymentMethod } from '@/domain/entities/Transaction'
import type { DiscountReason, ManualDiscount } from '@/domain/sales/manualDiscount'

// Offline Transaction - pending sales when offline
export interface OfflineTransaction {
  id?: number
  transactionId: string
  outletId: string
  userId: string
  /** The cashier shift open when the sale was made, so it counts in that shift's cash. */
  shiftId?: string
  items: Array<{
    productId: string
    productName: string
    productSku: string
    quantity: number
    unitPrice: number
    total: number
    /** The catalogue price when the line was sold below it, with the reason. */
    listPrice?: number
    discountReason?: DiscountReason
    discountNote?: string | null
  }>
  subtotal: number
  /** All discounts: the promo plus manualDiscount. */
  discount: number
  /** An amount the cashier took off the whole sale, with its reason. */
  manualDiscount?: ManualDiscount | null
  /** A member chosen at the quick cashier. */
  customerId?: string | null
  total: number
  paymentMethod: PaymentMethod
  amountPaid: number
  change: number
  notes?: string
  promotionId?: string
  promotionName?: string
  /** The number printed on the receipt, when the sale was sent again under another one (see SyncManager). */
  receiptNumber?: string
  timestamp: number
  /**
   * 0 = waiting, 1 = sent. A number, not a boolean: IndexedDB cannot index
   * booleans, so a boolean flag made every "not yet sent" query come back empty
   * and offline sales were never sent.
   */
  synced: 0 | 1
  syncError?: string
  syncAttempts: number
  /**
   * 1 = the server refused it (a 4xx: the sale itself is not acceptable as sent). It is kept, shown to the
   * cashier and not retried until they ask; a sale that failed for a network or server error stays pending.
   */
  failed?: 0 | 1
}

// Cached Product Data for offline access
export interface OfflineProduct {
  id: string
  name: string
  sku: string
  price: number
  category?: string
  barcode?: string
  stock: number
  outletId?: string
  lastSync: number
}

// Cached Outlet Data
export interface OfflineOutlet {
  id: string
  name: string
  address: string
  phone?: string
  lastSync: number
}

// Sync Queue for any offline changes
export interface SyncQueueItem {
  id?: number
  type: 'transaction' | 'stock_update' | 'product_update' | 'outlet_update'
  endpoint: string
  data: any
  timestamp: number
  attempts: number
  lastAttempt?: number
  error?: string
  priority: 'high' | 'normal' | 'low'
}

/**
 * The quick cashier's copy of what it last loaded from the server (catalogue, outlets, stock per outlet),
 * used while offline. One row per list; `owner` is the signed-in user's email, so another login on the same
 * device does not see it. Lived in localStorage before, which caps out at about 5 MB.
 */
export interface PosCacheEntry {
  /** 'products', 'outlets' or 'inventory:<outletId>' */
  key: string
  owner: string
  value: unknown
  savedAt: number
}

// ─── Workshop cashier station (offline mode) ────────────────────────────────

export interface WsProduct {
  id: string
  name: string
  sku: string
  barcode: string | null
  category: string | null
  price: number
  itemType: string
  stockBehavior: string
}

export interface WsStock {
  productId: string
  outletId: string
  stock: number
}

export interface WsCustomer {
  id: string
  name: string
  phone: string | null
  isMember: boolean
  memberCode: string | null
}

export interface WsVehicle {
  id: string
  plateNumber: string
  brand: string | null
  model: string | null
  customerId: string | null
}

export interface WsMechanic {
  id: string
  name: string
}

export interface WsOutlet {
  id: string
  name: string
  address: string
}

export interface WsShift {
  id: string
  outletId: string
  deviceId: string | null
}

/** A service note as the station shows it (same shape as the server's ServiceOrder). */
export interface WsNote {
  id: string
  outletId: string
  status: 'open' | 'paid' | 'cancelled'
  vehicle: {
    id: string | null
    plateNumber: string
    brand: string | null
    model: string | null
    customerId: string | null
  }
  customer: { id: string; name: string; phone: string | null; isMember: boolean; memberCode: string | null } | null
  mechanic: { id: string; name: string } | null
  complaint: string | null
  odometerKm: number | null
  openedAt: string
  items: {
    productId: string
    productName: string
    productSku: string
    itemType: string
    quantity: number
    unitPrice: number | null
    listPrice: number
    /** Why the line is charged below its list price. */
    priceReason?: DiscountReason | null
    priceNote?: string | null
  }[]
  /** An amount off the whole note, with its reason. */
  discount?: ManualDiscount | null
  /** Set when paid on this station and not yet confirmed by the server. */
  paid?: { transactionNumber: string; total: number; amountPaid: number; change: number; at: string }
  cancelReason?: string
}

/** One operation waiting to be sent, or refused by the server and kept for review. */
export interface WsOutboxItem {
  seq?: number
  opId: string
  kind: string
  noteId: string | null
  /** The OfflineOp as sent to workshop.offline.push. */
  op: unknown
  /** Who recorded it; only that user's session sends it. */
  owner: string
  status: 'pending' | 'done' | 'failed'
  error?: string
  attempts: number
  createdAt: number
}

export interface WsMeta {
  key: string
  value: unknown
}

/**
 * Main Offline Database
 */
/**
 * Stock filled in on the quick cashier while offline (stock.fillAtCounter): kept here and sent before the sales,
 * which the server would otherwise refuse for want of stock. `fillId` makes a resend count once.
 */
export interface OfflineStockFill {
  id?: number
  fillId: string
  outletId: string
  productId: string
  productName: string
  quantity: number
  note: string | null
  /** When it was filled in on the device (ms). */
  at: number
  userId: string | null
  /** 0 = waiting, 1 = on the server. */
  synced: 0 | 1
  /** 1 = refused by the server for good; it stays for the record and no longer counts as stock. */
  failed?: 0 | 1
  error?: string
}

class OfflineDatabase extends Dexie {
  // Tables
  transactions!: Table<OfflineTransaction, number>
  products!: Table<OfflineProduct, string>
  outlets!: Table<OfflineOutlet, string>
  syncQueue!: Table<SyncQueueItem, number>
  wsProducts!: Table<WsProduct, string>
  wsStock!: Table<WsStock, [string, string]>
  wsCustomers!: Table<WsCustomer, string>
  wsVehicles!: Table<WsVehicle, string>
  wsMechanics!: Table<WsMechanic, string>
  wsOutlets!: Table<WsOutlet, string>
  wsShifts!: Table<WsShift, string>
  wsNotes!: Table<WsNote, string>
  wsOutbox!: Table<WsOutboxItem, number>
  wsMeta!: Table<WsMeta, string>
  posCache!: Table<PosCacheEntry, string>
  stockFills!: Table<OfflineStockFill, number>

  constructor() {
    super('LakuPOSOfflineDB')

    // Define schema
    this.version(1).stores({
      transactions: '++id, transactionId, outletId, userId, timestamp, synced, syncAttempts',
      products: 'id, sku, barcode, outletId, lastSync',
      outlets: 'id, lastSync',
      syncQueue: '++id, type, endpoint, timestamp, attempts, priority',
    })

    // v2: the workshop station tables, and `synced` as 0/1 (see OfflineTransaction).
    this.version(2)
      .stores({
        wsProducts: 'id, sku, barcode',
        wsStock: '[productId+outletId]',
        wsCustomers: 'id',
        wsVehicles: 'id, plateNumber, customerId',
        wsMechanics: 'id',
        wsOutlets: 'id',
        wsShifts: 'id, outletId',
        wsNotes: 'id, outletId, status',
        wsOutbox: '++seq, opId, noteId, status, owner',
        wsMeta: 'key',
      })
      .upgrade((tx) =>
        tx
          .table('transactions')
          .toCollection()
          .modify((t: { synced: unknown }) => {
            t.synced = t.synced ? 1 : 0
          }),
      )

    // v3: the quick cashier's offline copy of products, outlets and stock (was localStorage).
    this.version(3).stores({
      posCache: 'key',
    })

    // v4: stock filled in on the quick cashier while offline.
    this.version(4).stores({
      stockFills: '++id, fillId, outletId, synced',
    })
  }

  /**
   * Cleanup old synced data
   * Keeps last 30 days of synced transactions
   */
  async cleanup() {
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000

    // Delete old synced transactions
    await this.transactions
      .where('timestamp')
      .below(thirtyDaysAgo)
      .filter((item) => item.synced === 1)
      .delete()

    // Delete old products (> 7 days not synced)
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000
    await this.products.where('lastSync').below(sevenDaysAgo).delete()

    // Delete completed sync queue items
    await this.syncQueue
      .where('attempts')
      .above(5) // Remove items that failed 5+ times
      .delete()

    logger.success('Offline database cleanup completed')
  }

  /**
   * Get storage usage
   */
  async getStorageInfo() {
    if ('storage' in navigator && 'estimate' in navigator.storage) {
      const estimate = await navigator.storage.estimate()
      return {
        usage: estimate.usage || 0,
        quota: estimate.quota || 0,
        percentage: estimate.quota ? ((estimate.usage || 0) / estimate.quota) * 100 : 0,
      }
    }
    return null
  }

  /**
   * Request persistent storage (prevents eviction)
   */
  async requestPersistentStorage() {
    if ('storage' in navigator && 'persist' in navigator.storage) {
      const isPersisted = await navigator.storage.persist()
      logger.info(`Persistent storage: ${isPersisted ? 'granted' : 'denied'}`)
      return isPersisted
    }
    return false
  }

  /**
   * Get sync statistics
   */
  async getSyncStats() {
    const [pendingTransactions, failedTransactions, queuedItems, totalProducts] = await Promise.all([
      this.transactions
        .where('synced')
        .equals(0)
        .filter((t) => t.failed !== 1)
        .count(), // 0 = false in IndexedDB
      this.transactions
        .where('synced')
        .equals(0)
        .filter((t) => t.failed === 1)
        .count(),
      this.syncQueue.count(),
      this.products.count(),
    ])

    return {
      pendingTransactions,
      failedTransactions,
      queuedItems,
      totalProducts,
    }
  }
}

// Export singleton instance
export const offlineDb = new OfflineDatabase()

// Initialize on load
if (typeof window !== 'undefined') {
  // Request persistent storage
  offlineDb.requestPersistentStorage().catch((err) => logger.error('Failed to request persistent storage:', err))

  // Run cleanup on init
  offlineDb.cleanup().catch((err) => logger.error('Failed to cleanup offline database:', err))

  // Periodic cleanup (every 24 hours)
  setInterval(
    () => {
      offlineDb.cleanup().catch((err) => logger.error('Failed periodic cleanup:', err))
    },
    24 * 60 * 60 * 1000,
  )
}
