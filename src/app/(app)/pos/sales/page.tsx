'use client'

import { useState, useRef, useEffect } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { ModalFooter } from '@/components/ui/ModalFooter'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { Input } from '@/components/ui/Input'
import { trpc } from '@/lib/trpc/client'
import { PrintPreviewModal } from '@/components/print/PrintPreviewModal'
import { PrintReceipt, ReceiptData } from '@/components/print/PrintReceipt'
import { BarcodeScanner } from '@/components/barcode/BarcodeScanner'
import { PaymentModal } from '@/components/payment'
import type { AbandonedCheckout, LoyaltyOutcome, PaidTransaction } from '@/components/payment/PaymentModal'
import { OfflineCashPaymentModal } from '@/components/payment/OfflineCashPaymentModal'
import { printHtmlDocument } from '@/lib/print/printHtmlDocument'
import { formatCurrency, generateTransactionId } from '@/lib/utils'
import { offlineDb } from '@/lib/offline/database'
import { readPosCache, writePosCache } from '@/lib/offline/posCache'
import { useUnsentFills, useUnsentQuantities } from '@/lib/offline/unsentStock'
import { StockFillModal, type StockFillTarget } from '@/components/pos/StockFillModal'
import { canOpenRoute } from '@/lib/rbac/routes'
import { useOffline } from '@/hooks/useOffline'
import { cancelPendingCheckout } from '@/lib/offline/pendingCancels'
import {
  afterEvent,
  attemptForCheckout,
  attemptForOfflineCash,
  cartFingerprint,
  isCurrentAttempt,
  loadAttempt,
  saveAttempt,
  type AttemptEvent,
  type SaleAttempt,
} from '@/lib/pos/saleAttempt'
import {
  AlertTriangle,
  BadgePercent,
  Ban,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  IdCard,
  CloudOff,
  CreditCard,
  Eye,
  Flame,
  PauseCircle,
  LayoutGrid,
  List,
  MessageCircle,
  Minus,
  Package,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  ScanLine,
  Search,
  ShoppingCart,
  Store,
  Trash2,
  X,
} from 'lucide-react'
import { PriceOverrideModal, type PriceChange } from '@/components/discount/PriceOverrideModal'
import { ManualDiscountModal } from '@/components/discount/ManualDiscountModal'
import type { DiscountReason, ManualDiscount } from '@/domain/sales/manualDiscount'
import { ProductListSkeleton, ProductGridSkeleton } from '@/components/ui/Skeletons'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { OpenShiftModal } from '@/components/shift/OpenShiftModal'
import { useBarcodeWedge } from '@/hooks/useBarcodeWedge'
import { friendlyError } from '@/lib/errors/friendlyError'
import { SUPPORT_WHATSAPP_NUMBER } from '@/lib/contact'
import { Pager } from '@/components/ui/DataTable'
import { useOpsBadges } from '@/components/layout/useOpsBadges'
import { useToast } from '@/components/ui/Toast'
import { AssignBarcodeModal } from '@/components/products/AssignBarcodeModal'
import { matchesSearch, searchWords } from '@/lib/products/productSearch'
import { CLEAR_UNDO_MS, canUndoClear, quantityAllowed, type ClearedCart } from '@/lib/pos/cartRules'

/** Product cards drawn at once; the rest are reached by searching or scanning. */
// The product list shows a page of this many at a time; search and scan still cover the whole catalogue.
const PRODUCTS_PER_PAGE = 60

const getCategoryGradient = (category?: string | null) => {
  const gradients = [
    'from-emerald-500/20 to-teal-500/20 text-emerald-800 border-emerald-200/50',
    'from-amber-500/20 to-orange-500/20 text-amber-800 border-amber-200/50',
    'from-indigo-500/20 to-blue-500/20 text-indigo-800 border-indigo-200/50',
    'from-rose-500/20 to-pink-500/20 text-rose-800 border-rose-200/50',
    'from-purple-500/20 to-violet-500/20 text-purple-800 border-purple-200/50',
  ]
  if (!category) return gradients[0]
  let hash = 0
  for (let i = 0; i < category.length; i++) hash = category.charCodeAt(i) + ((hash << 5) - hash)
  return gradients[Math.abs(hash) % gradients.length]
}

const getInitials = (name: string) => {
  const words = name.trim().split(/\s+/)
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase()
  return name.substring(0, 2).toUpperCase()
}

interface CartItem {
  productId: string
  productName: string
  productSku: string
  quantity: number
  unitPrice: number
  total: number
  /** The catalogue price; unitPrice is lower only with a discount reason. */
  listPrice?: number
  discountReason?: DiscountReason
  discountNote?: string | null
}

/** A line sold below its catalogue price, as the server takes it. */
const priceOverrideOf = (item: CartItem) =>
  item.discountReason && item.listPrice !== undefined && item.unitPrice < item.listPrice
    ? { unitPrice: item.unitPrice, reason: item.discountReason, note: item.discountNote ?? null }
    : undefined

/**
 * A cart put aside (Square's "save sale", Shopify's "hold cart"): a customer who only buys parts steps away, the
 * cashier serves the next one and picks it up again. Kept on this device per outlet, so it works offline too; at
 * most HELD_LIMIT. A promo code is not kept (its discount is priced from the cart): it is entered again.
 */
/** A customer (member) chosen for the sale at the quick cashier. */
interface SaleMember {
  id: string
  name: string
  memberCode: string | null
  isMember: boolean
}

interface HeldCart {
  id: string
  label: string
  items: CartItem[]
  manualDiscount: ManualDiscount | null
  member?: SaleMember | null
  heldAt: string
}
const HELD_LIMIT = 10
const heldKey = (outletId: string) => `lakupos-held-carts:${outletId}`
function readHeld(outletId: string): HeldCart[] {
  try {
    return JSON.parse(localStorage.getItem(heldKey(outletId)) ?? '[]') as HeldCart[]
  } catch {
    return []
  }
}
function writeHeld(outletId: string, carts: HeldCart[]) {
  try {
    localStorage.setItem(heldKey(outletId), JSON.stringify(carts))
  } catch {
    /* storage full or blocked */
  }
}

/** A sale's time in WIB: "14:05" today, "29/11 14:05" on another day. */
function shortTime(iso: string): string {
  const fmt = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', ...o }).format(new Date(iso))
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(d)
  const time = fmt({ hour: '2-digit', minute: '2-digit' })
  return day(new Date(iso)) === day(new Date()) ? time : `${fmt({ day: '2-digit', month: '2-digit' })} ${time}`
}

type CachedInventoryItem = {
  id: string
  currentStock: number
}

export default function SalesTransactionPage() {
  const { t } = useLanguage()
  const [selectedOutletId, setSelectedOutletId] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('lakupos-outlet') || ''
    }
    return ''
  })
  const [cart, setCart] = useState<CartItem[]>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('lakupos-cart')
      if (saved) {
        try {
          return JSON.parse(saved)
        } catch {
          /* ignore */
        }
      }
    }
    return []
  })
  const [promoCode, setPromoCode] = useState('')
  const [appliedPromo, setAppliedPromo] = useState<{
    discountAmount: number
    promoName: string
    promoId: string
    promoCode: string
    /** The cart subtotal the discount was priced for: another subtotal prices it again (see the effect below). */
    pricedFor: number
  } | null>(null)

  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false)
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null)
  // The paid sale's id on the server, to send its receipt by WhatsApp from the receipt; null for a sale taken offline.
  const [receiptSaleId, setReceiptSaleId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [showSuccess, setShowSuccess] = useState(false)
  // The line a scan or click just added, highlighted in the cart so the cashier sees what went in.
  const [lastAddedId, setLastAddedId] = useState<string | null>(null)
  const cartListRef = useRef<HTMLDivElement>(null)
  const [showUpgradeModal, setShowUpgradeModal] = useState(false)
  const [isPromoExpanded, setIsPromoExpanded] = useState(false)
  const [isScannerOpen, setIsScannerOpen] = useState(false)
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false)
  const [isOfflinePayOpen, setIsOfflinePayOpen] = useState(false)
  // The number this cart is paid under, kept from the first Bayar until the sale is confirmed (see
  // src/lib/pos/saleAttempt.ts): retries, the offline fallback and the queue all use it, so the server records one
  // sale. Kept in localStorage with the cart, so a reload keeps it. The ref is read by late answers and handlers.
  const [saleAttempt, setSaleAttempt] = useState<SaleAttempt | null>(() => loadAttempt())
  const attemptRef = useRef<SaleAttempt | null>(saleAttempt)
  // The last receipt was paid offline and is still in the device's queue.
  const [receiptNotSent, setReceiptNotSent] = useState(false)
  const [notice, setNotice] = useState('')
  const [productSearch, setProductSearch] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('')
  const [productPageState, setProductPageState] = useState({ key: '', page: 1 })
  const productListRef = useRef<HTMLDivElement>(null)
  const [outletSearch, setOutletSearch] = useState('')
  const [isCartOpen, setIsCartOpen] = useState(false)
  const [isShiftModalOpen, setIsShiftModalOpen] = useState(false)
  const [manualDiscount, setManualDiscount] = useState<ManualDiscount | null>(null)
  const [heldCarts, setHeldCarts] = useState<HeldCart[]>([])
  const [member, setMember] = useState<SaleMember | null>(null)
  const [isMemberOpen, setIsMemberOpen] = useState(false)
  const [memberQuery, setMemberQuery] = useState('')
  const [isHeldOpen, setIsHeldOpen] = useState(false)
  const [isDiscountOpen, setIsDiscountOpen] = useState(false)
  const [priceEditId, setPriceEditId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'list' | 'grid'>(() => {
    if (typeof window !== 'undefined') {
      return (localStorage.getItem('lakupos-view-mode') as 'list' | 'grid') || 'list'
    }
    return 'list'
  })

  const productSelectRef = useRef<HTMLInputElement>(null)
  const receiptRef = useRef<HTMLDivElement>(null)
  const cartDebounceRef = useRef<NodeJS.Timeout | null>(null)

  // Persist cart to localStorage (debounced 500ms)
  useEffect(() => {
    if (cartDebounceRef.current) clearTimeout(cartDebounceRef.current)
    cartDebounceRef.current = setTimeout(() => {
      if (cart.length > 0) {
        localStorage.setItem('lakupos-cart', JSON.stringify(cart))
      } else {
        localStorage.removeItem('lakupos-cart')
      }
    }, 500)
    return () => {
      if (cartDebounceRef.current) clearTimeout(cartDebounceRef.current)
    }
  }, [cart])

  // Persist outlet selection to localStorage
  useEffect(() => {
    if (selectedOutletId) {
      localStorage.setItem('lakupos-outlet', selectedOutletId)
    } else {
      localStorage.removeItem('lakupos-outlet')
    }
  }, [selectedOutletId])

  // An offline receipt says "not sent yet" until its sale reaches the server.
  const notSentNumber = receiptNotSent ? receiptData?.transactionId : undefined
  useEffect(() => {
    if (!notSentNumber) return
    const check = async () => {
      // A row sent again under a new number (see SyncManager) keeps the receipt's number in receiptNumber.
      const row =
        (await offlineDb.transactions.where('transactionId').equals(notSentNumber).first()) ??
        (await offlineDb.transactions.filter((tx) => tx.receiptNumber === notSentNumber).first())
      // Gone (cleaned up) or sent: no longer waiting.
      if (!row || row.synced === 1) setReceiptNotSent(false)
    }
    void check()
    window.addEventListener('sync-completed', check)
    window.addEventListener('offline-queue-updated', check)
    return () => {
      window.removeEventListener('sync-completed', check)
      window.removeEventListener('offline-queue-updated', check)
    }
  }, [notSentNumber])

  // A QRIS/transfer cancelled while offline turned out to be paid: the cashier must know (it stays a paid sale).
  useEffect(() => {
    const onPaid = (event: Event) => {
      const number = (event as CustomEvent<{ number?: string }>).detail?.number ?? ''
      setError(t('pos.offline.paidAfterCancel').replace('{number}', number))
    }
    window.addEventListener('checkout-paid-after-cancel', onPaid)
    return () => window.removeEventListener('checkout-paid-after-cancel', onPaid)
  }, [t])

  const handleDirectPrint = async () => {
    if (!receiptData) return
    const receiptHTML = receiptRef.current?.outerHTML ?? ''

    const didPrint = await printHtmlDocument({
      title: 'Struk',
      bodyHtml: receiptHTML,
    })

    if (!didPrint) {
      alert('Gagal menyiapkan print. Coba ulangi beberapa saat lagi.')
    }
  }

  const { data: productsResponse, isLoading: productsLoading } = trpc.products.getAll.useQuery({ all: true })
  const { data: outletsResponse, isLoading: outletsLoading } = trpc.outlets.getAll.useQuery()

  type Products = NonNullable<typeof productsResponse>['products']
  type Outlets = NonNullable<typeof outletsResponse>['outlets']
  // Offline copy in IndexedDB: shown until the server answers, and while offline.
  const [cachedProducts, setCachedProducts] = useState<Products>([])
  const [cachedOutlets, setCachedOutlets] = useState<Outlets>([])
  useEffect(() => {
    readPosCache<Products>('products').then((value) => {
      if (value) setCachedProducts(value)
    })
    readPosCache<Outlets>('outlets').then((value) => {
      if (value) setCachedOutlets(value)
    })
  }, [])
  useEffect(() => {
    if (productsResponse?.products) void writePosCache('products', productsResponse.products)
  }, [productsResponse])
  useEffect(() => {
    if (outletsResponse?.outlets) void writePosCache('outlets', outletsResponse.outlets)
  }, [outletsResponse])
  const { data: userProfile } = trpc.auth.getProfile.useQuery()
  // The store's name and logo for the receipt header (migration 071), never the cashier's own details.
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const utils = trpc.useUtils()
  const { showToast } = useToast()

  const { isOnline, syncStatus, pendingTransactions } = useOffline()
  const isOffline = !isOnline

  const products: Products = productsResponse?.products ?? cachedProducts
  const outlets: Outlets = outletsResponse?.outlets ?? cachedOutlets
  const showProductsLoading = productsLoading && products.length === 0 && !isOffline
  const showOutletsLoading = outletsLoading && outlets.length === 0 && !isOffline

  // RBAC: Lock kasir/cashier to their assigned outlet
  const isKasirLocked = userProfile?.role === 'user' || userProfile?.role === 'cashier'

  // Auto-select outlet: kasir locked to assigned outlet, admin picks if only 1
  useEffect(() => {
    if (isKasirLocked && userProfile?.outletId && !selectedOutletId) {
      setSelectedOutletId(userProfile.outletId)
    } else if (outlets.length === 1 && !selectedOutletId) {
      setSelectedOutletId(outlets[0].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outlets, userProfile])

  // The outlet (and cart) kept in this browser may be another account's: someone else logged in here before.
  // The server refuses that outlet's stock, which made every product read "Habis". Once this account's
  // outlets are known from the server, forget an outlet that is not one of them and the cart that came with it.
  useEffect(() => {
    const own = outletsResponse?.outlets
    if (!own || !selectedOutletId || own.some((o) => o.id === selectedOutletId)) return
    setSelectedOutletId(own.length === 1 ? own[0].id : '')
    setCart([])
  }, [outletsResponse, selectedOutletId])

  const { data: inventoryList } = trpc.stock.getInventoryList.useQuery(
    { outletId: selectedOutletId || undefined },
    { enabled: !!selectedOutletId },
  )
  const [cachedInventoryList, setCachedInventoryList] = useState<CachedInventoryItem[]>([])

  useEffect(() => {
    setCachedInventoryList([])
    if (!selectedOutletId) return
    let current = true
    readPosCache<CachedInventoryItem[]>(`inventory:${selectedOutletId}`).then((value) => {
      if (current && value) setCachedInventoryList(value)
    })
    return () => {
      current = false
    }
  }, [selectedOutletId])

  useEffect(() => {
    if (!selectedOutletId || !inventoryList) return
    void writePosCache(`inventory:${selectedOutletId}`, inventoryList)
    setCachedInventoryList(inventoryList as CachedInventoryItem[])
  }, [inventoryList, selectedOutletId])

  const { data: recentTransactions, refetch: refetchTransactions } = trpc.dashboard.getRecentTransactions.useQuery({
    limit: 5,
    statuses: ['completed'],
  })

  const validatePromoMutation = trpc.promotions.validate.useMutation()

  const { data: planUsage, refetch: refetchPlanUsage } = trpc.transactions.getPlanUsage.useQuery(
    { outletId: selectedOutletId },
    { enabled: !!selectedOutletId },
  )
  const { data: activeShift, isFetched: shiftChecked } = trpc.shifts.getActive.useQuery(
    { outletId: selectedOutletId },
    { enabled: !!selectedOutletId && !isOffline },
  )
  // The open shift as last seen online: a sale made offline after the page was reloaded offline still belongs to it.
  const [cachedShiftId, setCachedShiftId] = useState<string | null>(null)
  useEffect(() => {
    setCachedShiftId(null)
    if (!selectedOutletId) return
    let current = true
    readPosCache<{ id: string } | null>(`shift:${selectedOutletId}`).then((value) => {
      if (current) setCachedShiftId(value?.id ?? null)
    })
    return () => {
      current = false
    }
  }, [selectedOutletId])
  useEffect(() => {
    if (!selectedOutletId || !shiftChecked || isOffline) return
    void writePosCache(`shift:${selectedOutletId}`, activeShift ? { id: activeShift.id } : null)
    setCachedShiftId(activeShift?.id ?? null)
  }, [activeShift, shiftChecked, isOffline, selectedOutletId])

  const selectedOutlet = outlets?.find((o) => o.id === selectedOutletId)
  const effectiveInventoryList = inventoryList ?? cachedInventoryList
  // Sales made offline and not yet sent are not in that stock: taken off, so several offline sales cannot sell the
  // same goods twice. When some are sent, the server's figure is read again.
  const unsentQuantities = useUnsentQuantities(selectedOutletId || undefined)
  // Stock filled in here while offline and not sent yet: already on the shelf, so it counts at once.
  const unsentFills = useUnsentFills(selectedOutletId || undefined)
  const unsentTotal = [...unsentQuantities.values()].reduce((sum, q) => sum + q, 0)
  const [lastUnsentTotal, setLastUnsentTotal] = useState(unsentTotal)
  useEffect(() => {
    if (unsentTotal === lastUnsentTotal) return
    setLastUnsentTotal(unsentTotal)
    if (unsentTotal < lastUnsentTotal && !isOffline) void utils.stock.getInventoryList.invalidate()
  }, [unsentTotal, lastUnsentTotal, isOffline, utils])

  const filteredOutlets =
    outlets?.filter((o) => {
      const q = outletSearch.toLowerCase()
      return o.name.toLowerCase().includes(q) || (o.address || '').toLowerCase().includes(q)
    }) || []

  const productSearchWords = searchWords(productSearch)
  const filteredProducts =
    products?.filter(
      (p) => matchesSearch(p, productSearchWords) && (!selectedCategory || p.category === selectedCategory),
    ) || []

  // Get unique categories from products
  const categories = [...new Set(products?.map((p) => p.category).filter((c): c is string => !!c))].sort()

  const findByCode = (code: string) => {
    const trimmed = code.trim()
    return (
      products?.find((p) => p.barcode && p.barcode === trimmed) ??
      products?.find((p) => p.sku === trimmed.toUpperCase())
    )
  }

  type Product = NonNullable<typeof products>[number]
  /** Stock as the screen counts it: the server's (or cached) figure, plus unsent fills, minus unsent sales. */
  const rawStockOf = (productId: string) => {
    const known = effectiveInventoryList?.find((p) => p.id === productId)?.currentStock
    return known === undefined
      ? undefined
      : known + (unsentFills.get(productId) ?? 0) - (unsentQuantities.get(productId) ?? 0)
  }
  const stockOf = (productId: string) => {
    const raw = rawStockOf(productId)
    return raw === undefined ? undefined : Math.max(0, raw)
  }
  const isUntracked = (product: Product) =>
    product.stock_behavior === 'UNTRACKED' || product.stock_behavior === 'CONSUMED'
  const soldOut = (product: Product) => !isUntracked(product) && stockOf(product.id) === 0

  // What can be sold first; out-of-stock items last, still listed so the cashier can tell the customer.
  const orderedProducts = [...filteredProducts.filter((p) => !soldOut(p)), ...filteredProducts.filter(soldOut)]
  // A page at a time, back to the first page whenever the search, category or outlet changes.
  const productListKey = `${productSearch}|${selectedCategory}|${selectedOutletId}`
  const productPageCount = Math.max(1, Math.ceil(orderedProducts.length / PRODUCTS_PER_PAGE))
  const productPage = productPageState.key === productListKey ? Math.min(productPageState.page, productPageCount) : 1
  const visibleProducts = orderedProducts.slice((productPage - 1) * PRODUCTS_PER_PAGE, productPage * PRODUCTS_PER_PAGE)
  // The line just added is scrolled into view inside the cart list only (scrollIntoView would also move the panels
  // around it).
  useEffect(() => {
    const list = cartListRef.current
    const row = lastAddedId ? list?.querySelector<HTMLElement>(`[data-product-id="${lastAddedId}"]`) : null
    if (!list || !row) return
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
  }, [lastAddedId, cart])

  // A new search or category starts the list from the top, not where the last one was scrolled to.
  useEffect(() => {
    productListRef.current?.scrollTo({ top: 0 })
  }, [productSearch, selectedCategory])
  const goToProductPage = (page: number) => {
    setProductPageState({ key: productListKey, page })
    productListRef.current?.scrollTo({ top: 0 })
  }

  const memberRow = (dark: boolean) =>
    canUseWorkshop && (
      <div
        className={`flex items-center justify-between gap-2 text-xs ${dark ? 'text-white/85' : 'text-muted'}`}
        data-testid="sale-member"
      >
        <span className="shrink-0">{t('pos.member.customer')}</span>
        {member ? (
          <span
            className={`inline-flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold ${dark ? 'bg-white/15 text-white' : 'bg-primary-soft text-primary-hover'}`}
          >
            <IdCard className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {member.name}
              {member.memberCode ? ` · ${member.memberCode}` : ''}
            </span>
            <button
              onClick={() => setMember(null)}
              aria-label={t('pos.member.clear')}
              className="shrink-0 opacity-80 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ) : (
          <button
            onClick={() => {
              setMemberQuery('')
              setIsMemberOpen(true)
            }}
            disabled={isOffline}
            title={isOffline ? t('pos.member.needsOnline') : undefined}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-semibold transition-colors disabled:opacity-50 ${dark ? 'border-white/20 text-white hover:bg-white/10' : 'border-primary/30 text-primary-hover hover:bg-primary-soft'}`}
          >
            <IdCard className="h-3.5 w-3.5" /> {t('pos.member.pick')}
          </button>
        )}
      </div>
    )

  // Held carts of this outlet, read when the outlet is chosen.
  useEffect(() => {
    setHeldCarts(selectedOutletId ? readHeld(selectedOutletId) : [])
  }, [selectedOutletId])
  const saveHeld = (carts: HeldCart[]) => {
    setHeldCarts(carts)
    if (selectedOutletId) writeHeld(selectedOutletId, carts)
  }
  /** Puts the current cart aside; false when nothing was held (empty cart, or the list is full). */
  const holdCart = (list: HeldCart[] = heldCarts): HeldCart[] | null => {
    if (cart.length === 0 || !selectedOutletId) return null
    if (list.length >= HELD_LIMIT) {
      setError(t('pos.hold.full').replace('{n}', String(HELD_LIMIT)))
      return null
    }
    const held: HeldCart = {
      id: crypto.randomUUID(),
      label: member ? member.name : `${t('pos.hold.label')} ${list.length + 1}`,
      items: cart,
      manualDiscount,
      member,
      heldAt: new Date().toISOString(),
    }
    const next = [...list, held]
    saveHeld(next)
    setCart([])
    setAppliedPromo(null)
    setPromoCode('')
    setManualDiscount(null)
    setMember(null)
    return next
  }
  const resumeHeld = (held: HeldCart) => {
    let list = heldCarts.filter((h) => h.id !== held.id)
    // The cart on the counter is put aside first, never lost.
    if (cart.length > 0) {
      const next = holdCart(list)
      if (!next) return
      list = next
    }
    saveHeld(list)
    setCart(held.items)
    setManualDiscount(held.manualDiscount)
    setMember(held.member ?? null)
    setAppliedPromo(null)
    setPromoCode('')
    setIsHeldOpen(false)
  }
  // "Kosongkan" empties the cart for the next customer (promo, discount by hand and member go too, so none of them
  // carries over) and offers to put it all back for a few seconds.
  const [clearedCart, setClearedCart] = useState<ClearedCart<CartItem, ManualDiscount, SaleMember> | null>(null)
  const clearCart = () => {
    if (cart.length === 0) return
    setClearedCart({ items: cart, manualDiscount, member, clearedAt: Date.now() })
    setCart([])
    setAppliedPromo(null)
    setPromoCode('')
    setManualDiscount(null)
    setMember(null)
  }
  const undoClear = () => {
    if (!clearedCart || !canUndoClear(clearedCart, cart.length, Date.now())) return
    setCart(clearedCart.items)
    setManualDiscount(clearedCart.manualDiscount)
    setMember(clearedCart.member)
    setClearedCart(null)
  }
  useEffect(() => {
    if (!clearedCart) return
    const timer = setTimeout(() => setClearedCart(null), CLEAR_UNDO_MS)
    return () => clearTimeout(timer)
  }, [clearedCart])
  // The next cart has started: putting the old one back would overwrite it.
  useEffect(() => {
    if (cart.length > 0) setClearedCart(null)
  }, [cart.length])
  // Another outlet has another stock and another cart.
  useEffect(() => {
    setClearedCart(null)
  }, [selectedOutletId])

  const [dropping, setDropping] = useState<HeldCart | null>(null)
  const dropHeld = (held: HeldCart) => setDropping(held)
  const confirmDrop = () => {
    if (dropping) saveHeld(heldCarts.filter((h) => h.id !== dropping.id))
    setDropping(null)
  }

  // Members live in the workshop module (customers, stamp cards); the picker shows where it is on.
  const { canUseWorkshop } = useOpsBadges()
  const memberTerm = memberQuery.trim()
  const { data: memberResults, isFetching: memberSearching } = trpc.workshop.customers.search.useQuery(
    { query: memberTerm },
    { enabled: isMemberOpen && memberTerm.length >= 2 && !isOffline, staleTime: 30 * 1000, retry: false },
  )

  // Best sellers of the last 30 days at this outlet, one tap to the cart.
  const { data: topSellers } = trpc.dashboard.getTopProducts.useQuery(
    { outletId: selectedOutletId || undefined, days: 30, limit: 8 },
    { enabled: !!selectedOutletId && !isOffline, staleTime: 10 * 60 * 1000, retry: false },
  )
  const quickPicks = (topSellers ?? [])
    .map((row) => products.find((p) => p.id === row.productId))
    .filter((p): p is Product => !!p)
  const inCartQty = new Map(cart.map((item) => [item.productId, item.quantity]))

  /**
   * Whether a line may go from `current` to `next` units at this outlet; says so when it may not. Every way the cart
   * grows (a tap, a scan, the + of a cart line) asks here, so the stock limit is the same everywhere.
   */
  const withinStock = (product: Product, current: number, next: number) => {
    const stock = selectedOutletId ? stockOf(product.id) : undefined
    if (quantityAllowed(current, next, stock, !isUntracked(product))) return true
    // Nothing in stock (or never counted): offer to fill it in rather than only saying no.
    if (stock === 0 && current === 0) {
      setFillError(null)
      setFillTarget({ id: product.id, name: product.name, stock: rawStockOf(product.id) ?? 0 })
      return false
    }
    setError(t('pos.cart.stockLimit').replace('{name}', product.name).replace('{n}', String(stock)))
    setTimeout(() => setError(''), 3000)
    return false
  }

  /** One more of a product in the cart: a tap on the product, a scan, or Enter in the search all land here. */
  const addProduct = (product: Product) => {
    // No price yet (a service waiting for the owner's price): never sold for nothing by accident.
    if (!(Number(product.price) > 0)) {
      setError(t('pos.cart.noPrice').replace('{name}', product.name))
      setTimeout(() => setError(''), 4000)
      return
    }
    const inCart = inCartQty.get(product.id) ?? 0
    if (!withinStock(product, inCart, inCart + 1)) return
    pushToCart(product)
  }

  /** Stock filled in from the "fill in stock first" dialog, then the product goes into the cart. */
  const [fillTarget, setFillTarget] = useState<StockFillTarget | null>(null)
  const [fillBusy, setFillBusy] = useState(false)
  const [fillError, setFillError] = useState<string | null>(null)
  const fillAtCounter = trpc.stock.fillAtCounter.useMutation()
  const fillStock = async (quantity: number, note: string) => {
    const product = fillTarget ? products?.find((p) => p.id === fillTarget.id) : undefined
    if (!product || !selectedOutletId) return
    setFillBusy(true)
    setFillError(null)
    // Offline (or the request never got an answer): kept on this device and sent before the sales that need it.
    const keepOnDevice = () =>
      offlineDb.stockFills.add({
        fillId: crypto.randomUUID(),
        outletId: selectedOutletId,
        productId: product.id,
        productName: product.name,
        quantity,
        note: note || null,
        at: Date.now(),
        userId: userProfile?.id ?? null,
        synced: 0,
      })
    try {
      if (isOffline) {
        await keepOnDevice()
      } else {
        try {
          await fillAtCounter.mutateAsync({ productId: product.id, outletId: selectedOutletId, quantity, note })
          await utils.stock.getInventoryList.invalidate()
        } catch (err) {
          if ((err as { data?: { httpStatus?: number } })?.data?.httpStatus) throw err
          await keepOnDevice()
        }
      }
      setFillTarget(null)
      showToast(t('pos.stockFill.done').replace('{name}', product.name).replace('{n}', String(quantity)), 'success')
      pushToCart(product)
    } catch (err) {
      const conflict = (err as { data?: { code?: string } })?.data?.code === 'CONFLICT'
      setFillError(
        conflict
          ? t('pos.stockFill.notEmpty')
          : t('pos.stockFill.failed').replace('{reason}', friendlyError(err, t('common.error'))),
      )
      if (conflict) void utils.stock.getInventoryList.invalidate()
    } finally {
      setFillBusy(false)
    }
  }

  /** Puts one more in the cart; the checks are the caller's. */
  const pushToCart = (product: Product) => {
    const unitPrice = product.price || 0
    setCart((current) =>
      current.some((item) => item.productId === product.id)
        ? current.map((item) =>
            item.productId === product.id
              ? { ...item, quantity: item.quantity + 1, total: (item.quantity + 1) * item.unitPrice }
              : item,
          )
        : [
            ...current,
            {
              productId: product.id,
              productName: product.name,
              productSku: product.sku,
              quantity: 1,
              unitPrice,
              total: unitPrice,
              listPrice: unitPrice,
            },
          ],
    )
    setLastAddedId(product.id)
    setError('')
  }

  /** One less; the last one takes the line out of the cart. */
  const removeOne = (productId: string) => {
    setCart((current) =>
      current.flatMap((item) =>
        item.productId !== productId
          ? [item]
          : item.quantity > 1
            ? [{ ...item, quantity: item.quantity - 1, total: (item.quantity - 1) * item.unitPrice }]
            : [],
      ),
    )
  }

  // A scanned code no product carries yet, waiting for the cashier to say which item it is.
  const [unknownCode, setUnknownCode] = useState<string | null>(null)
  const onBarcodeAssigned = (picked: { id: string; name: string; barcode?: string | null }) => {
    setUnknownCode(null)
    const product = products.find((p) => p.id === picked.id)
    if (product) addProduct({ ...product, barcode: picked.barcode ?? product.barcode })
    showToast(t('products.barcodes.assign.toCart').replace('{name}', picked.name), 'success')
    void utils.products.getAll.invalidate()
  }

  const handleBarcodeScan = (barcode: string) => {
    setIsScannerOpen(false)
    const product = findByCode(barcode)
    if (!product) {
      // Online, an unknown code can be put on its item here and now (AssignBarcodeModal); offline only the message.
      if (typeof navigator === 'undefined' || navigator.onLine) {
        setUnknownCode(barcode.trim())
        return
      }
      setError(t('pos.scan.notFound').replace('{code}', barcode.trim()))
      setTimeout(() => setError(''), 3000)
      return
    }
    addProduct(product)
  }

  // A scan with no text field focused (the USB scanner types like a keyboard).
  useBarcodeWedge(
    handleBarcodeScan,
    !!selectedOutletId && !isPaymentModalOpen && !isOfflinePayOpen && !isShiftModalOpen && !unknownCode,
  )

  /**
   * Enter in the product search: a scanned or typed barcode/SKU goes straight into the cart, and so does the only
   * product left by a search.
   */
  const handleSearchEnter = () => {
    const code = productSearch.trim()
    if (!code) return
    if (findByCode(code) || /^\d{8,}$/.test(code)) {
      handleBarcodeScan(code)
      setProductSearch('')
    } else if (filteredProducts.length === 1) {
      addProduct(filteredProducts[0])
      setProductSearch('')
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const scanParam = params.get('scan')
    if (scanParam && products && products.length > 0) {
      handleBarcodeScan(scanParam)
      window.history.replaceState({}, '', '/pos/sales')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products])

  const handleRemoveFromCart = (productId: string) => setCart(cart.filter((item) => item.productId !== productId))

  const handleUpdateQuantity = (productId: string, newQuantity: number) => {
    if (newQuantity <= 0) return
    const line = cart.find((item) => item.productId === productId)
    const product = products?.find((p) => p.id === productId)
    if (line && product && !withinStock(product, line.quantity, newQuantity)) return
    setCart(
      cart.map((item) =>
        item.productId === productId ? { ...item, quantity: newQuantity, total: newQuantity * item.unitPrice } : item,
      ),
    )
  }

  const handleChangePrice = (productId: string, change: PriceChange) => {
    setCart(
      cart.map((item) =>
        item.productId === productId
          ? {
              ...item,
              unitPrice: change.unitPrice,
              total: item.quantity * change.unitPrice,
              discountReason: change.justification?.reason,
              discountNote: change.justification?.note ?? null,
            }
          : item,
      ),
    )
    setPriceEditId(null)
  }

  const cartSubtotal = cart.reduce((sum, item) => sum + item.total, 0)
  // Promo discount; the cashier's manual discount comes on top of it.
  const discountAmount = appliedPromo?.discountAmount || 0
  const manualCut = manualDiscount?.amount ?? 0
  const totalDiscount = discountAmount + manualCut
  const cartTotal = cartSubtotal - totalDiscount
  const discountProblem = manualCut > 0 && manualCut > cartSubtotal - discountAmount
  // The cart changed since the promo was priced: checkout waits for it to be priced again.
  const promoStale = !!appliedPromo && appliedPromo.pricedFor !== cartSubtotal
  const cartItemCount = cart.reduce((sum, item) => sum + item.quantity, 0)
  const currentFingerprint = cartFingerprint({
    outletId: selectedOutletId,
    items: cart.map((item) => ({ productId: item.productId, quantity: item.quantity, unitPrice: item.unitPrice })),
    discount: totalDiscount,
    promoCode: appliedPromo?.promoCode,
    customerId: member?.id,
    total: cartTotal,
  })
  // The number was kept from a changed cart whose checkout got no answer (see PaymentModal's carriedOver).
  const attemptCarriedOver =
    !!saleAttempt && saleAttempt.status !== 'fresh' && saleAttempt.fingerprint !== currentFingerprint
  // No open shift: the checkout buttons open the shift form instead of staying disabled.
  const needsShift = !!selectedOutletId && !isOffline && shiftChecked && !activeShift
  const checkoutDisabled =
    !needsShift &&
    (isPaymentModalOpen ||
      isOfflinePayOpen ||
      cart.length === 0 ||
      !selectedOutletId ||
      (!isOffline && !activeShift) ||
      discountProblem ||
      promoStale)
  const checkoutLabel = !selectedOutletId
    ? t('pos.checkout.pickOutlet')
    : !isOffline && !activeShift
      ? t('shift.open.button')
      : isPaymentModalOpen
        ? t('pos.checkout.processing')
        : t('pos.checkout.pay').replace('{amount}', formatCurrency(cart.length > 0 ? cartTotal : 0))
  const surfaceClass =
    'glass-surface rounded-xl border border-neutral-200 bg-white shadow-[0_1px_0_rgba(28,25,23,0.04)]'

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault()
        productSelectRef.current?.focus()
      }
      if (e.key === 'F8') {
        e.preventDefault()
        if (!checkoutDisabled) handleCompleteSale()
      }
      if (e.key === 'Escape') setError('')
    }
    window.addEventListener('keydown', handleKeyPress)
    return () => window.removeEventListener('keydown', handleKeyPress)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkoutDisabled])

  const handleApplyPromo = async () => {
    if (!promoCode) {
      setError('Masukkan kode promo')
      return
    }
    try {
      const result = await validatePromoMutation.mutateAsync({
        code: promoCode,
        cartTotal: cartSubtotal,
        items: cart.map((item) => ({ productId: item.productId, quantity: item.quantity, unitPrice: item.unitPrice })),
      })
      setAppliedPromo({ ...result, pricedFor: cartSubtotal })
      setError('')
    } catch (err: unknown) {
      setError(friendlyError(err, 'Kode promo tidak valid'))
      setAppliedPromo(null)
    }
  }

  // The promo's discount depends on the cart (minimum spend, percentage, cap): whenever the subtotal changes it is
  // priced again, and dropped with a notice once the cart no longer qualifies, instead of the server refusing it at
  // Konfirmasi. Offline it cannot be checked, so it is dropped too.
  useEffect(() => {
    if (!appliedPromo || appliedPromo.pricedFor === cartSubtotal) return
    const promo = appliedPromo
    const drop = (reason: string) => {
      setAppliedPromo(null)
      setPromoCode('')
      setNotice(t('pos.promo.dropped').replace('{name}', promo.promoName).replace('{reason}', reason))
      setTimeout(() => setNotice(''), 8000)
    }
    if (cart.length === 0) {
      setAppliedPromo(null)
      setPromoCode('')
      return
    }
    if (isOffline) {
      drop(t('pos.promo.needsOnline'))
      return
    }
    let current = true
    const subtotal = cartSubtotal
    const timer = setTimeout(() => {
      validatePromoMutation
        .mutateAsync({
          code: promo.promoCode,
          cartTotal: subtotal,
          items: cart.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
          })),
        })
        .then((result) => {
          if (current) setAppliedPromo({ ...result, pricedFor: subtotal })
        })
        .catch((err: unknown) => {
          if (current) drop(friendlyError(err, t('pos.promo.noLongerValid')))
        })
    }, 300)
    return () => {
      current = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- priced again when the subtotal changes, not per render
  }, [cartSubtotal, appliedPromo, isOffline])

  const handleRemovePromo = () => {
    setAppliedPromo(null)
    setPromoCode('')
  }

  const handleCompleteSale = async () => {
    setError('')
    setShowSuccess(false)
    if (needsShift) {
      setIsShiftModalOpen(true)
      return
    }
    if (cart.length === 0) {
      setError(t('pos.checkout.emptyCart'))
      return
    }
    if (!selectedOutletId) {
      setError('Silakan pilih outlet')
      return
    }
    if (!isOffline && !activeShift) {
      setError(t('pos.checkout.noShift'))
      return
    }
    if (isOffline) {
      // Offline: cash only, with the amount received and the change, queued under this cart's number.
      setIsOfflinePayOpen(true)
      return
    }
    updateAttempt(attemptForCheckout(attemptRef.current, currentFingerprint, generateTransactionId))
    setIsPaymentModalOpen(true)
  }

  const updateAttempt = (next: SaleAttempt | null) => {
    attemptRef.current = next
    saveAttempt(next)
    setSaleAttempt(next)
  }

  const handleAttemptChange = (event: AttemptEvent) => {
    updateAttempt(afterEvent(attemptRef.current, event, generateTransactionId))
  }

  const mapToBackendPaymentMethod = (method: string): 'cash' | 'card' | 'transfer' | 'ewallet' => {
    const mapping: Record<string, 'cash' | 'card' | 'transfer' | 'ewallet'> = {
      cash: 'cash',
      qris: 'transfer',
      bank_transfer: 'transfer',
      debit: 'card',
      credit: 'card',
      ewallet: 'ewallet',
    }
    return mapping[method] || 'cash'
  }

  const makeReceipt = (
    number: string,
    paymentMethod: string,
    amountPaid: number,
    change: number,
    offline = false,
    loyalty?: LoyaltyOutcome | null,
    recordedAt?: string | Date,
  ) => {
    // The server's time when the sale was recorded, so a reprint shows the same time; the device's clock offline.
    const now = recordedAt ? new Date(recordedAt) : new Date()
    const storeName = branding?.storeName || selectedOutlet?.name || ''
    const thanks = storeName ? t('pos.receipt.thanksAt').replace('{store}', storeName) : t('pos.receipt.thanks')
    const receipt: ReceiptData = {
      transactionId: number,
      date: now.toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }),
      time: now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      cashier: getUserName(),
      store: storeName ? { name: storeName, logoUrl: branding?.logoUrl ?? null } : undefined,
      // The outlet's own details only: outlets keep no phone or email, so none is printed (never the cashier's).
      outlet: {
        name: selectedOutlet?.name || '',
        address: selectedOutlet?.address || '',
      },
      member:
        member && (member.isMember || loyalty?.required)
          ? {
              name: member.name,
              code: member.memberCode,
              stamps: loyalty?.required ? { balance: loyalty.balance ?? 0, required: loyalty.required } : undefined,
              newVouchers: loyalty?.vouchers?.length ? loyalty.vouchers : undefined,
            }
          : undefined,
      items: cart.map((item) => ({
        name: item.productName,
        sku: item.productSku,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        total: item.total,
        listPrice: item.listPrice,
      })),
      subtotal: cartSubtotal,
      tax: 0,
      discount: totalDiscount,
      total: cartTotal,
      payment: { method: paymentMethod, amount: amountPaid, change },
      notes: [appliedPromo ? `Promo: ${appliedPromo.promoName} • ${thanks}!` : thanks]
        .concat(offline ? [t('workshop.offline.receiptNote')] : [])
        .join(' • '),
    }
    return receipt
  }

  /** The sale is done (online or queued): show its receipt and start an empty cart. */
  const finishSale = (receipt: ReceiptData, saleId: string | null, notSent: boolean) => {
    // The paid cart leaves storage now, not after the 500 ms debounce: a reload right after paying must not bring
    // it back to be paid again under a new number.
    if (cartDebounceRef.current) clearTimeout(cartDebounceRef.current)
    localStorage.removeItem('lakupos-cart')
    updateAttempt(null)
    setReceiptData(receipt)
    setReceiptSaleId(saleId)
    setReceiptNotSent(notSent)
    setIsPrintModalOpen(true)
    setShowSuccess(true)
    refetchTransactions()
    setCart([])
    setPromoCode('')
    setAppliedPromo(null)
    setManualDiscount(null)
    setMember(null)
    refetchPlanUsage()
    // The top bar's shift button and modal count this sale (they read the same shift queries).
    void utils.shifts.getActive.invalidate()
    void utils.shifts.myOpen.invalidate()
    setTimeout(() => setShowSuccess(false), 3000)
  }

  const handlePaymentSuccess = async (
    paymentId: string,
    paymentMethod: string,
    transaction?: PaidTransaction,
    loyalty?: LoyaltyOutcome | null,
  ) => {
    // A late answer for a number this cart no longer pays under (already queued offline, or finished): the server
    // holds one sale for it, nothing more to show.
    if (transaction?.number && !isCurrentAttempt(attemptRef.current, transaction.number)) return
    try {
      setIsPaymentModalOpen(false)
      const number = transaction?.number || attemptRef.current?.number || generateTransactionId()
      // The checkout already recorded the promotion with the sale.
      const receipt = makeReceipt(
        number,
        paymentMethod,
        transaction?.amountPaid ?? cartTotal,
        transaction?.change ?? 0,
        false,
        loyalty,
        transaction?.createdAt,
      )
      finishSale(receipt, transaction?.id && transaction.id !== number ? transaction.id : null, false)
      // A full stamp card issued a voucher: said out loud, the cashier tells the customer (it is on the receipt too).
      if (loyalty?.vouchers?.length)
        showToast(t('workshop.note.voucherEarned').replace('{code}', loyalty.vouchers.join(', ')), 'success')
    } catch (err: unknown) {
      const message = friendlyError(err, 'Gagal mencatat penjualan')
      if (message.includes('PLAN_LIMIT_REACHED')) setShowUpgradeModal(true)
      else setError(message)
    }
  }

  /** Cash taken while offline: queued on the device under this cart's number and sent when the connection is back. */
  const handleOfflineCash = async (cashGiven: number) => {
    try {
      const previous = attemptRef.current
      const { attempt, cancelPaymentId } = attemptForOfflineCash(previous, currentFingerprint, generateTransactionId)
      if (cancelPaymentId) {
        // The customer pays cash instead of the QRIS/transfer started online: that checkout is cancelled once online.
        void cancelPendingCheckout({ paymentId: cancelPaymentId, number: previous?.number }).catch(() => undefined)
      }
      updateAttempt(attempt)
      const number = attempt.number
      const change = Math.max(0, cashGiven - cartTotal)
      const notes = appliedPromo ? `Promo applied: ${appliedPromo.promoName} | Offline cash` : 'Offline cash'
      // One row per number: paying the same cart again never queues a second sale.
      const queued = await offlineDb.transactions.where('transactionId').equals(number).first()
      if (!queued) {
        await offlineDb.transactions.add({
          transactionId: number,
          outletId: selectedOutletId,
          userId: getUserId(),
          shiftId: activeShift?.id ?? cachedShiftId ?? undefined,
          items: cart.map((item) => ({
            productId: item.productId,
            productName: item.productName,
            productSku: item.productSku,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            total: item.total,
            ...(priceOverrideOf(item)
              ? {
                  listPrice: item.listPrice,
                  discountReason: item.discountReason,
                  discountNote: item.discountNote ?? null,
                }
              : {}),
          })),
          subtotal: cartSubtotal,
          discount: totalDiscount,
          manualDiscount,
          customerId: member?.id ?? null,
          total: cartTotal,
          paymentMethod: mapToBackendPaymentMethod('cash'),
          amountPaid: cashGiven,
          change,
          notes,
          promotionId: appliedPromo?.promoId,
          promotionName: appliedPromo?.promoName,
          timestamp: Date.now(),
          synced: 0,
          syncAttempts: 0,
        })
        window.dispatchEvent(new CustomEvent('offline-queue-updated'))
      }
      setIsOfflinePayOpen(false)
      finishSale(makeReceipt(number, 'cash', cashGiven, change, true), null, true)
    } catch (err: unknown) {
      setError(friendlyError(err, 'Gagal mencatat penjualan'))
    }
  }

  /**
   * The cashier left a QRIS/transfer/e-wallet checkout unpaid: it is cancelled so its reserved stock comes back
   * (kept and sent later when offline). If the customer had paid meanwhile, the sale is shown as paid instead.
   */
  const handleAbandonPending = async (paymentId: string, checkout: AbandonedCheckout) => {
    const number = checkout.transactionNumber
    const outcome = await cancelPendingCheckout({ paymentId, number, reason: 'Ditutup kasir sebelum dibayar' })
    if (outcome?.alreadyPaid) {
      if (checkout.otherSale) {
        setError(t('pos.offline.paidAfterCancel').replace('{number}', number))
        return
      }
      await handlePaymentSuccess(paymentId, checkout.method, {
        id: outcome.transactionId,
        number,
        amountPaid: checkout.amount,
        change: 0,
      })
      return
    }
    setNotice(outcome ? t('pos.offline.cancelled') : t('pos.offline.cancelKept'))
    setTimeout(() => setNotice(''), 5000)
    // The number now belongs to a cancelled checkout: this cart gets a new one.
    if (number) handleAttemptChange({ type: 'retired', number })
  }

  return (
    <div className="flex flex-col rounded-xl border border-white/70 bg-white/25 shadow-[0_20px_45px_-35px_rgba(28,25,23,0.45)] md:h-[calc(100vh-4rem)] md:overflow-hidden">
      {(error || showSuccess || notice) && (
        <div
          role={error ? 'alert' : 'status'}
          className={`shrink-0 rounded-t-xl px-4 py-2 text-sm font-semibold ${error ? 'border-b border-danger-border bg-danger-bg text-danger-fg' : 'border-b border-success-border bg-success-bg text-success-fg'}`}
        >
          {error ? error : showSuccess ? t('pos.checkout.saved') : notice}
        </div>
      )}

      {/* ── Main Content ── */}
      <div className="flex flex-1 flex-col gap-4 p-3 md:flex-row md:overflow-hidden md:p-4">
        {/* Left: Outlet picker + Product picker */}
        <div className="flex flex-col gap-3 flex-1 min-w-0 md:overflow-hidden">
          {/* The outlet bar only when there is a choice to make: a one-outlet store (Mr Bengkel) never sees it. Online
              and shift state are in the shell (offline banner, top-bar Shift button), held carts in the payment panel. */}
          {selectedOutlet ? (
            outlets.length > 1 &&
            !isKasirLocked && (
              <div className={`${surfaceClass} flex shrink-0 items-center gap-3 px-3.5 py-2.5`}>
                <Store className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-fg">{selectedOutlet.name}</p>
                  {selectedOutlet.address && <p className="truncate text-xs text-muted">{selectedOutlet.address}</p>}
                </div>
                <Button size="sm" variant="outline" onClick={() => setSelectedOutletId('')}>
                  {t('pos.outlet.change')}
                </Button>
              </div>
            )
          ) : (
            <div className={`${surfaceClass} shrink-0 space-y-3 p-3.5`}>
              <p className="text-sm font-semibold text-fg">{t('pos.outlet.pickTitle')}</p>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                <input
                  type="text"
                  value={outletSearch}
                  onChange={(e) => setOutletSearch(e.target.value)}
                  placeholder={t('pos.outlet.search')}
                  aria-label={t('pos.outlet.search')}
                  className="h-11 w-full border border-border bg-surface-soft pl-10 pr-4 text-sm text-fg focus:border-primary focus:outline-none"
                />
              </div>
              <div className="max-h-40 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-white">
                {showOutletsLoading ? (
                  <div className="py-4 text-center text-sm text-muted">{t('common.loading')}</div>
                ) : (
                  filteredOutlets.map((outlet) => (
                    <button
                      key={outlet.id}
                      onClick={() => {
                        setSelectedOutletId(outlet.id)
                        setOutletSearch('')
                      }}
                      className="flex min-h-12 w-full items-center justify-between px-3 py-2.5 text-left transition-colors hover:bg-primary-soft"
                    >
                      <div>
                        <p className="text-sm font-semibold text-fg">{outlet.name}</p>
                        {outlet.address && <p className="text-xs text-muted">{outlet.address}</p>}
                      </div>
                      <ChevronRight className="ml-2 h-4 w-4 text-muted" aria-hidden />
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Phones have no payment panel: the shift is opened from here when it is not, and the plan quota shows here. */}
          {needsShift && (
            <div className="flex shrink-0 items-center gap-3 rounded-xl border border-warning-border bg-warning-bg px-3.5 py-2.5 text-sm text-warning-fg md:hidden">
              <span className="flex-1 font-semibold">{t('pos.checkout.noShift')}</span>
              <Button size="sm" onClick={() => setIsShiftModalOpen(true)}>
                {t('shift.open.button')}
              </Button>
            </div>
          )}
          {heldCarts.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="self-start md:hidden"
              onClick={() => setIsHeldOpen(true)}
              iconLeft={<ClipboardList className="h-4 w-4" aria-hidden />}
            >
              {t('pos.hold.list').replace('{n}', String(heldCarts.length))}
            </Button>
          )}
          {planUsage && planUsage.limit !== null && !planUsage.isAtLimit && planUsage.count >= 80 && (
            <button
              type="button"
              onClick={() => setShowUpgradeModal(true)}
              className="flex shrink-0 items-center gap-2 rounded-xl border border-warning-border bg-warning-bg px-3.5 py-2 text-left text-sm text-warning-fg"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              <span>
                {t('pos.status.quota')}: {planUsage.count}/{planUsage.limit}
              </span>
            </button>
          )}

          {/* Product picker: search, categories, then the products; a tap adds one to the cart */}
          <div className={`${surfaceClass} flex flex-col overflow-hidden md:flex-1 md:min-h-0`}>
            <div className="flex shrink-0 flex-col gap-2.5 border-b border-border p-3">
              {!selectedOutletId && (
                <p className="flex items-center gap-1.5 rounded-lg border border-warning-border bg-warning-bg px-3 py-2 text-xs font-semibold text-warning-fg">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {t('pos.outlet.pickFirst')}
                </p>
              )}
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                  <input
                    ref={productSelectRef}
                    type="text"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleSearchEnter()
                      }
                    }}
                    placeholder={t('pos.search.placeholder')}
                    disabled={!selectedOutletId}
                    aria-label={t('pos.search.placeholder')}
                    // Room on the right only while the clear button shows: on a phone the placeholder needs it.
                    className={`h-12 w-full text-ellipsis border border-border bg-surface-soft pl-10 text-base text-fg focus:border-primary focus:bg-white focus:outline-none disabled:opacity-50 ${productSearch ? 'pr-10' : 'pr-3'}`}
                  />
                  {productSearch && (
                    <button
                      onClick={() => setProductSearch('')}
                      aria-label={t('pos.search.clear')}
                      className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:bg-surface-muted hover:text-fg"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() => setIsScannerOpen(true)}
                  disabled={!selectedOutletId}
                  aria-label={t('pos.search.scan')}
                  title={t('pos.search.scan')}
                  className="!h-12 !w-12"
                >
                  <ScanLine className="h-5 w-5" aria-hidden />
                </Button>
                <div className="flex h-12 shrink-0 items-center overflow-hidden rounded-full border border-border bg-white p-1">
                  {(['list', 'grid'] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => {
                        setViewMode(mode)
                        try {
                          localStorage.setItem('lakupos-view-mode', mode)
                        } catch {
                          /* private mode */
                        }
                      }}
                      aria-label={mode === 'list' ? t('pos.view.list') : t('pos.view.grid')}
                      aria-pressed={viewMode === mode}
                      className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors ${viewMode === mode ? 'bg-primary text-white' : 'text-muted hover:text-fg'}`}
                    >
                      {mode === 'list' ? <List size={16} /> : <LayoutGrid size={16} />}
                    </button>
                  ))}
                </div>
              </div>
              {categories.length > 0 && (
                <div className="-mx-3 flex gap-1.5 overflow-x-auto pb-0.5 pl-3 pr-10 [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)]">
                  {/* The row scrolls sideways; the fading right edge says more categories follow. */}
                  {['', ...categories].map((cat) => (
                    <button
                      key={cat || 'all'}
                      onClick={() => setSelectedCategory(cat)}
                      disabled={!selectedOutletId}
                      className={`min-h-10 shrink-0 whitespace-nowrap rounded-full border px-4 text-sm font-semibold transition-colors disabled:opacity-50 ${selectedCategory === cat ? 'border-primary bg-primary text-white' : 'border-border bg-white text-muted hover:border-border-strong hover:text-fg'}`}
                    >
                      {cat || t('pos.category.all')}
                    </button>
                  ))}
                </div>
              )}
              {quickPicks.length > 0 && !productSearch && !selectedCategory && (
                <div className="flex min-w-0 items-center gap-1.5" data-testid="quick-picks">
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-cat-gold-fg">
                    <Flame className="h-3.5 w-3.5" /> {t('pos.quickPicks')}
                  </span>
                  <div className="flex min-w-0 gap-1.5 overflow-x-auto pr-10 [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)]">
                    {quickPicks.map((product) => (
                      <button
                        key={product.id}
                        onClick={() => addProduct(product)}
                        disabled={soldOut(product)}
                        title={product.name}
                        className="min-h-9 max-w-[12rem] shrink-0 truncate rounded-full border border-cat-gold/40 bg-cat-gold/10 px-3 text-xs font-semibold text-warning-fg transition-colors hover:bg-cat-gold/20 disabled:opacity-40"
                      >
                        {product.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div ref={productListRef} className="max-h-[55dvh] flex-1 overflow-y-auto md:max-h-none">
              {showProductsLoading ? (
                viewMode === 'list' ? (
                  <ProductListSkeleton rows={6} />
                ) : (
                  <div className="p-3">
                    <ProductGridSkeleton count={8} />
                  </div>
                )
              ) : !selectedOutletId ? (
                <div className="py-10 text-center text-sm text-muted">{t('pos.products.pickOutlet')}</div>
              ) : filteredProducts.length === 0 ? (
                <div className="py-10 text-center">
                  <Package className="mx-auto mb-3 h-7 w-7 text-muted-soft" aria-hidden="true" />
                  <p className="mb-1 text-sm font-semibold text-fg">
                    {productSearch ? t('pos.products.notFound').replace('{q}', productSearch) : t('pos.products.none')}
                  </p>
                  <p className="text-xs text-muted">
                    {productSearch ? t('pos.products.tryOther') : t('pos.products.addFirst')}
                  </p>
                </div>
              ) : viewMode === 'list' ? (
                <ul className="divide-y divide-border">
                  {visibleProducts.map((product) => {
                    // Unknown until the outlet's stock has loaded: shown as nothing, never as "Habis".
                    const stock = stockOf(product.id)
                    const untracked = isUntracked(product)
                    const outOfStock = !untracked && stock === 0
                    const qty = inCartQty.get(product.id) ?? 0
                    const typeBadge =
                      product.item_type === 'SERVICE'
                        ? 'Jasa'
                        : product.item_type === 'MENU'
                          ? 'Menu'
                          : product.item_type === 'PACKAGE'
                            ? 'Paket'
                            : null
                    return (
                      <li
                        key={product.id}
                        className={`flex min-h-14 items-center gap-2 px-3 transition-colors ${qty > 0 ? 'bg-primary-soft/60' : ''} ${outOfStock ? 'opacity-50' : ''}`}
                      >
                        <button
                          onClick={() => addProduct(product)}
                          disabled={outOfStock}
                          className="btn-tile flex min-h-14 min-w-0 flex-1 items-center gap-3 py-2 text-left disabled:cursor-not-allowed"
                        >
                          <span
                            className={`hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br text-xs font-extrabold sm:flex ${getCategoryGradient(product.category)}`}
                          >
                            {getInitials(product.name)}
                          </span>
                          <span className="min-w-0 flex-1">
                            {/* A long name wraps to two lines on a phone instead of being cut after a few words. */}
                            <span className="flex items-start gap-1.5">
                              <span className="line-clamp-2 min-w-0 break-words text-sm font-semibold leading-snug text-fg md:text-base">
                                {product.name}
                              </span>
                              {typeBadge && (
                                <span className="shrink-0 rounded-full bg-warning-bg px-1.5 py-0.5 text-xs font-semibold text-warning-fg">
                                  {typeBadge}
                                </span>
                              )}
                            </span>
                            {/* Only the SKU gives way to a narrow screen; the stock figure is always shown whole. */}
                            <span className="mt-0.5 flex min-w-0 items-baseline text-xs text-muted">
                              <span className="min-w-0 truncate">{product.sku}</span>
                              {!untracked && stock !== undefined && (
                                <span
                                  className={`shrink-0 whitespace-nowrap ${
                                    stock === 0
                                      ? 'font-semibold text-red-700'
                                      : stock <= 10
                                        ? 'font-semibold text-amber-800'
                                        : ''
                                  }`}
                                >
                                  {product.sku ? '\u00a0·\u00a0' : ''}
                                  {stock === 0 ? 'Habis' : stock <= 10 ? `Sisa ${stock}` : `Stok ${stock}`}
                                </span>
                              )}
                            </span>
                          </span>
                          <span className="shrink-0 text-sm font-bold tabular-nums text-fg md:text-base">
                            {formatCurrency(product.price || 0)}
                          </span>
                        </button>
                        {qty > 0 ? (
                          <span className="flex shrink-0 items-center gap-1">
                            <button
                              onClick={() => removeOne(product.id)}
                              aria-label={`Kurangi ${product.name}`}
                              className="flex h-10 w-10 items-center justify-center rounded-full border border-border-strong bg-white text-fg hover:border-muted"
                            >
                              <Minus className="h-4 w-4" />
                            </button>
                            <span className="w-6 text-center text-sm font-bold tabular-nums text-primary">{qty}</span>
                            <button
                              onClick={() => addProduct(product)}
                              disabled={outOfStock}
                              aria-label={`Tambah ${product.name}`}
                              className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-white hover:bg-primary-hover disabled:opacity-50"
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                          </span>
                        ) : (
                          <button
                            onClick={() => addProduct(product)}
                            disabled={outOfStock}
                            aria-label={`Tambah ${product.name}`}
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-primary/30 bg-white text-primary transition-colors hover:bg-primary hover:text-white disabled:opacity-50"
                          >
                            <Plus className="h-4 w-4" />
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-4">
                  {visibleProducts.map((product) => {
                    // Unknown until the outlet's stock has loaded: shown as nothing, never as "Habis".
                    const stock = stockOf(product.id)
                    const untracked = isUntracked(product)
                    const outOfStock = !untracked && stock === 0
                    const qty = inCartQty.get(product.id) ?? 0
                    const typeBadge =
                      product.item_type === 'SERVICE'
                        ? 'Jasa'
                        : product.item_type === 'MENU'
                          ? 'Menu'
                          : product.item_type === 'PACKAGE'
                            ? 'Paket'
                            : null
                    const imageUrl = product.image_url || (product as { imageUrl?: string }).imageUrl
                    return (
                      <button
                        key={product.id}
                        onClick={() => addProduct(product)}
                        disabled={outOfStock}
                        className={`btn-tile group relative flex flex-col overflow-hidden rounded-xl border text-left transition-all duration-150 ${
                          qty > 0
                            ? 'border-primary bg-primary-soft shadow-sm ring-2 ring-primary/15'
                            : outOfStock
                              ? 'cursor-not-allowed border-neutral-200 bg-neutral-50 opacity-50'
                              : 'border-neutral-200 bg-white hover:border-neutral-300 hover:shadow-md active:scale-[0.98]'
                        }`}
                      >
                        <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden bg-neutral-100">
                          {imageUrl ? (
                            <img
                              src={imageUrl}
                              alt={product.name}
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                              loading="lazy"
                            />
                          ) : (
                            <div
                              className={`flex h-full w-full items-center justify-center bg-gradient-to-br text-base font-extrabold tracking-wider md:text-lg ${getCategoryGradient(product.category)}`}
                            >
                              {getInitials(product.name)}
                            </div>
                          )}
                          {qty > 0 && (
                            <span className="absolute right-2 top-2 flex h-7 min-w-7 items-center justify-center rounded-full bg-primary px-2 text-xs font-bold text-white shadow-md">
                              ×{qty}
                            </span>
                          )}
                          {!untracked && stock !== undefined && stock <= 10 && (
                            <span
                              className={`absolute bottom-1.5 left-1.5 rounded-full px-2 py-0.5 text-xs font-bold text-white ${stock === 0 ? 'bg-red-700' : 'bg-amber-700'}`}
                            >
                              {stock === 0 ? 'Habis' : `Sisa ${stock}`}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-1 flex-col justify-between gap-1 p-2.5">
                          <p className="line-clamp-2 text-xs font-semibold leading-snug text-neutral-900 md:text-sm">
                            {product.name}
                          </p>
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="whitespace-nowrap text-xs font-extrabold text-neutral-900 md:text-sm">
                              {formatCurrency(product.price || 0)}
                            </span>
                            {typeBadge && (
                              <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-xs font-bold text-amber-800">
                                {typeBadge}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            {selectedOutletId && filteredProducts.length > 0 && (
              <div className="shrink-0 border-t border-neutral-100 px-3 py-1.5 text-xs text-neutral-500">
                {filteredProducts.length} produk{productSearch && ` untuk "${productSearch}"`} · ketuk untuk menambah ke
                keranjang
              </div>
            )}
            {selectedOutletId && productPageCount > 1 && (
              <Pager
                page={productPage}
                pageSize={PRODUCTS_PER_PAGE}
                total={orderedProducts.length}
                onPageChange={goToProductPage}
              />
            )}
          </div>
        </div>

        {/* Right: Payment + Recent Transactions + Receipt — hidden on mobile (handled by sticky bar + cart drawer) */}
        {/* overflow-clip, not overflow-hidden: a clipped box is not a scroll container, so focus or a scroll into view
            can never move the panel up under its own top edge. */}
        <div className="hidden md:flex flex-col gap-4 w-[22rem] shrink-0 overflow-clip">
          {/* Payment card: the cart list takes what is left and scrolls; the total and Bayar stay at the bottom.
              Recent sales below give way first when the screen is short. */}
          <div className="glass-panel-dark flex min-h-0 shrink flex-col rounded-xl bg-primary p-4 text-white shadow-[0_20px_45px_-25px_rgba(28,25,23,0.75)]">
            <div className="flex shrink-0 items-center justify-between gap-3">
              <p className="text-base font-semibold text-white">{t('pos.checkout.title')}</p>
              <button
                onClick={() => setIsCartOpen(true)}
                disabled={cart.length === 0}
                className="relative inline-flex min-h-10 items-center gap-1.5 rounded-full bg-white/10 px-3 text-sm font-semibold text-white transition-colors hover:bg-white/20 disabled:opacity-60"
              >
                <ShoppingCart className="h-4 w-4" />
                {t('pos.checkout.cart')}
                {cartItemCount > 0 && (
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1.5 text-xs font-bold text-primary">
                    {cartItemCount}
                  </span>
                )}
              </button>
            </div>

            {/* Cart, one entry per item, so every scan shows up next to the total: the whole name (two lines at most,
                two batteries of the same make differ only at the end), then its quantity, total and remove. */}
            {cart.length > 0 && (
              <div
                ref={cartListRef}
                className="relative mt-3 min-h-[5.5rem] shrink overflow-y-auto rounded-xl border border-white/10 bg-white/5 divide-y divide-white/10"
              >
                {cart.map((item) => (
                  <div
                    key={item.productId}
                    data-product-id={item.productId}
                    className={`px-2.5 py-1.5 text-sm ${item.productId === lastAddedId ? 'bg-emerald-400/20' : ''}`}
                  >
                    <button
                      onClick={() => setPriceEditId(item.productId)}
                      title={`${item.productSku} · ${formatCurrency(item.unitPrice)} — ${t('discount.line.button')}`}
                      className="line-clamp-2 w-full text-left leading-snug text-neutral-100 hover:text-white"
                    >
                      {item.productName}
                      {priceOverrideOf(item) && <span className="ml-1 text-amber-300">*</span>}
                    </button>
                    <div className="mt-1 flex items-center gap-1.5">
                      <button
                        onClick={() => handleUpdateQuantity(item.productId, item.quantity - 1)}
                        aria-label={`Kurangi ${item.productName}`}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/25 text-white/90 hover:border-emerald-300"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <span className="w-7 shrink-0 text-center font-semibold tabular-nums text-white">
                        {item.quantity}
                      </span>
                      <button
                        onClick={() => handleUpdateQuantity(item.productId, item.quantity + 1)}
                        aria-label={`Tambah ${item.productName}`}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-white/25 text-white/90 hover:border-emerald-300"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                      <span className="min-w-0 flex-1 truncate text-right font-semibold tabular-nums text-white">
                        {formatCurrency(item.total)}
                      </span>
                      <button
                        onClick={() => handleRemoveFromCart(item.productId)}
                        aria-label={`Hapus ${item.productName}`}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/70 hover:bg-white/10 hover:text-red-300"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="shrink-0">
              <div className="mt-3">{memberRow(true)}</div>

              {/* Total on one line with its label; subtotal and discount share the next line */}
              <div className="mt-3 rounded-xl border border-white/10 bg-white/5 px-4 py-3">
                <div className="flex items-end justify-between gap-3">
                  <div className="shrink-0 pb-1">
                    <p className="text-xs text-white/80">{t('pos.checkout.total')}</p>
                    <p className="text-xs text-white/75">
                      {t('pos.checkout.items').replace('{n}', String(cartItemCount))}
                    </p>
                  </div>
                  <p className="truncate text-3xl font-semibold tabular-nums tracking-tight text-white">
                    {cart.length > 0 ? formatCurrency(cartTotal) : 'Rp 0'}
                  </p>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2 border-t border-white/10 pt-2 text-sm text-white/80">
                  <span>
                    {t('pos.checkout.subtotal')} <span className="text-white">{formatCurrency(cartSubtotal)}</span>
                  </span>
                  <span>
                    {t('pos.checkout.discount')}{' '}
                    <span className={totalDiscount > 0 ? 'text-emerald-300' : 'text-white'}>
                      {totalDiscount > 0 ? `- ${formatCurrency(totalDiscount)}` : formatCurrency(0)}
                    </span>
                  </span>
                </div>
              </div>
              {cart.length === 0 && (
                <p className="mt-3 rounded-lg border border-dashed border-white/20 px-3 py-2.5 text-sm text-white/85">
                  {t('pos.cart.emptyHint')}
                </p>
              )}

              {/* Hold the sale / pick a held one up again */}
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => holdCart()}
                  disabled={cart.length === 0}
                  data-testid="hold-cart"
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 text-sm font-semibold text-white transition-colors hover:bg-white/15 disabled:opacity-40"
                >
                  <PauseCircle className="h-4 w-4" /> {t('pos.hold.button')}
                </button>
                <button
                  type="button"
                  onClick={() => setIsHeldOpen(true)}
                  disabled={heldCarts.length === 0}
                  data-testid="held-list"
                  className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 text-sm font-semibold text-white transition-colors hover:bg-white/15 disabled:opacity-40"
                >
                  <ClipboardList className="h-4 w-4" /> {t('pos.hold.list').replace('{n}', String(heldCarts.length))}
                </button>
              </div>

              {/* Promo and a discount by hand: only once something is in the cart. */}
              {cart.length > 0 && (
                <>
                  <div className="mt-4">
                    <button
                      onClick={() => setIsPromoExpanded(!isPromoExpanded)}
                      aria-expanded={isPromoExpanded}
                      className="-mx-2 flex min-h-10 w-full items-center justify-between rounded-lg px-2 text-left transition-colors hover:bg-white/5"
                    >
                      <span className="text-sm font-semibold text-white/90">{t('pos.promo.title')}</span>
                      <ChevronDown
                        className={`h-4 w-4 text-white/70 transition-transform ${isPromoExpanded ? 'rotate-180' : ''}`}
                        aria-hidden
                      />
                    </button>
                    {isPromoExpanded && !appliedPromo && (
                      <div className="flex gap-2 mt-2">
                        <Input
                          type="text"
                          placeholder={t('pos.promo.title')}
                          value={promoCode}
                          onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                          fullWidth
                          className="!rounded-lg !border-white/15 !bg-white/10 !text-white !placeholder:text-white/50"
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={handleApplyPromo}
                          disabled={!promoCode || validatePromoMutation.isPending}
                          className="!rounded-lg !border-white/15 !bg-white/10 !text-white hover:!bg-white/15"
                        >
                          {validatePromoMutation.isPending ? '...' : t('pos.promo.apply')}
                        </Button>
                      </div>
                    )}
                    {appliedPromo && (
                      <div className="mt-2 flex items-center justify-between rounded-lg border border-white/15 bg-white/10 p-2">
                        <div>
                          <p className="text-sm font-semibold text-white">{appliedPromo.promoName}</p>
                          <p className="text-xs text-emerald-200">
                            {t('pos.promo.saves').replace('{amount}', formatCurrency(appliedPromo.discountAmount))}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleRemovePromo}
                          aria-label={t('pos.promo.remove')}
                          className="flex h-10 w-10 items-center justify-center rounded-full text-white/80 hover:bg-white/10"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Manual discount */}
                  <div className="mt-3">
                    <button
                      onClick={() => setIsDiscountOpen(true)}
                      disabled={cart.length === 0}
                      className="-mx-2 flex min-h-10 w-full items-center justify-between rounded-lg px-2 text-left text-sm font-semibold text-white/90 hover:bg-white/5 disabled:opacity-50"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <BadgePercent className="h-3.5 w-3.5" /> {t('discount.total.button')}
                      </span>
                      {manualDiscount && (
                        <span className="text-emerald-300">-{formatCurrency(manualDiscount.amount)}</span>
                      )}
                    </button>
                    {manualDiscount && (
                      <p className={`mt-1 text-xs ${discountProblem ? 'text-red-300' : 'text-white/70'}`}>
                        {discountProblem ? t('discount.total.tooLarge') : t(`discount.reason.${manualDiscount.reason}`)}
                      </p>
                    )}
                  </div>
                </>
              )}

              {/* The main action of the page: about a fifth bigger than a regular large button */}
              <Button
                variant="primary"
                size="lg"
                fullWidth
                onClick={handleCompleteSale}
                disabled={checkoutDisabled}
                className="mt-4 !min-h-[56px] !border-white !bg-white !text-lg !font-bold !text-primary hover:!bg-white/90"
              >
                <span className="inline-flex items-center gap-2">
                  <CreditCard className="h-5 w-5" />
                  {checkoutLabel}
                </span>
              </Button>

              <p className="mt-3 text-center text-xs text-white/75 [@media(max-height:720px)]:hidden">
                {t('pos.checkout.shortcuts')}
              </p>
            </div>
          </div>

          {/* Bottom: Recent Transactions, then Receipt below */}
          <div className="flex flex-col flex-1 overflow-clip min-h-0 gap-2">
            {/* Recent Transactions */}
            <div className="flex flex-col flex-1 overflow-hidden min-w-0 min-h-0">
              <div className="mb-1.5 flex shrink-0 items-center justify-between">
                <p className="text-sm font-semibold text-fg">{t('pos.recent.title')}</p>
                <Link href="/transactions" className="text-sm font-semibold text-primary hover:underline">
                  {t('pos.recent.all')}
                </Link>
              </div>
              <div className="overflow-y-auto flex-1 space-y-1.5">
                {!recentTransactions || recentTransactions.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted">{t('pos.recent.none')}</p>
                ) : (
                  recentTransactions.slice(0, 3).map((line) => {
                    // A line of a recent sale: its time, and a tap puts the same item in the cart again.
                    const again = products.find((p) => p.sku === line.productSku)
                    return (
                      <button
                        key={line.id}
                        type="button"
                        onClick={() => again && addProduct(again)}
                        disabled={!again || soldOut(again)}
                        title={again ? t('pos.recent.addAgain') : undefined}
                        className="btn-tile glass-tint block w-full rounded-lg border border-white/70 bg-white/55 p-2 text-left transition-colors hover:border-primary/40 hover:bg-white/80 disabled:cursor-default disabled:hover:border-white/70 disabled:hover:bg-white/55"
                      >
                        <div className="flex items-start justify-between gap-1">
                          <p className="flex-1 truncate text-sm font-semibold text-fg">{line.productName}</p>
                          <p className="shrink-0 text-sm font-bold tabular-nums text-fg">
                            {formatCurrency(line.revenue)}
                          </p>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-xs text-muted">
                          <span className="truncate">
                            {shortTime(line.createdAt)} · {line.quantity}x
                          </span>
                          {again && !soldOut(again) && <Plus className="h-3.5 w-3.5 shrink-0 text-primary" />}
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            </div>

            {/* Receipt panel — appears below recent transactions after a sale */}
            {receiptData && (
              <div className="shrink-0 space-y-1.5 border-t border-border pt-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-fg">
                    {t('pos.receipt.last')}
                    {receiptNotSent && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full bg-warning-bg px-2 py-0.5 text-xs font-medium text-warning-fg"
                        data-testid="receipt-not-sent"
                      >
                        <CloudOff className="h-3 w-3" aria-hidden /> {t('pos.offline.notSent')}
                      </span>
                    )}
                  </p>
                  <div className="flex gap-1.5">
                    <Button
                      size="icon"
                      variant="outline"
                      onClick={() => setIsPrintModalOpen(true)}
                      title={t('pos.receipt.preview')}
                      aria-label={t('pos.receipt.preview')}
                    >
                      <Eye className="h-4 w-4" aria-hidden />
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleDirectPrint}
                      iconLeft={<Printer className="h-4 w-4" aria-hidden />}
                    >
                      {t('pos.receipt.print')}
                    </Button>
                  </div>
                </div>
                <div className="space-y-1 rounded-xl border border-border bg-white p-2 text-xs">
                  {receiptData.items.map((item, i) => (
                    <div key={i} className="flex justify-between gap-2">
                      <span className="flex-1 truncate text-muted">
                        {item.name} ×{item.quantity}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums text-fg">{formatCurrency(item.total)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between border-t border-dashed border-border pt-1 font-bold">
                    <span className="text-fg">Total</span>
                    <span className="tabular-nums text-primary">{formatCurrency(receiptData.total)}</span>
                  </div>
                </div>
                {/* Hidden full receipt for printing */}
                <div className="hidden">
                  <PrintReceipt ref={receiptRef} data={receiptData} />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Mobile Sticky Bottom Bar ── */}
      <div className="glass-bar sticky bottom-0 z-20 flex shrink-0 items-center gap-3 rounded-b-xl border-t border-white/70 bg-white px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:hidden">
        {receiptData && cart.length === 0 ? (
          /* Post-payment: show print/preview actions */
          <>
            <div className="flex-1 min-w-0">
              <p className="text-xs text-muted">{receiptNotSent ? t('pos.offline.notSent') : t('pos.checkout.done')}</p>
              <p className="text-base font-bold leading-tight tabular-nums text-success">
                {formatCurrency(receiptData.total)}
              </p>
            </div>
            <Button
              size="icon"
              variant="outline"
              onClick={() => setIsPrintModalOpen(true)}
              aria-label={t('pos.receipt.preview')}
            >
              <Eye className="h-5 w-5" aria-hidden />
            </Button>
            <Button size="lg" onClick={handleDirectPrint} iconLeft={<Printer className="h-5 w-5" aria-hidden />}>
              {t('pos.receipt.print')}
            </Button>
          </>
        ) : cart.length > 0 ? (
          <>
            <button
              onClick={() => setIsCartOpen(true)}
              aria-label={`Keranjang, ${cartItemCount} item, ${formatCurrency(cartTotal)}`}
              className="btn-tile flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 py-1 text-left hover:bg-surface-soft"
            >
              <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <ShoppingCart className="h-5 w-5" />
                <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-bold text-white">
                  {cartItemCount}
                </span>
              </span>
              <span className="min-w-0">
                <span className="block text-xs text-muted">
                  {t('pos.checkout.cart')}
                  {totalDiscount > 0 && (
                    <span className="ml-1 text-success">
                      · {t('pos.checkout.discount')} -{formatCurrency(totalDiscount)}
                    </span>
                  )}
                </span>
                <span className="block text-base font-bold leading-tight tabular-nums text-fg">
                  {formatCurrency(cartTotal)}
                </span>
              </span>
            </button>
            <button
              onClick={handleCompleteSale}
              disabled={checkoutDisabled}
              className="min-h-14 shrink-0 rounded-full bg-primary px-6 text-base font-bold text-white transition-colors hover:bg-primary-hover disabled:bg-surface-muted disabled:text-muted"
            >
              {!selectedOutletId ? (
                t('pos.checkout.pickOutlet')
              ) : checkoutDisabled || needsShift ? (
                checkoutLabel
              ) : (
                <span className="inline-flex items-center gap-2">
                  <CreditCard className="h-5 w-5" /> Bayar
                </span>
              )}
            </button>
          </>
        ) : (
          <p className="w-full py-0.5 text-center text-xs text-muted">{t('pos.cart.emptyHint')}</p>
        )}
      </div>

      {/* ── Cart Drawer ── */}
      <Modal
        isOpen={isMemberOpen}
        onClose={() => setIsMemberOpen(false)}
        title={t('pos.member.title')}
        size="md"
        testId="member-modal"
      >
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <input
            autoFocus
            type="text"
            value={memberQuery}
            onChange={(e) => setMemberQuery(e.target.value)}
            placeholder={t('pos.member.search')}
            aria-label={t('pos.member.search')}
            className="h-12 w-full border border-border bg-white pl-10 pr-4 text-base text-fg placeholder:text-muted-soft focus:border-primary focus:outline-none focus:ring-2 focus:ring-focus-ring/35"
          />
        </div>
        <ul className="-mx-4 mt-3 divide-y divide-border md:-mx-6">
          {memberTerm.length < 2 ? (
            <li className="px-4 py-8 text-center text-sm text-muted">{t('pos.member.hint')}</li>
          ) : memberSearching && !memberResults ? (
            <li className="px-4 py-8 text-center text-sm text-muted">{t('common.loading')}</li>
          ) : (memberResults ?? []).length === 0 ? (
            <li className="px-4 py-8 text-center text-sm text-muted">{t('pos.member.none')}</li>
          ) : (
            (memberResults ?? []).map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="btn-tile flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-soft md:px-6"
                  onClick={() => {
                    setMember({ id: c.id, name: c.name, memberCode: c.memberCode ?? null, isMember: !!c.isMember })
                    setIsMemberOpen(false)
                  }}
                >
                  <IdCard className="h-5 w-5 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-fg">{c.name}</span>
                    <span className="block truncate text-xs text-muted">
                      {[c.memberCode, c.phone].filter(Boolean).join(' · ') || '—'}
                    </span>
                  </span>
                  {c.isMember && (
                    <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-xs font-semibold text-primary">
                      {t('workshop.member')}
                    </span>
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      </Modal>

      <Modal
        isOpen={isHeldOpen}
        onClose={() => setIsHeldOpen(false)}
        title={t('pos.hold.title')}
        description={t('pos.hold.subtitle')}
        size="md"
        testId="held-modal"
      >
        <ul className="-mx-4 divide-y divide-border md:-mx-6">
          {heldCarts.length === 0 && (
            <li className="px-4 py-8 text-center text-sm text-muted">{t('pos.hold.empty')}</li>
          )}
          {heldCarts.map((held) => {
            const count = held.items.reduce((n, i) => n + i.quantity, 0)
            const total = held.items.reduce((n, i) => n + i.total, 0) - (held.manualDiscount?.amount ?? 0)
            return (
              <li key={held.id} className="flex items-center gap-3 px-4 py-3 md:px-6">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-fg">{held.label}</p>
                  <p className="truncate text-xs text-muted">
                    {shortTime(held.heldAt)} · {count} item · {held.items.map((i) => i.productName).join(', ')}
                  </p>
                  <p className="text-sm font-bold tabular-nums text-fg">{formatCurrency(Math.max(0, total))}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    size="icon"
                    variant="outline"
                    onClick={() => dropHeld(held)}
                    aria-label={`${t('pos.hold.drop')} ${held.label}`}
                    className="text-danger"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                  <Button size="sm" onClick={() => resumeHeld(held)}>
                    {t('pos.hold.resume')}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      </Modal>
      <ConfirmModal
        isOpen={!!dropping}
        onClose={() => setDropping(null)}
        onConfirm={confirmDrop}
        danger
        title={t('pos.hold.dropTitle')}
        message={dropping ? t('pos.hold.dropConfirm').replace('{label}', dropping.label) : ''}
        confirmLabel={t('pos.hold.drop')}
      />

      {clearedCart && cart.length === 0 && (
        <div
          role="status"
          data-testid="cart-cleared"
          className="fixed inset-x-4 bottom-4 z-[60] mx-auto flex max-w-sm items-center justify-between gap-3 rounded-xl bg-fg px-4 py-2 text-sm text-white shadow-2xl"
        >
          <span>{t('pos.cart.cleared')}</span>
          <button
            type="button"
            onClick={undoClear}
            data-testid="cart-undo"
            className="min-h-10 rounded-lg px-3 font-bold text-amber-300 hover:bg-white/10"
          >
            {t('pos.cart.undo')}
          </button>
        </div>
      )}

      {isCartOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="absolute inset-0 cursor-pointer bg-black/40" onClick={() => setIsCartOpen(false)} />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('pos.sales.cart')}
            className="relative flex h-full w-full max-w-96 flex-col bg-white shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
              <h2 className="flex items-center gap-2 text-lg font-bold text-fg">
                <ShoppingCart className="h-5 w-5" /> {t('pos.checkout.cart')}
              </h2>
              <div className="flex items-center gap-1">
                {cart.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      holdCart()
                      setIsCartOpen(false)
                    }}
                    iconLeft={<PauseCircle className="h-4 w-4" aria-hidden />}
                  >
                    {t('pos.hold.button')}
                  </Button>
                )}
                {cart.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-3 !text-danger hover:!bg-danger-bg"
                    onClick={clearCart}
                    data-testid="clear-cart"
                  >
                    {t('pos.checkout.clear')}
                  </Button>
                )}
                <button
                  onClick={() => setIsCartOpen(false)}
                  aria-label={t('common.close')}
                  className="flex h-11 w-11 items-center justify-center rounded-lg text-muted hover:bg-surface-soft"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="shrink-0 border-b border-danger-border bg-danger-bg px-3 py-2 text-sm font-semibold text-danger-fg"
              >
                {error}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {memberRow(false)}
              {cart.length === 0 ? (
                <div className="py-16 text-center">
                  <div className="mx-auto mb-4 flex items-center justify-center">
                    <ShoppingCart className="h-10 w-10 text-muted-soft" />
                  </div>
                  <p className="text-sm text-muted">{t('pos.cart.emptyHint')}</p>
                </div>
              ) : (
                cart.map((item) => (
                  <div key={item.productId} className="rounded-xl border border-border bg-surface-soft p-3">
                    <div className="flex items-start justify-between mb-2">
                      <div className="flex-1 min-w-0">
                        <p className="truncate text-sm font-semibold text-fg">{item.productName}</p>
                        <p className="text-xs text-muted">
                          {item.productSku} · {formatCurrency(item.unitPrice)}/unit
                        </p>
                        {priceOverrideOf(item) && (
                          <p className="text-xs text-amber-700">
                            {t('discount.line.from').replace('{price}', formatCurrency(item.listPrice!))} ·{' '}
                            {t(`discount.reason.${item.discountReason}`)}
                            {item.discountNote ? ` — ${item.discountNote}` : ''}
                          </p>
                        )}
                      </div>
                      <button
                        onClick={() => setPriceEditId(item.productId)}
                        aria-label={`${t('discount.line.button')} ${item.productName}`}
                        title={t('discount.line.button')}
                        className="ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-white hover:text-primary"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => handleRemoveFromCart(item.productId)}
                        aria-label={`Hapus ${item.productName}`}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-white hover:text-danger"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => handleUpdateQuantity(item.productId, item.quantity - 1)}
                          className="flex min-h-11 min-w-11 items-center justify-center rounded-full border border-border-strong bg-white text-sm font-bold text-fg hover:border-primary hover:text-primary"
                        >
                          -
                        </button>
                        <span className="w-8 text-center text-sm font-bold tabular-nums text-fg">{item.quantity}</span>
                        <button
                          onClick={() => handleUpdateQuantity(item.productId, item.quantity + 1)}
                          className="flex min-h-11 min-w-11 items-center justify-center rounded-full border border-border-strong bg-white text-sm font-bold text-fg hover:border-primary hover:text-primary"
                        >
                          +
                        </button>
                      </div>
                      <p className="text-sm font-bold tabular-nums text-fg">{formatCurrency(item.total)}</p>
                    </div>
                  </div>
                ))
              )}
            </div>

            {cart.length > 0 && (
              <div className="shrink-0 space-y-2 border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted">
                    {t('pos.checkout.items').replace('{n}', String(cartItemCount))}
                  </span>
                  {totalDiscount > 0 && (
                    <span className="text-sm font-semibold text-success">
                      {t('pos.checkout.discount')} -{formatCurrency(totalDiscount)}
                    </span>
                  )}
                </div>
                {/* Promo code: on phones the checkout card with this field is hidden, so it lives here too */}
                {appliedPromo ? (
                  <div className="flex items-center justify-between rounded-lg border border-success-border bg-success-bg px-3 py-2">
                    <div>
                      <p className="text-xs font-semibold text-success-fg">{appliedPromo.promoName}</p>
                      <p className="text-xs text-success-fg">
                        {t('pos.sales.promo.saved').replace('{amount}', formatCurrency(appliedPromo.discountAmount))}
                      </p>
                    </div>
                    <button
                      onClick={handleRemovePromo}
                      aria-label={t('pos.sales.promo.remove')}
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-success-fg hover:text-danger"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                      placeholder={t('pos.sales.promo.label')}
                      aria-label={t('pos.sales.promo.label')}
                      className="h-11 min-w-0 flex-1 border border-border bg-white px-3 text-sm focus:border-primary focus:outline-none"
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      className="!min-h-11"
                      onClick={handleApplyPromo}
                      disabled={!promoCode || validatePromoMutation.isPending}
                    >
                      {validatePromoMutation.isPending ? '...' : t('pos.sales.promo.apply')}
                    </Button>
                  </div>
                )}
                <button
                  onClick={() => setIsDiscountOpen(true)}
                  className="flex min-h-11 w-full items-center justify-between rounded-lg border border-border px-3 text-sm text-fg"
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <BadgePercent className="h-4 w-4" /> {t('discount.total.button')}
                  </span>
                  <span className={discountProblem ? 'text-xs text-danger' : 'text-xs text-primary'}>
                    {manualDiscount
                      ? discountProblem
                        ? t('discount.total.tooLarge')
                        : `-${formatCurrency(manualDiscount.amount)} · ${t(`discount.reason.${manualDiscount.reason}`)}`
                      : ''}
                  </span>
                </button>
                <div className="flex justify-between items-center">
                  <span className="text-base font-bold text-fg">Total</span>
                  <span className="text-xl font-bold tabular-nums text-primary">{formatCurrency(cartTotal)}</span>
                </div>
                <Button
                  variant="primary"
                  size="xl"
                  fullWidth
                  onClick={() => {
                    setIsCartOpen(false)
                    handleCompleteSale()
                  }}
                  disabled={checkoutDisabled}
                >
                  {checkoutLabel}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Modals ── */}
      <Modal
        isOpen={showUpgradeModal}
        onClose={() => setShowUpgradeModal(false)}
        title={t('pos.limit.title')}
        size="sm"
        footer={
          <ModalFooter>
            <Button variant="outline" onClick={() => setShowUpgradeModal(false)}>
              {t('common.close')}
            </Button>
            <a
              href={`https://wa.me/${SUPPORT_WHATSAPP_NUMBER}?text=${encodeURIComponent(t('pos.limit.waText'))}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover"
            >
              <MessageCircle className="h-4 w-4" aria-hidden /> {t('pos.limit.upgrade')}
            </a>
          </ModalFooter>
        }
      >
        <div className="flex gap-3">
          <Ban className="h-6 w-6 shrink-0 text-danger" aria-hidden />
          <p className="text-sm text-muted">{t('pos.limit.body')}</p>
        </div>
      </Modal>

      {isShiftModalOpen && selectedOutletId && (
        <OpenShiftModal
          outletId={selectedOutletId}
          outletName={selectedOutlet?.name}
          onClose={() => setIsShiftModalOpen(false)}
        />
      )}

      {receiptData && (
        <PrintPreviewModal
          isOpen={isPrintModalOpen}
          onClose={() => setIsPrintModalOpen(false)}
          receiptData={receiptData}
          saleId={receiptSaleId}
          notSent={receiptNotSent}
        />
      )}

      {priceEditId &&
        (() => {
          const item = cart.find((i) => i.productId === priceEditId)
          if (!item) return null
          return (
            <PriceOverrideModal
              itemName={item.productName}
              listPrice={item.listPrice ?? item.unitPrice}
              currentPrice={item.unitPrice}
              current={{ reason: item.discountReason, note: item.discountNote }}
              onSave={(change) => handleChangePrice(item.productId, change)}
              onClose={() => setPriceEditId(null)}
            />
          )
        })()}

      {isDiscountOpen && (
        <ManualDiscountModal
          due={cartSubtotal - discountAmount}
          current={manualDiscount}
          onSave={(d) => {
            setManualDiscount(d)
            setIsDiscountOpen(false)
          }}
          onClose={() => setIsDiscountOpen(false)}
        />
      )}
      <StockFillModal
        target={fillTarget}
        offline={isOffline}
        busy={fillBusy}
        error={fillError}
        stockPageHref={canOpenRoute(userProfile?.role, '/warehouse/stock') ? '/warehouse/stock' : null}
        onClose={() => setFillTarget(null)}
        onSubmit={(quantity, note) => void fillStock(quantity, note)}
      />
      {isScannerOpen && <BarcodeScanner onScan={handleBarcodeScan} onClose={() => setIsScannerOpen(false)} />}
      {unknownCode && (
        <AssignBarcodeModal
          code={unknownCode}
          products={products.map((p) => ({
            id: p.id,
            name: p.name,
            sku: p.sku,
            barcode: p.barcode,
            category: p.category,
            itemType: p.item_type,
          }))}
          onAssigned={onBarcodeAssigned}
          onClose={() => setUnknownCode(null)}
        />
      )}
      <PaymentModal
        isOpen={isPaymentModalOpen}
        // Closing keeps the sale's number: paying this cart again is the same sale (see saleAttempt.ts).
        onClose={() => setIsPaymentModalOpen(false)}
        transactionId={saleAttempt?.number ?? ''}
        carriedOver={attemptCarriedOver}
        onAttemptChange={handleAttemptChange}
        onAbandonPending={handleAbandonPending}
        onSwitchOffline={() => {
          setIsPaymentModalOpen(false)
          setIsOfflinePayOpen(true)
        }}
        outletId={selectedOutletId}
        shiftId={activeShift?.id ?? ''}
        deviceId={activeShift?.device_id ?? undefined}
        amount={cartTotal}
        items={cart.map((item) => ({
          productId: item.productId,
          productName: item.productName,
          productSku: item.productSku,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          priceOverride: priceOverrideOf(item),
        }))}
        discountAmount={discountAmount}
        promotionCode={appliedPromo?.promoCode}
        manualDiscount={manualDiscount}
        customerId={member?.id}
        notes={appliedPromo ? `Promo applied: ${appliedPromo.promoName}` : undefined}
        customerName={selectedOutlet?.name}
        onSuccess={handlePaymentSuccess}
      />
      {isOfflinePayOpen && (
        <OfflineCashPaymentModal
          amount={cartTotal}
          onConfirm={(cashGiven) => void handleOfflineCash(cashGiven)}
          onClose={() => setIsOfflinePayOpen(false)}
        />
      )}
    </div>
  )
}

function getUserName(): string {
  if (typeof window !== 'undefined') {
    const user = localStorage.getItem('user')
    if (user) {
      try {
        return JSON.parse(user).name || 'Cashier'
      } catch {
        return 'Cashier'
      }
    }
  }
  return 'Cashier'
}

function getUserId(): string {
  if (typeof window !== 'undefined') {
    const user = localStorage.getItem('user')
    if (user) {
      try {
        return JSON.parse(user).id || 'anonymous'
      } catch {
        return 'anonymous'
      }
    }
  }
  return 'anonymous'
}
