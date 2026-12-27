/**
 * Offline Sync Manager
 *
 * Handles syncing offline data when connection is restored.
 * Auto-syncs every 30 seconds when online.
 */

import { TRPCClientError } from '@trpc/client'
import { offlineDb, type OfflineTransaction } from './database'
import { stationId, stationOwner } from './workshop/station'
import { flushPendingCancels } from './pendingCancels'
import { vanillaTrpc } from '@/lib/trpc/client'
import { logger } from '@/lib/logger'
import { generateTransactionId } from '@/lib/utils'
import { isOtherSale } from '@/lib/pos/saleAttempt'

export type SyncStatus = 'idle' | 'syncing' | 'success' | 'error'

/** Wait after the last change before reporting the device status, so a burst of changes sends one report. */
const REPORT_DEBOUNCE_MS = 2000

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error'
}

/**
 * The server answered and refused the sale as sent (4xx), so sending it again unchanged will not help. A signed-out
 * session (401), a timeout (408) and rate limiting (429) are temporary; so is no answer at all or a server fault.
 */
function isRefusal(error: unknown): boolean {
  if (!(error instanceof TRPCClientError)) return false
  const status = (error.data as { httpStatus?: number } | undefined)?.httpStatus
  // 412: the impersonation this screen showed is over (src/server/trpc.ts); the sale waits for its own person.
  return !!status && status >= 400 && status < 500 && ![401, 408, 412, 429].includes(status)
}

/** The signed-in user's id as the app stores it at login; null when unknown. */
function signedInUserId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    return (JSON.parse(localStorage.getItem('user') ?? '{}') as { id?: string }).id ?? null
  } catch {
    return null
  }
}

function toTransactionCreateInput(transaction: OfflineTransaction) {
  return {
    transactionId: transaction.transactionId,
    outletId: transaction.outletId,
    shiftId: transaction.shiftId,
    items: transaction.items.map((item) => ({
      productId: item.productId,
      productName: item.productName,
      productSku: item.productSku,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      ...(item.discountReason && item.listPrice !== undefined && item.unitPrice < item.listPrice
        ? { priceOverride: { unitPrice: item.unitPrice, reason: item.discountReason, note: item.discountNote ?? null } }
        : {}),
    })),
    paymentMethod: transaction.paymentMethod,
    amountPaid: transaction.amountPaid,
    // `discount` holds every discount; the manual part travels on its own.
    discountAmount: transaction.discount - (transaction.manualDiscount?.amount ?? 0),
    // The promotion is recorded with the sale, in the same checkout.
    promotionId: transaction.promotionId,
    manualDiscount: transaction.manualDiscount ?? undefined,
    notes: transaction.notes,
    customerId: transaction.customerId ?? undefined,
    // Already paid at the counter: recorded at its own time, never refused for stock.
    offline: { occurredAt: new Date(transaction.timestamp).toISOString() },
  }
}

export class SyncManager {
  private syncInProgress = false
  private syncInterval: NodeJS.Timeout | null = null
  private onlineListener: (() => void) | null = null
  private offlineListener: (() => void) | null = null
  private statusListeners: Set<(status: SyncStatus) => void> = new Set()
  private reportTimer: ReturnType<typeof setTimeout> | null = null
  /** What the server was last told (see reportStatus), so an unchanged state is not sent again. */
  private lastReported: string | null = null
  /** A forced report is waiting in the debounce: a later unforced change must not drop the force. */
  private reportForced = false
  private changeListener: (() => void) | null = null
  private visibilityListener: (() => void) | null = null

  /**
   * Start the sync manager
   */
  start() {
    if (typeof window === 'undefined') return

    // Listen for network status changes
    this.onlineListener = () => {
      logger.info('Network restored - starting sync')
      this.notifyStatus('idle')
      this.syncAll()
      this.scheduleReport(true)
    }

    this.offlineListener = () => {
      logger.info('Network lost - entering offline mode')
      this.notifyStatus('idle')
    }

    window.addEventListener('online', this.onlineListener)
    window.addEventListener('offline', this.offlineListener)

    // The device status follows every change of the queues: a sale queued or sent, a workshop operation sent
    // (the workshop outbox flushes on its own loop, after this sync may have reported), and a return to the page.
    this.changeListener = () => this.scheduleReport(false)
    window.addEventListener('offline-queue-updated', this.changeListener)
    window.addEventListener('ws-outbox-changed', this.changeListener)
    this.visibilityListener = () => {
      if (document.visibilityState === 'visible') this.scheduleReport(true)
    }
    document.addEventListener('visibilitychange', this.visibilityListener)

    // Periodic sync every 30 seconds when online
    this.syncInterval = setInterval(() => {
      if (navigator.onLine && !this.syncInProgress) {
        this.syncAll()
      }
    }, 30000)

    // Initial sync if online
    if (navigator.onLine) {
      setTimeout(() => this.syncAll(), 2000) // Delay 2s after init
    }

    logger.success('Sync manager started')
  }

  /**
   * Stop the sync manager
   */
  stop() {
    if (this.onlineListener) {
      window.removeEventListener('online', this.onlineListener)
    }
    if (this.offlineListener) {
      window.removeEventListener('offline', this.offlineListener)
    }
    if (this.syncInterval) {
      clearInterval(this.syncInterval)
    }
    if (this.changeListener) {
      window.removeEventListener('offline-queue-updated', this.changeListener)
      window.removeEventListener('ws-outbox-changed', this.changeListener)
    }
    if (this.visibilityListener) {
      document.removeEventListener('visibilitychange', this.visibilityListener)
    }
    if (this.reportTimer) clearTimeout(this.reportTimer)

    logger.info('Sync manager stopped')
  }

  /**
   * Add status listener
   */
  onStatusChange(listener: (status: SyncStatus) => void) {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  /**
   * Notify all listeners
   */
  private notifyStatus(status: SyncStatus) {
    this.statusListeners.forEach((listener) => listener(status))
  }

  /**
   * Sync all pending data
   */
  async syncAll() {
    if (this.syncInProgress || !navigator.onLine) {
      return
    }

    this.syncInProgress = true
    this.notifyStatus('syncing')

    logger.info('Starting sync...')

    try {
      // 1. Stock filled in offline goes first: the sales that follow need it, and the server refuses a sale of a
      // product with no stock. While one is still waiting, the sales wait too, or they would be refused for good.
      const fillsSent = await this.syncStockFills()

      // 2. Sync pending transactions (highest priority)
      const syncedTransactions = fillsSent ? await this.syncTransactions() : 0

      // 3. Cancel quick-cashier QRIS/transfer checkouts left unpaid while offline (returns their stock)
      await flushPendingCancels().catch((error) =>
        logger.warn('Kept checkout cancellations not sent', { error: getErrorMessage(error) }),
      )

      // 4. Sync queue items
      const syncedQueue = await this.syncQueue()

      // 5. Pull latest product data (if needed)
      await this.pullProducts()

      // 6. Cleanup old data
      await offlineDb.cleanup()

      logger.success(`Sync completed: ${syncedTransactions} transactions, ${syncedQueue} queue items`)
      this.notifyStatus('success')
      await this.reportStatus(false)

      // Dispatch event for UI updates
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('sync-completed', {
            detail: {
              transactions: syncedTransactions,
              queueItems: syncedQueue,
            },
          }),
        )
      }
    } catch (error) {
      logger.error('Sync failed:', error)
      this.notifyStatus('error')
    } finally {
      this.syncInProgress = false

      // Auto-reset to idle after 3 seconds
      setTimeout(() => {
        if (!this.syncInProgress) {
          this.notifyStatus('idle')
        }
      }, 3000)
    }
  }

  /**
   * Stock filled in on the quick cashier while offline, oldest first, the signed-in cashier's only (the server
   * records the fill under the caller). Returns false while one of them is still waiting for a resend.
   */
  private async syncStockFills(): Promise<boolean> {
    const me = signedInUserId()
    const fills = await offlineDb.stockFills
      .where('synced')
      .equals(0)
      .filter((f) => f.failed !== 1 && (!me || !f.userId || f.userId === me))
      .sortBy('at')
    let allSent = true
    for (const fill of fills) {
      try {
        await vanillaTrpc.stock.fillAtCounter.mutate({
          productId: fill.productId,
          outletId: fill.outletId,
          quantity: fill.quantity,
          note: fill.note,
          offline: { fillId: fill.fillId, occurredAt: new Date(fill.at).toISOString(), deviceId: await stationId() },
        })
        await offlineDb.stockFills.update(fill.id!, { synced: 1, error: undefined })
      } catch (error: unknown) {
        const refused = isRefusal(error)
        await offlineDb.stockFills.update(fill.id!, { error: getErrorMessage(error), failed: refused ? 1 : 0 })
        logger.error(`Failed to send stock fill ${fill.fillId}:`, undefined, { error: getErrorMessage(error), refused })
        if (!refused) allSent = false
      }
    }
    return allSent
  }

  /**
   * Sync offline transactions
   */
  private async syncTransactions(): Promise<number> {
    // Waiting sales, oldest first. A refused one waits for the cashier (retryFailed); every other failure is
    // retried on each run, however many times: the customer has paid, so the sale must reach the server.
    // Only the signed-in cashier's sales: the server records a sale for the caller and their own shift, so a sale
    // another cashier made offline on this device waits here until that cashier signs in again.
    const me = signedInUserId()
    const pendingTransactions: OfflineTransaction[] = await offlineDb.transactions
      .where('synced')
      .equals(0) // 0 = false in IndexedDB
      .filter((tx) => tx.failed !== 1 && (!me || !tx.userId || tx.userId === 'anonymous' || tx.userId === me))
      .sortBy('timestamp')

    let syncedCount = 0

    for (const transaction of pendingTransactions) {
      try {
        // The promotion travels with the sale and is recorded in the same checkout.
        const result = await vanillaTrpc.transactions.create.mutate(toTransactionCreateInput(transaction))

        // The number was kept from an online checkout whose answer was lost (src/lib/pos/saleAttempt.ts). If the
        // server holds another sale under it (another total, or a QRIS still waiting), that earlier checkout got
        // through and this cash sale is not recorded yet: it is sent again under a new number.
        if (isOtherSale(result, transaction.total)) {
          const renumbered = generateTransactionId()
          await offlineDb.transactions.update(transaction.id!, {
            transactionId: renumbered,
            receiptNumber: transaction.receiptNumber ?? transaction.transactionId,
            notes: [transaction.notes, `Offline receipt ${transaction.transactionId}`].filter(Boolean).join(' | '),
            syncAttempts: transaction.syncAttempts + 1,
          })
          logger.warn(`Number ${transaction.transactionId} holds another sale; resending as ${renumbered}`)
          continue
        }

        await offlineDb.transactions.update(transaction.id!, {
          synced: 1,
          syncError: undefined,
          syncAttempts: transaction.syncAttempts + 1,
        })
        syncedCount++
        logger.success(`Synced transaction: ${transaction.transactionId}`)
      } catch (error: unknown) {
        const errorMessage = getErrorMessage(error)
        const refused = isRefusal(error)
        await offlineDb.transactions.update(transaction.id!, {
          syncError: errorMessage,
          syncAttempts: transaction.syncAttempts + 1,
          failed: refused ? 1 : 0,
        })
        logger.error(`Failed to sync transaction ${transaction.transactionId}:`, undefined, {
          error: errorMessage,
          refused,
        })
      }
    }

    return syncedCount
  }

  /** The cashier asks to send refused sales again (for example after the product was set up again). */
  async retryFailed(): Promise<void> {
    await offlineDb.transactions
      .where('synced')
      .equals(0)
      .filter((t) => t.failed === 1)
      .modify({ failed: 0 })
    window.dispatchEvent(new CustomEvent('offline-queue-updated'))
    await this.syncAll()
  }

  /**
   * Reports the device status shortly after a change (debounced). `force` sends it even when the counts are the
   * ones already reported, to refresh "last seen" after coming back online or to the page.
   */
  private scheduleReport(force: boolean) {
    if (typeof window === 'undefined') return
    if (this.reportTimer) clearTimeout(this.reportTimer)
    const forced = force || this.reportForced
    this.reportForced = forced
    this.reportTimer = setTimeout(() => {
      this.reportTimer = null
      this.reportForced = false
      if (navigator.onLine) void this.reportStatus(forced)
    }, REPORT_DEBOUNCE_MS)
  }

  /**
   * Tells the server what this device still holds (device_sync_status), so the owner can see unsent or refused
   * sales on a device. Sent when the counts differ from the last report, or when forced. Best effort: a failure
   * here never stops the sync.
   */
  private async reportStatus(force: boolean): Promise<void> {
    try {
      const owner = stationOwner()
      const waiting = await offlineDb.transactions.where('synced').equals(0).toArray()
      const pending = waiting.filter((t) => t.failed !== 1)
      const [pendingOps, failedOps] = await Promise.all([
        offlineDb.wsOutbox
          .where('status')
          .equals('pending')
          .filter((o) => o.owner === owner)
          .count(),
        offlineDb.wsOutbox
          .where('status')
          .equals('failed')
          .filter((o) => o.owner === owner)
          .count(),
      ])
      const oldest = pending.reduce<number | null>(
        (min, t) => (min === null || t.timestamp < min ? t.timestamp : min),
        null,
      )
      const outletId =
        waiting[0]?.outletId ??
        (typeof localStorage !== 'undefined' ? localStorage.getItem('lakupos-outlet') : null) ??
        undefined
      const report = {
        deviceKey: await stationId(),
        outletId: outletId || undefined,
        pendingSales: pending.length,
        failedSales: waiting.length - pending.length,
        pendingOps,
        failedOps,
        oldestPendingAt: oldest ? new Date(oldest).toISOString() : undefined,
      }
      const signature = JSON.stringify(report)
      if (!force && signature === this.lastReported) return
      await vanillaTrpc.posDevices.reportSync.mutate(report)
      this.lastReported = signature
    } catch (error) {
      logger.warn('Could not report the sync status', { error: getErrorMessage(error) })
    }
  }

  /**
   * Sync queue items
   */
  private async syncQueue(): Promise<number> {
    const queueItems = await offlineDb.syncQueue.where('attempts').below(5).toArray()

    let syncedCount = 0

    for (const item of queueItems) {
      // Skip if recently attempted (< 1 minute ago)
      if (item.lastAttempt && Date.now() - item.lastAttempt < 60000) {
        continue
      }

      try {
        const response = await fetch(item.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(item.data),
        })

        if (response.ok) {
          await offlineDb.syncQueue.delete(item.id!)
          syncedCount++
          logger.success(`Synced queue item: ${item.type}`)
        } else {
          throw new Error(`HTTP ${response.status}`)
        }
      } catch (error: unknown) {
        const errorMessage = getErrorMessage(error)
        await offlineDb.syncQueue.update(item.id!, {
          attempts: item.attempts + 1,
          lastAttempt: Date.now(),
          error: errorMessage,
        })
        logger.error(`Failed to sync queue item ${item.id}:`, undefined, { error: errorMessage })
      }
    }

    return syncedCount
  }

  /**
   * Pull latest product data
   * TODO: Implement tRPC endpoint /api/trpc/products.getAllForOffline
   */
  private async pullProducts() {
    try {
      // Only pull if no products cached or very old
      const productCount = await offlineDb.products.count()
      if (productCount > 0) {
        const oldestProduct = await offlineDb.products.orderBy('lastSync').first()
        const hoursSinceSync = oldestProduct ? (Date.now() - oldestProduct.lastSync) / (1000 * 60 * 60) : 999

        // Skip if synced within last 6 hours
        if (hoursSinceSync < 6) {
          return
        }
      }

      // DISABLED: Endpoint not implemented yet
      // console.log('📥 Pulling latest products...')
      // const response = await fetch('/api/trpc/products.getAllForOffline')
      //
      // if (response.ok) {
      //   const data = await response.json()
      //   const products = data.result?.data?.products || []
      //
      //   if (products.length > 0) {
      //     // Update local database
      //     await offlineDb.products.bulkPut(
      //       products.map((p: any) => ({
      //         id: p.id,
      //         name: p.name,
      //         sku: p.sku,
      //         price: p.price,
      //         category: p.category,
      //         barcode: p.barcode,
      //         stock: p.stock || 0,
      //         outletId: p.outletId,
      //         lastSync: Date.now()
      //       }))
      //     )
      //     console.log(`✅ Pulled ${products.length} products`)
      //   }
      // }
    } catch {
      // Silently ignore - endpoint not implemented yet
      // console.error('❌ Failed to pull products:', error)
    }
  }

  /**
   * Force sync now
   */
  forceSync() {
    logger.info('Force sync triggered')
    return this.syncAll()
  }

  /**
   * Get sync status
   */
  getStatus(): SyncStatus {
    if (this.syncInProgress) return 'syncing'
    return 'idle'
  }
}

// Singleton instance
export const syncManager = new SyncManager()

// Auto-start in browser
if (typeof window !== 'undefined') {
  // Start after page load
  if (document.readyState === 'complete') {
    syncManager.start()
  } else {
    window.addEventListener('load', () => syncManager.start())
  }
}
