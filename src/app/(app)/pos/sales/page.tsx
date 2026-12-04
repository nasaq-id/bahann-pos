'use client'

import { useState, useRef, useEffect } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { trpc } from '@/lib/trpc/client'
import { PrintPreviewModal } from '@/components/print/PrintPreviewModal'
import { PrintReceipt, ReceiptData } from '@/components/print/PrintReceipt'
import { BarcodeScanner } from '@/components/barcode/BarcodeScanner'
import { PaymentModal } from '@/components/payment'
import type { PaidTransaction } from '@/components/payment/PaymentModal'
import { printHtmlDocument } from '@/lib/print/printHtmlDocument'
import { formatCurrency, generateTransactionId } from '@/lib/utils'
import { offlineDb } from '@/lib/offline/database'
import { readPosCache, writePosCache } from '@/lib/offline/posCache'
import { useOffline } from '@/hooks/useOffline'
import { AlertTriangle, BadgePercent, Ban, ClipboardList, IdCard, CloudOff, CreditCard, Eye, Flame, PauseCircle, LayoutGrid, List, MessageCircle, Minus, Package, Pencil, Plus, Printer, RefreshCw, ScanLine, Search, ShoppingCart, Store, Trash2, X } from 'lucide-react'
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

/** Product cards drawn at once; the rest are reached by searching or scanning. */
// The product list shows a page of this many at a time; search and scan still cover the whole catalogue.
const PRODUCTS_PER_PAGE = 60

const getCategoryGradient = (category?: string | null) => {
  const gradients = [
    'from-emerald-500/20 to-teal-500/20 text-emerald-800 dark:text-emerald-300 border-emerald-200/50',
    'from-amber-500/20 to-orange-500/20 text-amber-800 dark:text-amber-300 border-amber-200/50',
    'from-indigo-500/20 to-blue-500/20 text-indigo-800 dark:text-indigo-300 border-indigo-200/50',
    'from-rose-500/20 to-pink-500/20 text-rose-800 dark:text-rose-300 border-rose-200/50',
    'from-purple-500/20 to-violet-500/20 text-purple-800 dark:text-purple-300 border-purple-200/50',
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
  try { return JSON.parse(localStorage.getItem(heldKey(outletId)) ?? '[]') as HeldCart[] } catch { return [] }
}
function writeHeld(outletId: string, carts: HeldCart[]) {
  try { localStorage.setItem(heldKey(outletId), JSON.stringify(carts)) } catch { /* storage full or blocked */ }
}

/** A sale's time in WIB: "14:05" today, "29/11 14:05" on another day. */
function shortTime(iso: string): string {
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', ...o }).format(new Date(iso))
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
        try { return JSON.parse(saved) } catch { /* ignore */ }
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
  } | null>(null)

  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false)
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null)
  // The paid sale's id on the server, to send its receipt by WhatsApp from the receipt; null for a sale taken offline.
  const [receiptSaleId, setReceiptSaleId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [showSuccess, setShowSuccess] = useState(false)
  // The line a scan or click just added, highlighted in the cart so the cashier sees what went in.
  const [lastAddedId, setLastAddedId] = useState<string | null>(null)
  const [showUpgradeModal, setShowUpgradeModal] = useState(false)
  const [isPromoExpanded, setIsPromoExpanded] = useState(false)
  const [isScannerOpen, setIsScannerOpen] = useState(false)
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false)
  const [pendingTransactionId, setPendingTransactionId] = useState<string>('')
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
    return () => { if (cartDebounceRef.current) clearTimeout(cartDebounceRef.current) }
  }, [cart])

  // Persist outlet selection to localStorage
  useEffect(() => {
    if (selectedOutletId) {
      localStorage.setItem('lakupos-outlet', selectedOutletId)
    } else {
      localStorage.removeItem('lakupos-outlet')
    }
  }, [selectedOutletId])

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
    readPosCache<Products>('products').then((value) => { if (value) setCachedProducts(value) })
    readPosCache<Outlets>('outlets').then((value) => { if (value) setCachedOutlets(value) })
  }, [])
  useEffect(() => {
    if (productsResponse?.products) void writePosCache('products', productsResponse.products)
  }, [productsResponse])
  useEffect(() => {
    if (outletsResponse?.outlets) void writePosCache('outlets', outletsResponse.outlets)
  }, [outletsResponse])
  const { data: userProfile } = trpc.auth.getProfile.useQuery()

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
    { enabled: !!selectedOutletId }
  )
  const [cachedInventoryList, setCachedInventoryList] = useState<CachedInventoryItem[]>([])

  useEffect(() => {
    setCachedInventoryList([])
    if (!selectedOutletId) return
    let current = true
    readPosCache<CachedInventoryItem[]>(`inventory:${selectedOutletId}`).then((value) => {
      if (current && value) setCachedInventoryList(value)
    })
    return () => { current = false }
  }, [selectedOutletId])

  useEffect(() => {
    if (!selectedOutletId || !inventoryList) return
    void writePosCache(`inventory:${selectedOutletId}`, inventoryList)
    setCachedInventoryList(inventoryList as CachedInventoryItem[])
  }, [inventoryList, selectedOutletId])

  const { data: recentTransactions, refetch: refetchTransactions } = trpc.dashboard.getRecentTransactions.useQuery({ limit: 5 })

  const validatePromoMutation = trpc.promotions.validate.useMutation()

  const { data: planUsage, refetch: refetchPlanUsage } = trpc.transactions.getPlanUsage.useQuery(
    { outletId: selectedOutletId },
    { enabled: !!selectedOutletId }
  )
  const { data: activeShift, isFetched: shiftChecked } = trpc.shifts.getActive.useQuery(
    { outletId: selectedOutletId },
    { enabled: !!selectedOutletId && !isOffline }
  )

  const selectedOutlet = outlets?.find(o => o.id === selectedOutletId)
  const effectiveInventoryList = inventoryList ?? cachedInventoryList

  const filteredOutlets = outlets?.filter(o => {
    const q = outletSearch.toLowerCase()
    return o.name.toLowerCase().includes(q) || (o.address || '').toLowerCase().includes(q)
  }) || []

  const filteredProducts = products?.filter(p => {
    const q = productSearch.toLowerCase()
    const matchesSearch = p.name.toLowerCase().includes(q)
      || p.sku.toLowerCase().includes(q)
      || (p.barcode && p.barcode.toLowerCase().includes(q))
    const matchesCategory = !selectedCategory || p.category === selectedCategory
    return matchesSearch && matchesCategory
  }) || []

  // Get unique categories from products
  const categories = [...new Set(products?.map(p => p.category).filter((c): c is string => !!c))].sort()

  const findByCode = (code: string) => {
    const trimmed = code.trim()
    return products?.find(p => p.barcode && p.barcode === trimmed)
      ?? products?.find(p => p.sku === trimmed.toUpperCase())
  }

  type Product = NonNullable<typeof products>[number]
  const stockOf = (productId: string) => effectiveInventoryList?.find(p => p.id === productId)?.currentStock
  const isUntracked = (product: Product) => product.stock_behavior === 'UNTRACKED' || product.stock_behavior === 'CONSUMED'
  const soldOut = (product: Product) => !isUntracked(product) && stockOf(product.id) === 0

  // What can be sold first; out-of-stock items last, still listed so the cashier can tell the customer.
  const orderedProducts = [...filteredProducts.filter((p) => !soldOut(p)), ...filteredProducts.filter(soldOut)]
  // A page at a time, back to the first page whenever the search, category or outlet changes.
  const productListKey = `${productSearch}|${selectedCategory}|${selectedOutletId}`
  const productPageCount = Math.max(1, Math.ceil(orderedProducts.length / PRODUCTS_PER_PAGE))
  const productPage = productPageState.key === productListKey ? Math.min(productPageState.page, productPageCount) : 1
  const visibleProducts = orderedProducts.slice((productPage - 1) * PRODUCTS_PER_PAGE, productPage * PRODUCTS_PER_PAGE)
  const goToProductPage = (page: number) => {
    setProductPageState({ key: productListKey, page })
    productListRef.current?.scrollTo({ top: 0 })
  }

  const memberRow = (dark: boolean) => canUseWorkshop && (
    <div className={`flex items-center justify-between gap-2 text-xs ${dark ? 'text-white/85' : 'text-[#5F675F]'}`} data-testid="sale-member">
      <span className="shrink-0">{t('pos.member.customer')}</span>
      {member ? (
        <span className={`inline-flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold ${dark ? 'bg-white/15 text-white' : 'bg-[#E8F3F0] text-[#0B4E48]'}`}>
          <IdCard className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{member.name}{member.memberCode ? ` · ${member.memberCode}` : ''}</span>
          <button onClick={() => setMember(null)} aria-label={t('pos.member.clear')} className="shrink-0 opacity-80 hover:opacity-100"><X className="h-3.5 w-3.5" /></button>
        </span>
      ) : (
        <button onClick={() => { setMemberQuery(''); setIsMemberOpen(true) }} disabled={isOffline}
          title={isOffline ? t('pos.member.needsOnline') : undefined}
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-semibold transition-colors disabled:opacity-50 ${dark ? 'border-white/20 text-white hover:bg-white/10' : 'border-[#0F5F56]/30 text-[#0B4E48] hover:bg-[#E8F3F0]'}`}>
          <IdCard className="h-3.5 w-3.5" /> {t('pos.member.pick')}
        </button>
      )}
    </div>
  )

  // Held carts of this outlet, read when the outlet is chosen.
  useEffect(() => {
    setHeldCarts(selectedOutletId ? readHeld(selectedOutletId) : [])
  }, [selectedOutletId])
  const saveHeld = (carts: HeldCart[]) => { setHeldCarts(carts); if (selectedOutletId) writeHeld(selectedOutletId, carts) }
  /** Puts the current cart aside; false when nothing was held (empty cart, or the list is full). */
  const holdCart = (list: HeldCart[] = heldCarts): HeldCart[] | null => {
    if (cart.length === 0 || !selectedOutletId) return null
    if (list.length >= HELD_LIMIT) { setError(t('pos.hold.full').replace('{n}', String(HELD_LIMIT))); return null }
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
    setCart([]); setAppliedPromo(null); setPromoCode(''); setManualDiscount(null); setMember(null)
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
    setCart(held.items); setManualDiscount(held.manualDiscount); setMember(held.member ?? null); setAppliedPromo(null); setPromoCode('')
    setIsHeldOpen(false)
  }
  const dropHeld = (held: HeldCart) => {
    if (!window.confirm(t('pos.hold.dropConfirm').replace('{label}', held.label))) return
    saveHeld(heldCarts.filter((h) => h.id !== held.id))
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
  const inCartQty = new Map(cart.map(item => [item.productId, item.quantity]))

  /** One more of a product in the cart: a tap on the product, a scan, or Enter in the search all land here. */
  const addProduct = (product: Product) => {
    const inCart = inCartQty.get(product.id) ?? 0
    const stock = stockOf(product.id)
    if (!isUntracked(product) && selectedOutletId && stock !== undefined && stock < inCart + 1) {
      setError(`Stok ${product.name} tidak cukup! Hanya ${stock} unit tersedia`)
      setTimeout(() => setError(''), 3000)
      return
    }
    const unitPrice = product.price || 0
    setCart(current => current.some(item => item.productId === product.id)
      ? current.map(item => item.productId === product.id
        ? { ...item, quantity: item.quantity + 1, total: (item.quantity + 1) * item.unitPrice }
        : item)
      : [...current, { productId: product.id, productName: product.name, productSku: product.sku, quantity: 1, unitPrice, total: unitPrice, listPrice: unitPrice }])
    setLastAddedId(product.id)
    setError('')
  }

  /** One less; the last one takes the line out of the cart. */
  const removeOne = (productId: string) => {
    setCart(current => current.flatMap(item => item.productId !== productId ? [item]
      : item.quantity > 1 ? [{ ...item, quantity: item.quantity - 1, total: (item.quantity - 1) * item.unitPrice }] : []))
  }

  const handleBarcodeScan = (barcode: string) => {
    setIsScannerOpen(false)
    const product = findByCode(barcode)
    if (!product) {
      setError(`Produk dengan barcode ${barcode.trim()} tidak ditemukan`)
      setTimeout(() => setError(''), 3000)
      return
    }
    addProduct(product)
  }

  // A scan with no text field focused (the USB scanner types like a keyboard).
  useBarcodeWedge(handleBarcodeScan, !!selectedOutletId && !isPaymentModalOpen && !isShiftModalOpen)

  /**
   * Enter in the product search: a scanned or typed barcode/SKU goes straight into the cart, and so does the only
   * product left by a search.
   */
  const handleSearchEnter = () => {
    const code = productSearch.trim()
    if (!code) return
    if (findByCode(code) || /^\d{8,}$/.test(code)) { handleBarcodeScan(code); setProductSearch('') }
    else if (filteredProducts.length === 1) { addProduct(filteredProducts[0]); setProductSearch('') }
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

  const handleRemoveFromCart = (productId: string) => setCart(cart.filter(item => item.productId !== productId))

  const handleUpdateQuantity = (productId: string, newQuantity: number) => {
    if (newQuantity <= 0) return
    setCart(cart.map(item => item.productId === productId
      ? { ...item, quantity: newQuantity, total: newQuantity * item.unitPrice }
      : item
    ))
  }

  const handleChangePrice = (productId: string, change: PriceChange) => {
    setCart(cart.map(item => item.productId === productId
      ? {
          ...item,
          unitPrice: change.unitPrice,
          total: item.quantity * change.unitPrice,
          discountReason: change.justification?.reason,
          discountNote: change.justification?.note ?? null,
        }
      : item
    ))
    setPriceEditId(null)
  }

  const cartSubtotal = cart.reduce((sum, item) => sum + item.total, 0)
  // Promo discount; the cashier's manual discount comes on top of it.
  const discountAmount = appliedPromo?.discountAmount || 0
  const manualCut = manualDiscount?.amount ?? 0
  const totalDiscount = discountAmount + manualCut
  const cartTotal = cartSubtotal - totalDiscount
  const discountProblem = manualCut > 0 && manualCut > cartSubtotal - discountAmount
  const cartItemCount = cart.reduce((sum, item) => sum + item.quantity, 0)
  // No open shift: the checkout buttons open the shift form instead of staying disabled.
  const needsShift = !!selectedOutletId && !isOffline && shiftChecked && !activeShift
  const checkoutDisabled = !needsShift && (isPaymentModalOpen || cart.length === 0 || !selectedOutletId || (!isOffline && !activeShift) || discountProblem)
  const checkoutLabel = !selectedOutletId
    ? 'Pilih outlet'
    : (!isOffline && !activeShift)
      ? t('shift.open.button')
      : isPaymentModalOpen
        ? 'Memproses...'
        : cart.length === 0
          ? 'Keranjang kosong'
          : `Bayar ${formatCurrency(cartTotal)}`
  const surfaceClass = 'glass-surface rounded-xl border border-neutral-200 bg-white shadow-[0_1px_0_rgba(28,25,23,0.04)]'

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent) => {
      if (e.key === 'F2') { e.preventDefault(); productSelectRef.current?.focus() }
      if (e.key === 'F8') { e.preventDefault(); if (!checkoutDisabled) handleCompleteSale() }
      if (e.key === 'Escape') setError('')
    }
    window.addEventListener('keydown', handleKeyPress)
    return () => window.removeEventListener('keydown', handleKeyPress)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkoutDisabled])

  const handleApplyPromo = async () => {
    if (!promoCode) { setError('Masukkan kode promo'); return }
    try {
      const result = await validatePromoMutation.mutateAsync({
        code: promoCode,
        cartTotal: cartSubtotal,
        items: cart.map(item => ({ productId: item.productId, quantity: item.quantity, unitPrice: item.unitPrice })),
      })
      setAppliedPromo(result)
      setError('')
    } catch (err: unknown) {
      setError(friendlyError(err, 'Kode promo tidak valid'))
      setAppliedPromo(null)
    }
  }

  const handleRemovePromo = () => { setAppliedPromo(null); setPromoCode('') }

  const handleCompleteSale = async () => {
    setError('')
    setShowSuccess(false)
    if (needsShift) { setIsShiftModalOpen(true); return }
    if (cart.length === 0) { setError('Keranjang kosong. Silakan tambahkan item ke keranjang.'); return }
    if (!selectedOutletId) { setError('Silakan pilih outlet'); return }
    if (!isOffline && !activeShift) { setError('Shift kasir belum aktif. Buka shift sebelum checkout.'); return }
    const transactionId = generateTransactionId()
    setPendingTransactionId(transactionId)
    if (isOffline) {
      await handlePaymentSuccess('offline-cash', 'cash', { id: transactionId, number: transactionId, amountPaid: cartTotal, change: 0 })
      return
    }
    setIsPaymentModalOpen(true)
  }

  const handlePaymentSuccess = async (
    paymentId: string,
    paymentMethod: string,
    transaction?: PaidTransaction,
  ) => {
    try {
      setIsPaymentModalOpen(false)
      const mapToBackendPaymentMethod = (method: string): 'cash' | 'card' | 'transfer' | 'ewallet' => {
        const mapping: Record<string, 'cash' | 'card' | 'transfer' | 'ewallet'> = {
          'cash': 'cash', 'qris': 'transfer', 'bank_transfer': 'transfer',
          'debit': 'card', 'credit': 'card', 'ewallet': 'ewallet'
        }
        return mapping[method] || 'cash'
      }

      const stableTransactionId = transaction?.number || pendingTransactionId || generateTransactionId()

      const transactionPayload = {
        transactionId: stableTransactionId,
        outletId: selectedOutletId,
        items: cart.map(item => ({
          productId: item.productId, productName: item.productName, productSku: item.productSku,
          quantity: item.quantity, unitPrice: item.unitPrice, priceOverride: priceOverrideOf(item),
        })),
        paymentMethod: mapToBackendPaymentMethod(paymentMethod),
        amountPaid: cartTotal,
        discountAmount,
        notes: appliedPromo ? `Promo applied: ${appliedPromo.promoName} | Payment ID: ${paymentId}` : `Payment ID: ${paymentId}`,
      }

      let result: { transactionId: string; transaction: { id: string } }

      if (isOffline) {
        await offlineDb.transactions.add({
          transactionId: stableTransactionId,
          outletId: selectedOutletId,
          userId: getUserId(),
          shiftId: activeShift?.id,
          items: cart.map(item => ({
            productId: item.productId,
            productName: item.productName,
            productSku: item.productSku,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            total: item.total,
            ...(priceOverrideOf(item) ? { listPrice: item.listPrice, discountReason: item.discountReason, discountNote: item.discountNote ?? null } : {}),
          })),
          subtotal: cartSubtotal,
          discount: totalDiscount,
          manualDiscount,
          customerId: member?.id ?? null,
          total: cartTotal,
          paymentMethod: transactionPayload.paymentMethod,
          amountPaid: cartTotal,
          change: 0,
          notes: transactionPayload.notes,
          promotionId: appliedPromo?.promoId,
          promotionName: appliedPromo?.promoName,
          timestamp: Date.now(),
          synced: 0,
          syncAttempts: 0,
        })

        window.dispatchEvent(new CustomEvent('offline-queue-updated'))
        result = { transactionId: stableTransactionId, transaction: { id: stableTransactionId } }
      } else {
        // The checkout already recorded the promotion with the sale.
        result = {
          transactionId: stableTransactionId,
          transaction: { id: transaction?.id ?? stableTransactionId },
        }
      }
      const now = new Date()
      const receipt: ReceiptData = {
        transactionId: result.transactionId,
        date: now.toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }),
        time: now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        cashier: getUserName(),
        outlet: {
          name: selectedOutlet?.name || 'Laku POS',
          address: selectedOutlet?.address || '',
          phone: userProfile?.whatsappNumber || '',
          email: userProfile?.email || '',
        },
        items: cart.map(item => ({ name: item.productName, sku: item.productSku, quantity: item.quantity, unitPrice: item.unitPrice, total: item.total, listPrice: item.listPrice })),
        subtotal: cartSubtotal, tax: 0, discount: totalDiscount, total: cartTotal,
        payment: { method: paymentMethod, amount: transaction?.amountPaid ?? cartTotal, change: transaction?.change ?? 0 },
        notes: appliedPromo ? `Promo: ${appliedPromo.promoName} • Terima kasih telah berbelanja di ${selectedOutlet?.name || 'Laku POS'}!` : `Terima kasih telah berbelanja di ${selectedOutlet?.name || 'Laku POS'}`,
      }
      setReceiptData(receipt)
      setReceiptSaleId(!isOffline && transaction?.id && transaction.id !== stableTransactionId ? transaction.id : null)
      setIsPrintModalOpen(true)
      setShowSuccess(true)
      refetchTransactions()
      setCart([])
      setPromoCode('')
      setAppliedPromo(null)
      setManualDiscount(null)
      setMember(null)
      setPendingTransactionId('')
      refetchPlanUsage()
      setTimeout(() => setShowSuccess(false), 3000)
    } catch (err: unknown) {
      const message = friendlyError(err, 'Gagal mencatat penjualan')
      if (message.includes('PLAN_LIMIT_REACHED')) setShowUpgradeModal(true)
      else setError(message)
    }
  }

  return (
    <div className="flex flex-col rounded-xl border border-white/70 bg-white/25 shadow-[0_20px_45px_-35px_rgba(28,25,23,0.45)] md:h-[calc(100vh-4rem)] md:overflow-hidden">

      {/* ── Mobile error/success banner ── */}
      {isOffline && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-800">
          <CloudOff className="h-3.5 w-3.5" />
          Mode offline aktif. Transaksi aman dan akan dikirim saat koneksi kembali.
        </div>
      )}
      {!isOffline && syncStatus === 'syncing' && pendingTransactions > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs font-semibold text-sky-800">
          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          Menyinkronkan {pendingTransactions} transaksi offline...
        </div>
      )}
      {(error || showSuccess) && (
        <div className={`shrink-0 px-4 py-2 text-xs font-semibold ${error ? 'border-b border-red-200 bg-red-50 text-red-700' : 'border-b border-emerald-200 bg-emerald-50 text-emerald-700'}`}>
          {error ? error : 'Transaksi berhasil dicatat.'}
        </div>
      )}

      {/* ── Main Content ── */}
      <div className="flex flex-1 flex-col gap-4 p-3 md:flex-row md:overflow-hidden md:p-4">

        {/* Left: Outlet picker + Product picker */}
        <div className="flex flex-col gap-3 flex-1 min-w-0 md:overflow-hidden">

          {/* The outlet being served and the shift, in one bar: no stacked coloured boxes. */}
          {selectedOutlet ? (
            <div className={`${surfaceClass} flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3`}>
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#0F5F56]/10 text-[#0F5F56] ring-4 ring-[#0F5F56]/[0.08]">
                <Store className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-[#17201D]">{selectedOutlet.name}</p>
                {selectedOutlet.address && <p className="truncate text-xs text-[#5F675F]">{selectedOutlet.address}</p>}
              </div>
              <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:shrink-0">
                {/* Moved here from a second title block under the top bar, which repeated the page title. */}
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${isOffline ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
                  {isOffline ? <CloudOff className="h-3.5 w-3.5" /> : <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />}
                  {isOffline ? t('pos.status.offline') : t('pos.status.online')}
                </span>
                {heldCarts.length > 0 && (
                  <button type="button" onClick={() => setIsHeldOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#0F5F56]/30 bg-[#E8F3F0] px-2.5 py-1 text-xs font-semibold text-[#0B4E48] hover:bg-[#dcede8]">
                    <ClipboardList className="h-3.5 w-3.5" /> {t('pos.hold.list').replace('{n}', String(heldCarts.length))}
                  </button>
                )}
                {pendingTransactions > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
                    <RefreshCw className="h-3.5 w-3.5" /> {t('pos.status.pending').replace('{n}', String(pendingTransactions))}
                  </span>
                )}
                {planUsage && planUsage.limit !== null && !planUsage.isAtLimit && planUsage.count >= 80 && (
                  <button onClick={() => setShowUpgradeModal(true)} title={t('pos.status.quota')}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
                    <AlertTriangle className="h-3.5 w-3.5" />{planUsage.count}/{planUsage.limit}
                  </button>
                )}
                {!isOffline && shiftChecked && (activeShift ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />{t('pos.shift.open')}
                  </span>
                ) : (
                  <span title={t('shift.banner')} className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />{t('pos.shift.closed')}
                  </span>
                ))}
                {/* From md the checkout card's big button opens the shift; phones hide that card, so they keep this one. */}
                {needsShift && <Button size="sm" onClick={() => setIsShiftModalOpen(true)} className="md:hidden">{t('shift.open.button')}</Button>}
                {isKasirLocked ? (
                  <span className="text-xs font-medium text-[#5F675F]">{t('pos.outlet.locked')}</span>
                ) : (
                  <button onClick={() => setSelectedOutletId('')}
                    className="ml-auto rounded-lg border border-[#E4E6E7] bg-white px-3 py-1.5 text-xs font-semibold text-[#2F3A35] transition-colors hover:bg-[#F4F5F5]">
                    {t('pos.outlet.change')}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className={`${surfaceClass} shrink-0 p-3.5 space-y-3`}>
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-neutral-500">Mulai Transaksi</p>
                <p className="mt-1 text-sm font-semibold text-neutral-900">Pilih outlet yang sedang melayani</p>
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                <input type="text" value={outletSearch} onChange={(e) => setOutletSearch(e.target.value)} placeholder="Cari outlet..." className="w-full rounded-lg border border-neutral-200 bg-[#F8F9F9] py-3 pl-10 pr-4 text-sm text-neutral-900 focus:border-emerald-500 focus:outline-none" />
              </div>
              <div className="max-h-32 overflow-y-auto divide-y divide-neutral-100 rounded-xl border border-neutral-200 bg-[#F8F9F9]">
                {showOutletsLoading ? (
                  <div className="py-4 text-center text-sm text-neutral-400">Memuat...</div>
                ) : filteredOutlets.map(outlet => (
                  <button key={outlet.id} onClick={() => { setSelectedOutletId(outlet.id); setOutletSearch('') }} className="w-full flex items-center justify-between px-3 py-3 hover:bg-emerald-50 text-left transition-colors">
                    <div>
                      <p className="text-sm font-semibold text-neutral-900">{outlet.name}</p>
                      {outlet.address && <p className="text-xs text-neutral-500">{outlet.address}</p>}
                    </div>
                    <span className="text-neutral-300 text-sm ml-2">›</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Product picker: search, categories, then the products; a tap adds one to the cart */}
          <div className={`${surfaceClass} flex flex-col overflow-hidden md:flex-1 md:min-h-0`}>
            <div className="flex shrink-0 flex-col gap-2.5 border-b border-neutral-200 p-3">
              {!selectedOutletId && (
                <p className="flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> Pilih outlet terlebih dahulu
                </p>
              )}
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" />
                  <input ref={productSelectRef} type="text" value={productSearch} onChange={(e) => setProductSearch(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleSearchEnter() } }}
                    placeholder="Cari produk" disabled={!selectedOutletId} aria-label="Cari produk"
                    className="w-full border border-neutral-200 bg-[#F8F9F9] py-2.5 pl-10 pr-9 text-sm text-neutral-900 focus:border-[#0F5F56] focus:bg-white focus:outline-none disabled:opacity-50" />
                  {productSearch && (
                    <button onClick={() => setProductSearch('')} aria-label="Hapus pencarian"
                      className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center text-neutral-500 hover:bg-neutral-200 hover:text-neutral-700">
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <button onClick={() => setIsScannerOpen(true)} disabled={!selectedOutletId} aria-label="Scan dengan kamera" title="Scan dengan kamera"
                  className="flex h-10 w-10 shrink-0 items-center justify-center border border-neutral-200 bg-white text-neutral-700 transition-colors hover:border-[#0F5F56]/40 hover:text-[#0F5F56] disabled:opacity-50">
                  <ScanLine className="h-[18px] w-[18px]" />
                </button>
                <div className="flex shrink-0 overflow-hidden rounded-full border border-neutral-200 bg-white p-0.5">
                  {(['list', 'grid'] as const).map((mode) => (
                    <button key={mode} onClick={() => { setViewMode(mode); try { localStorage.setItem('lakupos-view-mode', mode) } catch { /* private mode */ } }}
                      aria-label={mode === 'list' ? 'Tampilan daftar' : 'Tampilan kotak'} aria-pressed={viewMode === mode}
                      className={`flex h-8 w-8 items-center justify-center transition-colors ${viewMode === mode ? 'bg-[#0F5F56] text-white' : 'text-neutral-500 hover:text-neutral-800'}`}>
                      {mode === 'list' ? <List size={16} /> : <LayoutGrid size={16} />}
                    </button>
                  ))}
                </div>
              </div>
              {categories.length > 0 && (
                <div className="-mx-3 flex gap-1.5 overflow-x-auto pb-0.5 pl-3 pr-10 [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)]">
                  {/* The row scrolls sideways; the fading right edge says more categories follow. */}
                  {['', ...categories].map((cat) => (
                    <button key={cat || 'all'} onClick={() => setSelectedCategory(cat)} disabled={!selectedOutletId}
                      className={`shrink-0 whitespace-nowrap border px-3 py-1 text-xs font-semibold transition-colors disabled:opacity-50 ${selectedCategory === cat ? 'border-[#0F5F56] bg-[#0F5F56] text-white' : 'border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300'}`}>
                      {cat || 'Semua'}
                    </button>
                  ))}
                </div>
              )}
              {quickPicks.length > 0 && !productSearch && !selectedCategory && (
                <div className="flex min-w-0 items-center gap-1.5" data-testid="quick-picks">
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-[#9A5B05]">
                    <Flame className="h-3.5 w-3.5" /> {t('pos.quickPicks')}
                  </span>
                  <div className="flex min-w-0 gap-1.5 overflow-x-auto pr-10 [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)]">
                    {quickPicks.map((product) => (
                      <button key={product.id} onClick={() => addProduct(product)} disabled={soldOut(product)} title={product.name}
                        className="max-w-[12rem] shrink-0 truncate border border-[#E9A23B]/40 bg-[#E9A23B]/10 px-3 py-1 text-xs font-semibold text-[#6B3F00] transition-colors hover:bg-[#E9A23B]/20 disabled:opacity-40">
                        {product.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div ref={productListRef} className="max-h-[55dvh] flex-1 overflow-y-auto md:max-h-none">
              {showProductsLoading ? (
                viewMode === 'list' ? <ProductListSkeleton rows={6} /> : <div className="p-3"><ProductGridSkeleton count={8} /></div>
              ) : !selectedOutletId ? (
                <div className="py-10 text-center text-sm text-neutral-500">Pilih outlet untuk melihat produk</div>
              ) : filteredProducts.length === 0 ? (
                <div className="py-10 text-center">
                  <Package className="mx-auto mb-3 h-7 w-7 text-neutral-400" aria-hidden="true" />
                  <p className="mb-1 text-sm font-semibold text-neutral-700">{productSearch ? `"${productSearch}" tidak ditemukan` : 'Tidak ada produk'}</p>
                  <p className="text-xs text-neutral-500">{productSearch ? 'Coba kata kunci lain' : 'Tambahkan produk terlebih dahulu'}</p>
                </div>
              ) : viewMode === 'list' ? (
                <ul className="divide-y divide-neutral-100">
                  {visibleProducts.map((product) => {
                    // Unknown until the outlet's stock has loaded: shown as nothing, never as "Habis".
                    const stock = stockOf(product.id)
                    const untracked = isUntracked(product)
                    const outOfStock = !untracked && stock === 0
                    const qty = inCartQty.get(product.id) ?? 0
                    const typeBadge = product.item_type === 'SERVICE' ? 'Jasa' : product.item_type === 'MENU' ? 'Menu' : product.item_type === 'PACKAGE' ? 'Paket' : null
                    return (
                      <li key={product.id} className={`flex items-center gap-2 px-3 transition-colors ${qty > 0 ? 'bg-[#F1F8F6]' : ''} ${outOfStock ? 'opacity-50' : ''}`}>
                        <button onClick={() => addProduct(product)} disabled={outOfStock}
                          className="btn-tile flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left disabled:cursor-not-allowed">
                          <span className={`hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br text-[11px] font-extrabold sm:flex ${getCategoryGradient(product.category)}`}>{getInitials(product.name)}</span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-neutral-900">{product.name}</span>
                              {typeBadge && <span className="shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">{typeBadge}</span>}
                            </span>
                            <span className="mt-0.5 block truncate text-xs text-neutral-500">
                              {product.sku}
                              {!untracked && stock !== undefined && (
                                <span className={stock === 0 ? 'font-semibold text-red-700' : stock <= 10 ? 'font-semibold text-amber-800' : ''}>
                                  {' · '}{stock === 0 ? 'Habis' : stock <= 10 ? `Sisa ${stock}` : `Stok ${stock}`}
                                </span>
                              )}
                            </span>
                          </span>
                          <span className="shrink-0 text-sm font-bold text-neutral-900 tabular-nums">{formatCurrency(product.price || 0)}</span>
                        </button>
                        {qty > 0 ? (
                          <span className="flex shrink-0 items-center gap-1">
                            <button onClick={() => removeOne(product.id)} aria-label={`Kurangi ${product.name}`}
                              className="flex h-8 w-8 items-center justify-center border border-neutral-300 bg-white text-neutral-700 hover:border-neutral-400"><Minus className="h-3.5 w-3.5" /></button>
                            <span className="w-6 text-center text-sm font-bold text-[#0F5F56] tabular-nums">{qty}</span>
                            <button onClick={() => addProduct(product)} disabled={outOfStock} aria-label={`Tambah ${product.name}`}
                              className="flex h-8 w-8 items-center justify-center bg-[#0F5F56] text-white hover:bg-[#0B4F48] disabled:opacity-50"><Plus className="h-3.5 w-3.5" /></button>
                          </span>
                        ) : (
                          <button onClick={() => addProduct(product)} disabled={outOfStock} aria-label={`Tambah ${product.name}`}
                            className="flex h-8 w-8 shrink-0 items-center justify-center border border-[#0F5F56]/30 bg-white text-[#0F5F56] transition-colors hover:bg-[#0F5F56] hover:text-white disabled:opacity-50">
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
                    const typeBadge = product.item_type === 'SERVICE' ? 'Jasa' : product.item_type === 'MENU' ? 'Menu' : product.item_type === 'PACKAGE' ? 'Paket' : null
                    const imageUrl = product.image_url || (product as { imageUrl?: string }).imageUrl
                    return (
                      <button key={product.id} onClick={() => addProduct(product)} disabled={outOfStock}
                        className={`btn-tile group relative flex flex-col overflow-hidden rounded-xl border text-left transition-all duration-150 ${
                          qty > 0 ? 'border-[#0F5F56] bg-[#F1F8F6] shadow-sm ring-2 ring-[#0F5F56]/15'
                          : outOfStock ? 'cursor-not-allowed border-neutral-200 bg-neutral-50 opacity-50'
                          : 'border-neutral-200 bg-white hover:border-neutral-300 hover:shadow-md active:scale-[0.98]'}`}>
                        <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden bg-neutral-100">
                          {imageUrl ? (
                            <img src={imageUrl} alt={product.name} className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" loading="lazy" />
                          ) : (
                            <div className={`flex h-full w-full items-center justify-center bg-gradient-to-br text-base font-extrabold tracking-wider md:text-lg ${getCategoryGradient(product.category)}`}>{getInitials(product.name)}</div>
                          )}
                          {qty > 0 && (
                            <span className="absolute right-2 top-2 flex h-7 min-w-7 items-center justify-center rounded-full bg-[#0F5F56] px-2 text-xs font-bold text-white shadow-md">×{qty}</span>
                          )}
                          {!untracked && stock !== undefined && stock <= 10 && (
                            <span className={`absolute bottom-1.5 left-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold text-white ${stock === 0 ? 'bg-red-700' : 'bg-amber-700'}`}>{stock === 0 ? 'Habis' : `Sisa ${stock}`}</span>
                          )}
                        </div>
                        <div className="flex flex-1 flex-col justify-between gap-1 p-2.5">
                          <p className="line-clamp-2 text-xs font-semibold leading-snug text-neutral-900 md:text-sm">{product.name}</p>
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-extrabold text-neutral-900 md:text-sm">{formatCurrency(product.price || 0)}</span>
                            {typeBadge && <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">{typeBadge}</span>}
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
                {filteredProducts.length} produk{productSearch && ` untuk "${productSearch}"`} · ketuk untuk menambah ke keranjang
              </div>
            )}
            {selectedOutletId && productPageCount > 1 && (
              <Pager page={productPage} pageSize={PRODUCTS_PER_PAGE} total={orderedProducts.length} onPageChange={goToProductPage} />
            )}
          </div>
        </div>

        {/* Right: Payment + Recent Transactions + Receipt — hidden on mobile (handled by sticky bar + cart drawer) */}
        <div className="hidden md:flex flex-col gap-4 w-[22rem] shrink-0 overflow-hidden">

          {/* Payment card */}
          <div className="glass-panel-dark shrink-0 rounded-xl bg-[#0F5F56] p-4 text-white shadow-[0_20px_45px_-25px_rgba(28,25,23,0.75)]">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.24em] text-white/70">Checkout</p>
                <p className="mt-1 text-sm font-semibold text-white">Ringkasan pembayaran</p>
              </div>
              <button onClick={() => setIsCartOpen(true)} disabled={cart.length === 0}
                className="relative inline-flex items-center gap-1.5 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/20 disabled:opacity-60">
                <ShoppingCart className="h-4 w-4" />
                Keranjang
                {cartItemCount > 0 && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1.5 text-[11px] font-bold text-[#0F5F56]">{cartItemCount}</span>}
              </button>
            </div>

            {/* Cart, one line per item, so every scan shows up next to the total */}
            {cart.length > 0 && (
              <div className="mt-3 max-h-[38vh] overflow-y-auto rounded-xl border border-white/10 bg-white/5 divide-y divide-white/10">
                {cart.map((item) => (
                  <div
                    key={item.productId}
                    ref={item.productId === lastAddedId ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs ${item.productId === lastAddedId ? 'bg-emerald-400/20' : ''}`}
                  >
                    <button
                      onClick={() => setPriceEditId(item.productId)}
                      title={`${item.productSku} · ${formatCurrency(item.unitPrice)} — ${t('discount.line.button')}`}
                      className="min-w-0 flex-1 truncate text-left text-neutral-100 hover:text-white"
                    >
                      {item.productName}
                      {priceOverrideOf(item) && <span className="ml-1 text-amber-300">*</span>}
                    </button>
                    <button onClick={() => handleUpdateQuantity(item.productId, item.quantity - 1)} aria-label={`Kurangi ${item.productName}`} className="h-5 w-5 shrink-0 rounded border border-white/20 leading-none text-white/80 hover:border-emerald-400">−</button>
                    <span className="w-5 shrink-0 text-center font-semibold text-white">{item.quantity}</span>
                    <button onClick={() => handleUpdateQuantity(item.productId, item.quantity + 1)} aria-label={`Tambah ${item.productName}`} className="h-5 w-5 shrink-0 rounded border border-white/20 leading-none text-white/80 hover:border-emerald-400">+</button>
                    <span className="w-[4.75rem] shrink-0 text-right font-semibold text-white">{formatCurrency(item.total)}</span>
                    <button onClick={() => handleRemoveFromCart(item.productId)} aria-label={`Hapus ${item.productName}`} className="shrink-0 px-0.5 text-white/60 hover:text-red-400"><X className="w-3.5 h-3.5" /></button>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-3">{memberRow(true)}</div>

            {/* Total on one line with its label; subtotal and discount share the next line */}
            <div className="mt-3 rounded-xl border border-white/10 bg-white/5 px-4 py-3">
              <div className="flex items-end justify-between gap-3">
                <div className="shrink-0 pb-1">
                  <p className="text-xs text-white/80">Total tagihan</p>
                  <p className="text-xs text-white/70">{cartItemCount} item</p>
                </div>
                <p className="truncate text-3xl font-semibold tracking-tight text-white">
                  {cart.length > 0 ? formatCurrency(cartTotal) : 'Rp 0'}
                </p>
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 border-t border-white/10 pt-2 text-sm text-white/80">
                <span>Subtotal <span className="text-white">{formatCurrency(cartSubtotal)}</span></span>
                <span>
                  Diskon{' '}
                  <span className={totalDiscount > 0 ? 'text-emerald-300' : 'text-white'}>
                    {totalDiscount > 0 ? `- ${formatCurrency(totalDiscount)}` : formatCurrency(0)}
                  </span>
                </span>
              </div>
            </div>
            {cart.length === 0 && (
              <p className="mt-3 rounded-lg border border-dashed border-white/20 px-3 py-2.5 text-sm text-white/85">{t('pos.cart.emptyHint')}</p>
            )}

            {/* Hold the sale / pick a held one up again */}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => holdCart()} disabled={cart.length === 0} data-testid="hold-cart"
                className="inline-flex items-center justify-center gap-1.5 border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/15 disabled:opacity-40">
                <PauseCircle className="h-4 w-4" /> {t('pos.hold.button')}
              </button>
              <button type="button" onClick={() => setIsHeldOpen(true)} disabled={heldCarts.length === 0} data-testid="held-list"
                className="inline-flex items-center justify-center gap-1.5 border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/15 disabled:opacity-40">
                <ClipboardList className="h-4 w-4" /> {t('pos.hold.list').replace('{n}', String(heldCarts.length))}
              </button>
            </div>

            {/* Promo and a discount by hand: only once something is in the cart. */}
            {cart.length > 0 && (<>
            <div className="mt-4">
              <button onClick={() => setIsPromoExpanded(!isPromoExpanded)} className="flex items-center justify-between w-full text-left rounded-lg px-2 -mx-2 py-1 hover:bg-white/5 transition-colors">
                <span className="text-xs font-semibold text-neutral-200">Kode Promo</span>
                <span className="text-white/60 text-xs">{isPromoExpanded ? '▲' : '▼'}</span>
              </button>
              {isPromoExpanded && !appliedPromo && (
                <div className="flex gap-2 mt-2">
                  <Input type="text" placeholder="Kode promo" value={promoCode} onChange={(e) => setPromoCode(e.target.value.toUpperCase())} fullWidth className="!rounded-lg !border-white/15 !bg-white/10 !text-white !placeholder:text-white/50" />
                  <Button variant="outline" size="sm" onClick={handleApplyPromo} disabled={!promoCode || validatePromoMutation.isPending} className="!rounded-lg !border-white/15 !bg-white/10 !text-white hover:!bg-white/15">{validatePromoMutation.isPending ? '...' : 'Pakai'}</Button>
                </div>
              )}
              {appliedPromo && (
                <div className="flex items-center justify-between mt-2 p-2 bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800 rounded-lg">
                  <div>
                    <p className="text-xs text-green-600 dark:text-green-400 font-semibold">{appliedPromo.promoName}</p>
                    <p className="text-xs text-green-700 dark:text-green-300">Hemat {formatCurrency(appliedPromo.discountAmount)}</p>
                  </div>
                  <Button variant="outline" size="sm" onClick={handleRemovePromo} aria-label="Hapus promo"><X className="w-4 h-4" /></Button>
                </div>
              )}
            </div>

            {/* Manual discount */}
            <div className="mt-3">
              <button
                onClick={() => setIsDiscountOpen(true)}
                disabled={cart.length === 0}
                className="flex w-full items-center justify-between rounded-lg px-2 -mx-2 py-1 text-left text-xs font-semibold text-neutral-200 hover:bg-white/5 disabled:opacity-50"
              >
                <span className="inline-flex items-center gap-1.5"><BadgePercent className="h-3.5 w-3.5" /> {t('discount.total.button')}</span>
                {manualDiscount && <span className="text-emerald-300">-{formatCurrency(manualDiscount.amount)}</span>}
              </button>
              {manualDiscount && (
                <p className={`mt-1 text-xs ${discountProblem ? 'text-red-300' : 'text-white/70'}`}>
                  {discountProblem ? t('discount.total.tooLarge') : t(`discount.reason.${manualDiscount.reason}`)}
                </p>
              )}
            </div>
            </>)}

            {/* Summary */}
            {cart.length > 0 && (
              <div className="p-2.5 bg-white/90 dark:bg-gray-700/50 rounded-xl border border-white/40 dark:border-gray-600 space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-500 dark:text-gray-400">Subtotal</span>
                  <span className="font-semibold text-gray-900 dark:text-gray-100">{formatCurrency(cartSubtotal)}</span>
                </div>
                {totalDiscount > 0 && (
                  <div className="flex justify-between text-xs">
                    <span className="text-green-600">Diskon</span>
                    <span className="font-semibold text-green-600">-{formatCurrency(totalDiscount)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold pt-1.5 border-t border-gray-200 dark:border-gray-600">
                  <span className="text-sm text-gray-900 dark:text-gray-100">Total</span>
                  <span className="text-sm text-blue-600 dark:text-blue-400">{formatCurrency(cartTotal)}</span>
                </div>
              </div>
            )}

            {/* The main action of the page: about a fifth bigger than a regular large button */}
            <Button variant="primary" size="lg" fullWidth onClick={handleCompleteSale} disabled={checkoutDisabled} className="mt-4 !min-h-[58px] !border-white !bg-white !text-lg !font-bold !text-[#0F5F56] hover:!bg-white/90">
              <span className="inline-flex items-center gap-2"><CreditCard className="h-5 w-5" />{checkoutLabel}</span>
            </Button>

            <div className="mt-4 space-y-1.5">
              <p className="text-xs font-semibold text-white/70 uppercase tracking-wide">Shortcut</p>
              <div className="flex gap-2 text-xs text-white/80 flex-wrap">
                <span><kbd className="px-1.5 py-0.5 bg-white/10 rounded border border-white/10 text-neutral-200 font-mono">F2</kbd> Cari produk</span>
                <span><kbd className="px-1.5 py-0.5 bg-white/10 rounded border border-white/10 text-neutral-200 font-mono">Enter</kbd> Tambah</span>
                <span><kbd className="px-1.5 py-0.5 bg-white/10 rounded border border-white/10 text-neutral-200 font-mono">F8</kbd> Bayar</span>
                <span><kbd className="px-1.5 py-0.5 bg-white/10 rounded border border-white/10 text-neutral-200 font-mono">Esc</kbd> Batal</span>
              </div>
            </div>
          </div>

          {/* Bottom: Recent Transactions, then Receipt below */}
          <div className="flex flex-col flex-1 overflow-hidden min-h-0 gap-2">

            {/* Recent Transactions */}
            <div className="flex flex-col flex-1 overflow-hidden min-w-0 min-h-0">
              <p className="text-xs font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1.5 shrink-0">Transaksi Terbaru</p>
              <div className="overflow-y-auto flex-1 space-y-1.5">
                {!recentTransactions || recentTransactions.length === 0 ? (
                  <p className="text-xs text-gray-400 dark:text-gray-500 text-center py-4">Belum ada transaksi</p>
                ) : recentTransactions.map((line) => {
                  // A line of a recent sale: its time, and a tap puts the same item in the cart again.
                  const again = products.find((p) => p.sku === line.productSku)
                  return (
                    <button key={line.id} type="button" onClick={() => again && addProduct(again)} disabled={!again || soldOut(again)}
                      title={again ? t('pos.recent.addAgain') : undefined}
                      className="btn-tile glass-tint block w-full rounded-lg border border-white/70 bg-white/55 p-2 text-left transition-colors hover:border-[#0F5F56]/40 hover:bg-white/80 disabled:cursor-default disabled:hover:border-white/70 disabled:hover:bg-white/55 dark:border-gray-700 dark:bg-gray-700/50">
                      <div className="flex items-start justify-between gap-1">
                        <p className="flex-1 truncate text-xs font-semibold text-gray-900 dark:text-gray-100">{line.productName}</p>
                        <p className="shrink-0 text-xs font-bold text-gray-900 dark:text-gray-100">{formatCurrency(line.revenue)}</p>
                      </div>
                      <div className="flex items-center justify-between gap-1 text-xs text-gray-500 dark:text-gray-400">
                        <span className="truncate">{shortTime(line.createdAt)} · {line.quantity}x</span>
                        {again && !soldOut(again) && <Plus className="h-3.5 w-3.5 shrink-0 text-[#0F5F56]" />}
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Receipt panel — appears below recent transactions after a sale */}
            {receiptData && (
              <div className="shrink-0 border-t border-gray-200 dark:border-gray-700 pt-2 space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-gray-500 dark:text-gray-400 uppercase tracking-wide">Struk Terakhir</p>
                  <div className="flex gap-1">
                    <button
                      onClick={handleDirectPrint}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-blue-500 hover:bg-blue-600 text-white text-xs font-semibold rounded-lg transition-colors"
                    >
                      <Printer className="w-3.5 h-3.5" /> Print
                    </button>
                    <button
                      onClick={() => setIsPrintModalOpen(true)}
                      className="px-2 py-1 bg-gray-100 hover:bg-gray-200 text-gray-600 text-xs font-semibold rounded-lg transition-colors"
                      title="Preview struk"
                      aria-label="Preview struk"
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-2 space-y-1 text-xs">
                  {receiptData.items.map((item, i) => (
                    <div key={i} className="flex justify-between gap-2">
                      <span className="text-gray-700 dark:text-gray-300 truncate flex-1">{item.name} ×{item.quantity}</span>
                      <span className="text-gray-900 dark:text-gray-100 font-semibold shrink-0">{formatCurrency(item.total)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between font-bold pt-1 border-t border-dashed border-gray-200 dark:border-gray-600">
                    <span className="text-gray-900 dark:text-gray-100">Total</span>
                    <span className="text-blue-600">{formatCurrency(receiptData.total)}</span>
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
      <div className="glass-bar sticky bottom-0 z-20 md:hidden shrink-0 rounded-b-xl border-t border-white/70 bg-white dark:bg-gray-900 px-3 py-2.5 flex items-center gap-3">
        {receiptData && cart.length === 0 ? (
          /* Post-payment: show print/preview actions */
          <>
            <div className="flex-1 min-w-0">
              <p className="text-xs text-gray-500 dark:text-gray-400">Transaksi berhasil</p>
              <p className="text-sm font-bold text-green-600 dark:text-green-400 leading-tight">{formatCurrency(receiptData.total)}</p>
            </div>
            <button
              onClick={() => setIsPrintModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg font-semibold text-sm transition-colors shrink-0"
            >
              <Eye className="w-4 h-4" /> Preview
            </button>
            <button
              onClick={handleDirectPrint}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold text-sm transition-colors shrink-0"
            >
              <Printer className="w-4 h-4" /> Print
            </button>
          </>
        ) : cart.length > 0 ? (
          <>
            <button onClick={() => setIsCartOpen(true)} aria-label={`Keranjang, ${cartItemCount} item, ${formatCurrency(cartTotal)}`}
              className="btn-tile flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1 py-1 text-left hover:bg-neutral-50">
              <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#0F5F56]/10 text-[#0F5F56]">
                <ShoppingCart className="h-5 w-5" />
                <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#0F5F56] px-1 text-[11px] font-bold text-white">{cartItemCount}</span>
              </span>
              <span className="min-w-0">
                <span className="block text-xs text-neutral-600">Keranjang{totalDiscount > 0 && <span className="ml-1 text-emerald-700">· Diskon -{formatCurrency(totalDiscount)}</span>}</span>
                <span className="block text-base font-bold leading-tight text-neutral-900">{formatCurrency(cartTotal)}</span>
              </span>
            </button>
            <button
              onClick={handleCompleteSale}
              disabled={checkoutDisabled}
              className="shrink-0 bg-[#0F5F56] px-6 py-3 text-base font-bold text-white transition-colors hover:bg-[#0B4F48] disabled:bg-gray-300"
            >
              {!selectedOutletId ? 'Pilih outlet' : checkoutDisabled || needsShift ? checkoutLabel : <span className="inline-flex items-center gap-2"><CreditCard className="h-5 w-5" /> Bayar</span>}
            </button>
          </>
        ) : (
          <p className="text-xs text-gray-400 dark:text-gray-500 text-center w-full py-0.5">Pilih produk untuk memulai transaksi</p>
        )}
      </div>

      {/* ── Cart Drawer ── */}
      {isMemberOpen && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/45 sm:items-center sm:p-4" onClick={(e) => { if (e.target === e.currentTarget) setIsMemberOpen(false) }}>
          <div role="dialog" aria-modal="true" aria-labelledby="member-title" data-testid="member-modal"
            className="flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-w-md sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[#E4E6E7] px-4 py-3">
              <h2 id="member-title" className="text-base font-bold text-[#17201D]">{t('pos.member.title')}</h2>
              <button onClick={() => setIsMemberOpen(false)} aria-label={t('common.close')} className="flex h-9 w-9 items-center justify-center text-[#5F675F] hover:bg-[#F4F5F5]"><X className="h-5 w-5" /></button>
            </div>
            <div className="border-b border-[#E4E6E7] p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5F675F]" />
                <input autoFocus type="text" value={memberQuery} onChange={(e) => setMemberQuery(e.target.value)} placeholder={t('pos.member.search')}
                  aria-label={t('pos.member.search')}
                  className="h-11 w-full border border-[#E4E6E7] bg-white pl-10 pr-4 text-sm text-[#17201D] placeholder:text-[#8A9188] focus:border-[#0F5F56] focus:outline-none focus:ring-2 focus:ring-[#8ECFC2]/35" />
              </div>
            </div>
            <ul className="flex-1 divide-y divide-[#E4E6E7] overflow-y-auto">
              {memberTerm.length < 2 ? (
                <li className="px-4 py-8 text-center text-sm text-[#5F675F]">{t('pos.member.hint')}</li>
              ) : memberSearching && !memberResults ? (
                <li className="px-4 py-8 text-center text-sm text-[#5F675F]">{t('common.loading')}</li>
              ) : (memberResults ?? []).length === 0 ? (
                <li className="px-4 py-8 text-center text-sm text-[#5F675F]">{t('pos.member.none')}</li>
              ) : (memberResults ?? []).map((c) => (
                <li key={c.id}>
                  <button type="button" className="btn-tile flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-[#F4F5F5]"
                    onClick={() => { setMember({ id: c.id, name: c.name, memberCode: c.memberCode ?? null, isMember: !!c.isMember }); setIsMemberOpen(false) }}>
                    <IdCard className="h-5 w-5 shrink-0 text-[#0F5F56]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-[#17201D]">{c.name}</span>
                      <span className="block truncate text-xs text-[#5F675F]">{[c.memberCode, c.phone].filter(Boolean).join(' · ') || '—'}</span>
                    </span>
                    {c.isMember && <span className="shrink-0 rounded-full bg-teal-100 px-2 py-0.5 text-[11px] font-bold text-teal-800">{t('workshop.member')}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {isHeldOpen && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/45 sm:items-center sm:p-4" onClick={(e) => { if (e.target === e.currentTarget) setIsHeldOpen(false) }}>
          <div role="dialog" aria-modal="true" aria-labelledby="held-title" data-testid="held-modal"
            className="flex max-h-[85vh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-w-md sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[#E4E6E7] px-4 py-3">
              <div>
                <h2 id="held-title" className="text-base font-bold text-[#17201D]">{t('pos.hold.title')}</h2>
                <p className="text-xs text-[#5F675F]">{t('pos.hold.subtitle')}</p>
              </div>
              <button onClick={() => setIsHeldOpen(false)} aria-label={t('common.close')} className="flex h-9 w-9 items-center justify-center text-[#5F675F] hover:bg-[#F4F5F5]"><X className="h-5 w-5" /></button>
            </div>
            <ul className="flex-1 divide-y divide-[#E4E6E7] overflow-y-auto">
              {heldCarts.length === 0 && <li className="px-4 py-8 text-center text-sm text-[#5F675F]">{t('pos.hold.empty')}</li>}
              {heldCarts.map((held) => {
                const count = held.items.reduce((n, i) => n + i.quantity, 0)
                const total = held.items.reduce((n, i) => n + i.total, 0) - (held.manualDiscount?.amount ?? 0)
                return (
                  <li key={held.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-[#17201D]">{held.label}</p>
                      <p className="truncate text-xs text-[#5F675F]">{shortTime(held.heldAt)} · {count} item · {held.items.map((i) => i.productName).join(', ')}</p>
                      <p className="text-sm font-bold tabular-nums text-[#17201D]">{formatCurrency(Math.max(0, total))}</p>
                    </div>
                    <div className="flex shrink-0 flex-col gap-1.5">
                      <Button size="sm" onClick={() => resumeHeld(held)}>{t('pos.hold.resume')}</Button>
                      <button onClick={() => dropHeld(held)} className="text-xs font-semibold text-red-700 hover:underline">{t('pos.hold.drop')}</button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </div>
        </div>
      )}

      {isCartOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="absolute inset-0 bg-black/40 cursor-pointer" onClick={() => setIsCartOpen(false)} />
          <div role="dialog" aria-modal="true" aria-label={t('pos.sales.cart')} className="relative w-full max-w-96 bg-white dark:bg-gray-900 shadow-2xl flex flex-col h-full">
            <div className="flex items-center justify-between p-3 border-b border-gray-200 dark:border-gray-700 shrink-0">
              <h2 className="flex items-center gap-2 text-base font-bold text-gray-900 dark:text-gray-100"><ShoppingCart className="w-4 h-4" /> Keranjang</h2>
              <div className="flex items-center gap-2">
                {cart.length > 0 && (
                  <button onClick={() => { holdCart(); setIsCartOpen(false) }} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[#0F5F56] hover:bg-[#E8F3F0]">
                    <PauseCircle className="h-3.5 w-3.5" /> {t('pos.hold.button')}
                  </button>
                )}
                {cart.length > 0 && (
                  <button onClick={() => setCart([])} className="text-xs text-red-500 hover:text-red-700 font-medium px-2 py-1 rounded-lg hover:bg-red-50">Kosongkan</button>
                )}
                <button onClick={() => setIsCartOpen(false)} aria-label={t('common.close')} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg text-gray-500"><X className="w-5 h-5" /></button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {memberRow(false)}
              {cart.length === 0 ? (
                <div className="py-16 text-center">
                  <div className="mx-auto mb-4 flex items-center justify-center">
                    <ShoppingCart className="w-10 h-10 text-gray-400 dark:text-gray-500" />
                  </div>
                  <p className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-1">Keranjang kosong</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">Pilih produk untuk menambah item</p>
                </div>
              ) : cart.map((item) => (
                <div key={item.productId} className="p-3 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                  <div className="flex items-start justify-between mb-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">{item.productName}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{item.productSku} · {formatCurrency(item.unitPrice)}/unit</p>
                      {priceOverrideOf(item) && (
                        <p className="text-xs text-amber-700">
                          {t('discount.line.from').replace('{price}', formatCurrency(item.listPrice!))} · {t(`discount.reason.${item.discountReason}`)}
                          {item.discountNote ? ` — ${item.discountNote}` : ''}
                        </p>
                      )}
                    </div>
                    <button
                      onClick={() => setPriceEditId(item.productId)}
                      aria-label={`${t('discount.line.button')} ${item.productName}`}
                      title={t('discount.line.button')}
                      className="ml-2 p-1 text-gray-400 hover:text-teal-700 shrink-0"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button onClick={() => handleRemoveFromCart(item.productId)} aria-label={`Hapus ${item.productName}`} className="ml-2 text-gray-400 hover:text-red-500 text-sm shrink-0"><Trash2 className="w-4 h-4" /></button>
                  </div>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <button onClick={() => handleUpdateQuantity(item.productId, item.quantity - 1)} className="min-w-10 min-h-10 rounded-lg border-2 border-gray-300 dark:border-gray-600 flex items-center justify-center text-gray-600 dark:text-gray-400 hover:border-blue-400 hover:text-blue-600 font-bold text-sm">-</button>
                      <span className="w-8 text-center font-bold text-sm text-gray-900 dark:text-gray-100">{item.quantity}</span>
                      <button onClick={() => handleUpdateQuantity(item.productId, item.quantity + 1)} className="min-w-10 min-h-10 rounded-lg border-2 border-gray-300 dark:border-gray-600 flex items-center justify-center text-gray-600 dark:text-gray-400 hover:border-blue-400 hover:text-blue-600 font-bold text-sm">+</button>
                    </div>
                    <p className="text-sm font-bold text-gray-900 dark:text-gray-100">{formatCurrency(item.total)}</p>
                  </div>
                </div>
              ))}
            </div>

            {cart.length > 0 && (
              <div className="p-3 border-t border-gray-200 dark:border-gray-700 space-y-2 shrink-0">
                <div className="flex justify-between items-center">
                  <span className="text-sm text-gray-500 dark:text-gray-400">{cartItemCount} item</span>
                  {totalDiscount > 0 && <span className="text-sm text-green-600 font-semibold">Diskon -{formatCurrency(totalDiscount)}</span>}
                </div>
                {/* Promo code: on phones the checkout card with this field is hidden, so it lives here too */}
                {appliedPromo ? (
                  <div className="flex items-center justify-between rounded-lg border border-green-200 bg-green-50 px-3 py-2">
                    <div>
                      <p className="text-xs font-semibold text-green-700">{appliedPromo.promoName}</p>
                      <p className="text-xs text-green-700">{t('pos.sales.promo.saved').replace('{amount}', formatCurrency(appliedPromo.discountAmount))}</p>
                    </div>
                    <button onClick={handleRemovePromo} aria-label={t('pos.sales.promo.remove')} className="p-1.5 text-green-700 hover:text-red-600"><X className="h-4 w-4" /></button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                      placeholder={t('pos.sales.promo.label')}
                      aria-label={t('pos.sales.promo.label')}
                      className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white/70 px-3 py-2 text-sm focus:border-[#0F5F56] focus:outline-none"
                    />
                    <button
                      onClick={handleApplyPromo}
                      disabled={!promoCode || validatePromoMutation.isPending}
                      className="shrink-0 rounded-lg border border-gray-200 bg-white/70 px-3 py-2 text-sm font-semibold text-[#0F5F56] disabled:opacity-50"
                    >
                      {validatePromoMutation.isPending ? '...' : t('pos.sales.promo.apply')}
                    </button>
                  </div>
                )}
                <button
                  onClick={() => setIsDiscountOpen(true)}
                  className="flex w-full items-center justify-between rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm"
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold"><BadgePercent className="h-4 w-4" /> {t('discount.total.button')}</span>
                  <span className={discountProblem ? 'text-red-600 text-xs' : 'text-teal-700 text-xs'}>
                    {manualDiscount
                      ? (discountProblem ? t('discount.total.tooLarge') : `-${formatCurrency(manualDiscount.amount)} · ${t(`discount.reason.${manualDiscount.reason}`)}`)
                      : ''}
                  </span>
                </button>
                <div className="flex justify-between items-center">
                  <span className="text-base font-bold text-gray-900 dark:text-gray-100">Total</span>
                  <span className="text-sm md:text-xl font-bold text-blue-600">{formatCurrency(cartTotal)}</span>
                </div>
                <Button variant="primary" size="lg" fullWidth onClick={() => { setIsCartOpen(false); handleCompleteSale() }} disabled={checkoutDisabled}>
                  {!selectedOutletId ? 'Pilih outlet dulu' : checkoutLabel}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Modals ── */}
      {showUpgradeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl max-w-md w-full p-4 md:p-8 text-center">
            <div className="flex items-center justify-center mx-auto mb-4"><Ban className="w-8 h-8 text-red-600 dark:text-red-400" /></div>
            <h2 className="text-base md:text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Batas Transaksi Tercapai</h2>
            <p className="text-gray-600 dark:text-gray-400 mb-2">Paket <span className="font-semibold text-blue-600">Gratis</span> hanya mendukung <span className="font-semibold">100 transaksi per bulan</span>.</p>
            <p className="text-gray-600 dark:text-gray-400 mb-3 md:mb-6">Upgrade ke paket <span className="font-semibold text-orange-500">Warung (Rp 99rb/bulan)</span> untuk transaksi tidak terbatas.</p>
            <div className="flex flex-col gap-3">
              <a href={`https://wa.me/${SUPPORT_WHATSAPP_NUMBER}?text=${encodeURIComponent('Halo, saya ingin upgrade dari paket Gratis ke paket Warung Laku POS (Rp 99rb/bulan). Mohon bantuannya.')}`} target="_blank" rel="noopener noreferrer" className="flex w-full items-center justify-center gap-2 bg-green-500 hover:bg-green-600 text-white py-3 rounded-lg font-bold text-xs md:text-lg transition-colors"><MessageCircle className="w-4 h-4 md:w-5 md:h-5" /> Upgrade via WhatsApp</a>
              <button onClick={() => setShowUpgradeModal(false)} className="text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 transition-colors">Tutup</button>
            </div>
          </div>
        </div>
      )}

      {isShiftModalOpen && selectedOutletId && (
        <OpenShiftModal outletId={selectedOutletId} outletName={selectedOutlet?.name} onClose={() => setIsShiftModalOpen(false)} />
      )}

      {receiptData && <PrintPreviewModal isOpen={isPrintModalOpen} onClose={() => setIsPrintModalOpen(false)} receiptData={receiptData} saleId={receiptSaleId} />}

      {priceEditId && (() => {
        const item = cart.find(i => i.productId === priceEditId)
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
          onSave={(d) => { setManualDiscount(d); setIsDiscountOpen(false) }}
          onClose={() => setIsDiscountOpen(false)}
        />
      )}
      {isScannerOpen && <BarcodeScanner onScan={handleBarcodeScan} onClose={() => setIsScannerOpen(false)} />}
      <PaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => { setIsPaymentModalOpen(false); setPendingTransactionId('') }}
        transactionId={pendingTransactionId}
        outletId={selectedOutletId}
        shiftId={activeShift?.id ?? ''}
        deviceId={activeShift?.device_id ?? undefined}
        amount={cartTotal}
        items={cart.map(item => ({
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
        onError={(error) => { setError(error); setIsPaymentModalOpen(false) }}
      />
    </div>
  )
}

function getUserName(): string {
  if (typeof window !== 'undefined') {
    const user = localStorage.getItem('user')
    if (user) {
      try { return JSON.parse(user).name || 'Cashier' } catch { return 'Cashier' }
    }
  }
  return 'Cashier'
}

function getUserId(): string {
  if (typeof window !== 'undefined') {
    const user = localStorage.getItem('user')
    if (user) {
      try { return JSON.parse(user).id || 'anonymous' } catch { return 'anonymous' }
    }
  }
  return 'anonymous'
}
