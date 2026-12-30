'use client'

import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  BadgePercent,
  CloudOff,
  Minus,
  Pencil,
  Plus,
  ScanLine,
  Search,
  Trash2,
  Ticket,
  Wrench,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input, Select, Textarea } from '@/components/ui/Input'
import { SectionCard } from '@/components/ui/SectionCard'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { BarcodeScanner } from '@/components/barcode/BarcodeScanner'
import { useToast } from '@/components/ui/Toast'
import { StampProgress } from '@/components/workshop/StampProgress'
import { PaymentModal, type LoyaltyOutcome, type PaidTransaction } from '@/components/payment/PaymentModal'
import { PrintPreviewModal } from '@/components/print/PrintPreviewModal'
import type { ReceiptData } from '@/components/print/PrintReceipt'
import { trpc } from '@/lib/trpc/client'
import { formatCurrency, generateTransactionId } from '@/lib/utils'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { workshopErrorMessage } from '@/lib/workshop/errors'
import { voucherDiscount } from '@/domain/workshop/rules'
import type { VoucherReward } from '@/domain/entities/Workshop'
import type { WsNote } from '@/lib/offline/database'
import { lineTotal } from '@/lib/offline/workshop/reducer'
import { enqueue, flush, newId, sync } from '@/lib/offline/workshop/station'
import type { StationCatalog, StationNotes } from '@/lib/offline/workshop/useStation'
import { OfflineCashModal } from './OfflineCashModal'
import { OpenShiftModal } from '@/components/shift/OpenShiftModal'
import { BarcodeWedge } from '@/hooks/useBarcodeWedge'
import { AssignBarcodeModal } from '@/components/products/AssignBarcodeModal'
import { offlineDb } from '@/lib/offline/database'
import { PriceOverrideModal, type PriceChange } from '@/components/discount/PriceOverrideModal'
import { ManualDiscountModal } from '@/components/discount/ManualDiscountModal'
import type { DiscountJustification, ManualDiscount } from '@/domain/sales/manualDiscount'
import { matchesSearch, searchWords } from '@/lib/products/productSearch'
import { StockFillModal, type StockFillTarget } from '@/components/pos/StockFillModal'
import { canOpenRoute } from '@/lib/rbac/routes'
import { scanFeedback } from '@/lib/scanFeedback'

interface Props {
  noteId: string
  catalog: StationCatalog
  station: StationNotes
  online: boolean
  onBack: () => void
  /** Shown inside the notes page's modal, which has its own close button: no back link. */
  inModal?: boolean
}

const now = () => new Date().toISOString()

function cashierName(): string {
  try {
    return JSON.parse(localStorage.getItem('user') ?? '{}').name || 'Kasir'
  } catch {
    return 'Kasir'
  }
}

export function NoteEditor({ noteId, catalog, station, online, onBack, inModal = false }: Props) {
  const { t, language } = useLanguage()
  const { showToast } = useToast()

  // A note paid here leaves the open list on the next sync while its receipt is still on screen: the editor keeps
  // showing it, paid, behind the receipt instead of an empty page.
  const [paidNote, setPaidNote] = useState<WsNote | null>(null)
  // The part being filled in from the "fill in stock first" dialog.
  const [fillTarget, setFillTarget] = useState<StockFillTarget | null>(null)
  const [fillBusy, setFillBusy] = useState(false)
  const n: WsNote | undefined = station.notes.find((x) => x.id === noteId) ?? paidNote ?? undefined
  const unsynced = station.unsyncedNoteIds.has(noteId)
  // Parts on other notes paid on this station but not yet confirmed by the server: the cached stock does not count
  // them yet, so what is left is shown without them.
  const unsentParts = new Map<string, number>()
  for (const other of station.notes)
    if (other.paid && other.id !== noteId)
      for (const line of other.items)
        unsentParts.set(line.productId, (unsentParts.get(line.productId) ?? 0) + line.quantity)
  const stockLeft = (productId: string) => {
    const cached = catalog.stock.get(productId)
    return cached === undefined ? undefined : cached - (unsentParts.get(productId) ?? 0)
  }
  const outletId = n?.outletId ?? ''

  // Online extras: the member's stamp card and vouchers, and the live shift.
  const serverNote = trpc.workshop.notes.get.useQuery(
    { id: noteId },
    { enabled: online && !unsynced && n?.status === 'open', retry: false },
  )
  const { data: liveShift } = trpc.shifts.getActive.useQuery(
    { outletId },
    { enabled: online && !!outletId, retry: false },
  )
  const { data: profile } = trpc.auth.getProfile.useQuery(undefined, { enabled: online, retry: false })
  // The store's name and logo for the receipt header (migration 071), never the cashier's own details.
  const { data: branding } = trpc.businessProfile.branding.useQuery(undefined, {
    enabled: online,
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const abandonCheckout = trpc.workshop.notes.abandonCheckout.useMutation()
  const cachedShift = catalog.shifts.find((s) => s.outletId === outletId) ?? null
  const shift = liveShift ? { id: liveShift.id, deviceId: liveShift.device_id ?? null } : cachedShift

  const [payOpen, setPayOpen] = useState(false)
  const [offlinePayOpen, setOfflinePayOpen] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [txRef, setTxRef] = useState('')
  const [voucherCode, setVoucherCode] = useState('')
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  // The paid sale's id on the server, for sending its receipt by WhatsApp; null when paid offline.
  const [receiptSaleId, setReceiptSaleId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const [scannerOpen, setScannerOpen] = useState(false)
  // A scanned code no item carries yet: online, the cashier says which item it is (AssignBarcodeModal).
  const [unknownCode, setUnknownCode] = useState<string | null>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [draft, setDraft] = useState<{ mechanicId: string; complaint: string; odometer: string } | null>(null)
  /** The line whose price is being changed, and the price typed so far. */
  const [priceEdit, setPriceEdit] = useState<{ productId: string; price: number } | null>(null)
  const [discountOpen, setDiscountOpen] = useState(false)
  const [shiftOpen, setShiftOpen] = useState(false)
  /** The line just added from the search or the scanner, scrolled into view and marked for a moment. */
  const [addedLine, setAddedLine] = useState<string | null>(null)
  const addedQty = addedLine ? n?.items.find((i) => i.productId === addedLine)?.quantity : undefined

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim().toLowerCase()), 150)
    return () => clearTimeout(timer)
  }, [search])

  // On a phone the lines sit below the fold: without this the cashier cannot see that the item went in.
  // The line shows once the station has applied the operation, so this runs again when its quantity arrives.
  useEffect(() => {
    if (!addedLine) return
    const row = document.querySelector<HTMLElement>(`[data-note-line="${addedLine}"]`)
    if (!row) return
    // Measured against the sticky total bar rather than with scrollIntoView, which leaves the line under the bar
    // on a phone (the bar sits inside the same scrolling area).
    const bar = document.querySelector<HTMLElement>('[data-note-total-bar]')
    let box: HTMLElement | null = row.parentElement
    while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    const scroller = box ?? document.scrollingElement
    if (scroller) {
      const rowRect = row.getBoundingClientRect()
      // Below the search, which stays at the top of the screen.
      const search = document.querySelector<HTMLElement>('[data-note-search]')
      const top = Math.max(
        box ? box.getBoundingClientRect().top : 0,
        search ? search.getBoundingClientRect().bottom : 0,
      )
      const bottom = bar
        ? bar.getBoundingClientRect().top
        : box
          ? box.getBoundingClientRect().bottom
          : window.innerHeight
      const gap = 8
      const delta =
        rowRect.bottom > bottom - gap
          ? rowRect.bottom - (bottom - gap)
          : rowRect.top < top + gap
            ? rowRect.top - (top + gap)
            : 0
      if (delta !== 0) scroller.scrollBy({ top: delta, behavior: 'smooth' })
    }
    const timer = setTimeout(() => setAddedLine(null), 1500)
    return () => clearTimeout(timer)
  }, [addedLine, addedQty])

  // A note paid online leaves the open list on the next sync, possibly while its
  // receipt is on screen. The receipt is the fragment's second child in both views
  // below, so React keeps the same dialog instead of remounting it.
  const receiptModal = receipt && (
    <PrintPreviewModal
      isOpen
      onClose={() => {
        setReceipt(null)
        onBack()
      }}
      receiptData={receipt}
      saleId={receiptSaleId}
    />
  )

  if (!n) {
    return (
      <>
        <div className="space-y-3">
          <button
            onClick={onBack}
            className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-primary"
          >
            <ArrowLeft className="h-4 w-4" /> {t('workshop.notes.title')}
          </button>
          {!receipt && <p className="text-sm text-muted">{t('workshop.offline.noteGone')}</p>}
        </div>
        {receiptModal}
      </>
    )
  }

  const isOpen = n.status === 'open'
  const details = draft ?? {
    mechanicId: n.mechanic?.id ?? '',
    complaint: n.complaint ?? '',
    odometer: n.odometerKm == null ? '' : String(n.odometerKm),
  }
  const priceOf = (i: WsNote['items'][number]) => i.unitPrice ?? i.listPrice
  const subtotal = lineTotal(n)

  // Searched in the cached catalogue, so it works offline and is instant.
  const matches =
    term.length >= 2 ? catalog.products.filter((p) => matchesSearch(p, searchWords(term))).slice(0, 8) : []

  // Vouchers are redeemed online only: offline, two stations could spend the same one.
  const vouchers = online && !unsynced ? (serverNote.data?.vouchers ?? []) : []
  const stampCard = online ? (serverNote.data?.stampCard ?? null) : null
  const voucher = vouchers.find((v) => v.code === voucherCode) ?? null
  let voucherCut = 0
  let voucherProblem = ''
  if (voucher) {
    try {
      voucherCut = voucherDiscount(
        voucher.reward,
        n.items.map((i) => ({ itemType: i.itemType, unitPrice: priceOf(i), quantity: i.quantity })),
      )
    } catch (err) {
      voucherProblem = workshopErrorMessage(
        err instanceof Error ? new Error((err as { code?: string }).code ?? err.message) : err,
        language,
      )
    }
  }
  // The cashier's amount off the whole note comes after the voucher.
  const manual = n.discount ?? null
  const manualCut = manual?.amount ?? 0
  const discount = voucherCut + manualCut
  const total = subtotal - discount
  const discountProblem = manualCut > 0 && manualCut > subtotal - voucherCut
  const canPay = isOpen && n.items.length > 0 && !!shift && !voucherProblem && !discountProblem

  type Line = WsNote['items'][number]
  const setItem = (
    productId: string,
    quantity: number,
    unitPrice: number | null,
    why: DiscountJustification | null = null,
  ) =>
    enqueue({
      kind: 'note.setItem',
      opId: newId(),
      at: now(),
      noteId,
      productId,
      quantity,
      unitPrice,
      priceReason: why?.reason ?? null,
      priceNote: why?.note ?? null,
    })
  /** A line's saved reason, sent again when only its quantity changes. */
  const keptReason = (i: Line): DiscountJustification | null =>
    i.priceReason ? { reason: i.priceReason, note: i.priceNote ?? null } : null

  const addProduct = async (productId: string) => {
    const existing = n.items.find((i) => i.productId === productId)
    const product = catalog.lookups.products.get(productId)
    if (product && !existing) {
      // No price yet (a service waiting for the owner's price): never charged as nothing by accident.
      if (!(product.price > 0)) {
        showToast(t('pos.cart.noPrice').replace('{name}', product.name), 'error')
        return
      }
      // A part with nothing in stock, or never counted here, is filled in first; the server refuses it otherwise.
      const left = product.stockBehavior === 'TRACKED' ? stockLeft(productId) : 1
      if (left === undefined || left <= 0) {
        setFillTarget({ id: product.id, name: product.name, stock: left ?? 0 })
        return
      }
    }
    await setItem(
      productId,
      (existing?.quantity ?? 0) + 1,
      existing?.unitPrice ?? null,
      existing ? keptReason(existing) : null,
    )
    // The match list closes at once, so the lines do not move after the scroll to the added one.
    setSearch('')
    setTerm('')
    setAddedLine(productId)
  }

  /** Stock filled in from the "fill in stock first" dialog: an outbox operation, sent before the note's lines. */
  const fillAndAdd = async (quantity: number, note: string) => {
    if (!fillTarget || !outletId) return
    const target = fillTarget
    setFillBusy(true)
    try {
      await enqueue({
        kind: 'stock.fill',
        opId: newId(),
        at: now(),
        outletId,
        productId: target.id,
        quantity,
        note: note || null,
      })
      // The station's copy of the stock, until the next snapshot brings the server's.
      const cached = await offlineDb.wsStock.get([target.id, outletId])
      await offlineDb.wsStock.put({ productId: target.id, outletId, stock: (cached?.stock ?? 0) + quantity })
      setFillTarget(null)
      showToast(t('pos.stockFill.done').replace('{name}', target.name).replace('{n}', String(quantity)), 'success')
      await setItem(target.id, 1, null)
      setSearch('')
      setTerm('')
      setAddedLine(target.id)
    } finally {
      setFillBusy(false)
    }
  }

  const savePrice = async (i: Line, change: PriceChange) => {
    await setItem(
      i.productId,
      i.quantity,
      change.unitPrice === i.listPrice ? null : change.unitPrice,
      change.justification,
    )
    setPriceEdit(null)
  }

  const saveDiscount = async (d: ManualDiscount | null) => {
    await enqueue({
      kind: 'note.setDiscount',
      opId: newId(),
      at: now(),
      noteId,
      amount: d?.amount ?? 0,
      reason: d?.reason ?? null,
      note: d?.note ?? null,
    })
    setDiscountOpen(false)
  }

  /** A scanned or typed barcode/SKU, matched exactly; otherwise the only search result. */
  const findByCode = (code: string) => {
    const c = code.trim()
    if (!c) return undefined
    const exact =
      catalog.products.find((p) => p.barcode === c) ??
      catalog.products.find((p) => p.sku.toUpperCase() === c.toUpperCase())
    return exact ?? (matches.length === 1 ? matches[0] : undefined)
  }

  const notFound = (code: string) => {
    if (online) setUnknownCode(code.trim())
    else showToast(t('workshop.note.notFound').replace('{code}', code.trim()), 'error')
  }
  const onBarcodeAssigned = async (picked: { id: string; name: string; barcode?: string | null }) => {
    setUnknownCode(null)
    // The cached catalogue learns the code at once, so the next scan works even offline.
    await offlineDb.wsProducts.update(picked.id, { barcode: picked.barcode ?? null })
    await addProduct(picked.id)
    showToast(t('products.barcodes.assign.toNote').replace('{name}', picked.name), 'success')
  }

  const submitSearch = async () => {
    const pick = findByCode(search)
    if (pick) {
      scanFeedback('found')
      await addProduct(pick.id)
    } else if (/^[0-9A-Za-z-]{8,}$/.test(search.trim()) && /\d/.test(search)) {
      scanFeedback('unknown')
      notFound(search)
      setSearch('')
    } else if (search.trim()) showToast(t('workshop.note.notFound').replace('{code}', search.trim()), 'error')
  }

  const onScan = async (code: string) => {
    setScannerOpen(false)
    const p = findByCode(code)
    scanFeedback(p ? 'found' : 'unknown')
    if (p) await addProduct(p.id)
    else notFound(code)
  }

  const saveDetails = async () => {
    await enqueue({
      kind: 'note.update',
      opId: newId(),
      at: now(),
      noteId,
      mechanicId: details.mechanicId || null,
      complaint: details.complaint || null,
      odometerKm: details.odometer.trim() ? Number(details.odometer.replace(/\D/g, '')) : null,
    })
    setDraft(null)
    showToast(t('workshop.note.saved'), 'success')
  }

  const confirmCancel = async () => {
    await enqueue({ kind: 'note.cancel', opId: newId(), at: now(), noteId, reason: cancelReason.trim() })
    showToast(t('workshop.note.cancelled'), 'success')
    onBack()
  }

  const describeReward = (r: VoucherReward) =>
    r.type === 'free_service'
      ? t('workshop.voucher.freeService') + (r.maxValue ? ` (maks ${formatCurrency(r.maxValue)})` : '')
      : r.type === 'fixed'
        ? `-${formatCurrency(r.amount)}`
        : `-${r.percent}%`

  const outlet = catalog.outlets.find((o) => o.id === n.outletId)
  const makeReceipt = (args: {
    number: string
    method: string
    amountPaid: number
    change: number
    loyalty?: LoyaltyOutcome | null
    offline?: boolean
    /** When the server recorded the sale (a reprint shows the same time); the device's clock offline. */
    recordedAt?: string | Date
  }): ReceiptData => {
    const at = args.recordedAt ? new Date(args.recordedAt) : new Date()
    return {
      transactionId: args.number,
      date: at.toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }),
      time: at.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      cashier: profile?.name ?? cashierName(),
      store: branding?.storeName ? { name: branding.storeName, logoUrl: branding.logoUrl } : undefined,
      // The outlet's own details only: outlets keep no phone or email, so none is printed (never the cashier's).
      outlet: {
        name: outlet?.name ?? '',
        address: outlet?.address ?? '',
      },
      items: n.items.map((i) => ({
        name: i.productName,
        sku: i.productSku,
        quantity: i.quantity,
        unitPrice: priceOf(i),
        total: priceOf(i) * i.quantity,
        listPrice: i.listPrice,
      })),
      subtotal,
      tax: 0,
      discount,
      total,
      payment: { method: args.method, amount: args.amountPaid, change: args.change },
      // The same closing line as the cashier screen's receipt and a reprint.
      notes: [
        branding?.storeName
          ? t('pos.receipt.thanksAt').replace('{store}', branding.storeName)
          : t('pos.receipt.thanks'),
        args.offline ? t('workshop.offline.receiptNote') : '',
      ]
        .filter(Boolean)
        .join(' • '),
      workshop: {
        plate: n.vehicle.plateNumber,
        vehicle: [n.vehicle.brand, n.vehicle.model].filter(Boolean).join(' ') || undefined,
        mechanic: n.mechanic?.name,
        odometerKm: n.odometerKm,
        member: n.customer?.isMember ? { name: n.customer.name, code: n.customer.memberCode ?? '' } : undefined,
        voucherUsed: voucher ? { code: voucher.code, discount: voucherCut } : undefined,
        stamps: args.loyalty?.required
          ? { balance: args.loyalty.balance ?? 0, required: args.loyalty.required }
          : undefined,
        newVouchers: args.loyalty?.vouchers?.length ? args.loyalty.vouchers : undefined,
      },
    }
  }

  /** Online: send this note's changes first, then the normal checkout. Otherwise cash on the station. */
  const startPay = async () => {
    setPreparing(true)
    try {
      const allSent = online && (await flush())
      if (allSent) {
        setTxRef(generateTransactionId())
        setPayOpen(true)
      } else {
        setVoucherCode('')
        setOfflinePayOpen(true)
      }
    } finally {
      setPreparing(false)
    }
  }

  const onPaid = async (_paymentId: string, method: string, tx?: PaidTransaction, loyalty?: LoyaltyOutcome | null) => {
    if (n) setPaidNote({ ...n, status: 'paid' })
    setReceipt(
      makeReceipt({
        number: tx?.number ?? txRef,
        method,
        amountPaid: tx?.amountPaid ?? total,
        change: tx?.change ?? 0,
        loyalty,
        recordedAt: tx?.createdAt,
      }),
    )
    setReceiptSaleId(tx?.id && /^[0-9a-f-]{36}$/i.test(tx.id) ? tx.id : null)
    setVoucherCode('')
    void sync()
    if (loyalty?.vouchers?.length)
      showToast(t('workshop.note.voucherEarned').replace('{code}', loyalty.vouchers.join(', ')), 'success')
  }

  const payOffline = async (cashGiven: number) => {
    if (!shift) return
    const number = generateTransactionId()
    const receiptData = makeReceipt({
      number,
      method: 'cash',
      amountPaid: cashGiven,
      change: Math.max(0, cashGiven - total),
      offline: true,
    })
    await enqueue({
      kind: 'note.payCash',
      opId: newId(),
      at: now(),
      noteId,
      outletId: n.outletId,
      shiftId: shift.id,
      deviceId: shift.deviceId ?? undefined,
      transactionNumber: number,
      amountPaid: cashGiven,
      lines: n.items.map((i) => ({
        productId: i.productId,
        quantity: i.quantity,
        unitPrice: priceOf(i),
        priceReason: i.priceReason ?? null,
        priceNote: i.priceNote ?? null,
      })),
      discount: manual,
      total,
    })
    setOfflinePayOpen(false)
    setReceiptSaleId(null)
    if (n) setPaidNote({ ...n, status: 'paid' })
    setReceipt(receiptData)
  }

  return (
    <>
      <div className="space-y-4 md:space-y-6">
        {!inModal && (
          <button
            onClick={onBack}
            className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-primary"
          >
            <ArrowLeft className="w-4 h-4" /> {t('workshop.notes.title')}
          </button>
        )}

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-3xl font-extrabold tracking-wider text-fg">{n.vehicle.plateNumber}</p>
            <p className="text-sm text-muted">{[n.vehicle.brand, n.vehicle.model].filter(Boolean).join(' ')}</p>
            {!isOpen && (
              <span className="mt-1 inline-block rounded-full bg-surface-muted px-2 py-0.5 text-xs font-semibold text-muted">
                {n.status === 'paid' ? t('workshop.note.statusPaid') : t('workshop.note.statusCancelled')}
              </span>
            )}
            {unsynced && (
              <span className="ml-1 mt-1 inline-flex items-center gap-1 rounded-full bg-warning-bg px-2 py-0.5 text-xs font-semibold text-warning-fg">
                <CloudOff className="w-3 h-3" /> {t('workshop.offline.notSent')}
              </span>
            )}
          </div>
          <div className="text-right text-sm">
            <p className="font-semibold">{n.customer?.name ?? t('workshop.walkIn')}</p>
            {n.customer?.isMember && (
              <p className="text-xs font-semibold text-primary">
                {t('workshop.member')} {n.customer.memberCode ?? t('workshop.offline.codePending')}
              </p>
            )}
            {stampCard && (
              <div className="mt-1 inline-block text-left">
                <StampProgress card={stampCard} />
              </div>
            )}
            {vouchers.length > 0 && (
              <p className="mt-1 flex items-center justify-end gap-1 text-primary">
                <Ticket className="w-4 h-4" /> {t('workshop.vouchersAvailable').replace('{n}', String(vouchers.length))}
              </p>
            )}
          </div>
        </div>

        <SectionCard title={t('workshop.note.details')}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Select
              label={t('workshop.mechanic')}
              value={details.mechanicId}
              disabled={!isOpen}
              onChange={(e) => setDraft({ ...details, mechanicId: e.target.value })}
              options={[
                { value: '', label: t('workshop.noMechanic') },
                ...catalog.mechanics.map((m) => ({ value: m.id, label: m.name })),
              ]}
              fullWidth
            />
            <Input
              label={t('workshop.odometer')}
              value={details.odometer}
              disabled={!isOpen}
              inputMode="numeric"
              onChange={(e) => setDraft({ ...details, odometer: e.target.value })}
              fullWidth
            />
          </div>
          <div className="mt-3">
            <Textarea
              label={t('workshop.complaint')}
              value={details.complaint}
              disabled={!isOpen}
              onChange={(e) => setDraft({ ...details, complaint: e.target.value })}
              fullWidth
            />
          </div>
          {isOpen && draft !== null && (
            <div className="mt-3 flex justify-end">
              <Button size="sm" onClick={saveDetails}>
                {t('common.save')}
              </Button>
            </div>
          )}
        </SectionCard>

        {/* Not clipped, so the search can stay at the top of the screen while the lines scroll under it. */}
        <SectionCard title={t('workshop.note.items')} className="!overflow-visible">
          {isOpen && (
            <div
              data-note-search
              // In the note dialog the scrolling area has top padding: sticking above it leaves no gap for lines to show through.
              className={`sticky z-20 -mx-4 mb-4 bg-white px-4 py-2 md:-mx-6 md:px-6 ${inModal ? '-top-4 md:-top-6' : 'top-0'}`}
            >
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  void submitSearch()
                }}
              >
                <div className="relative flex-1">
                  <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('workshop.note.searchItem')}
                    aria-label={t('workshop.note.searchItem')}
                    className="h-12 w-full text-ellipsis border border-border bg-white pl-10 pr-4 text-base text-fg focus:border-primary focus:outline-none"
                  />
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="!h-12 !w-12"
                  onClick={() => setScannerOpen(true)}
                  aria-label={t('workshop.note.scan')}
                >
                  <ScanLine className="h-5 w-5" aria-hidden />
                </Button>
              </form>
              {matches.length > 0 && (
                <div className="mt-2 divide-y divide-border rounded-xl border border-border">
                  {matches.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => void addProduct(p.id)}
                      className="flex min-h-12 w-full items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-surface-soft"
                    >
                      <span className="text-left">
                        {p.itemType === 'SERVICE' && <Wrench className="mr-1 inline h-3.5 w-3.5 text-primary" />}
                        {p.name} <span className="text-muted">{p.sku}</span>
                        {p.stockBehavior === 'TRACKED' &&
                          (() => {
                            const left = stockLeft(p.id)
                            if (left === undefined) return null
                            return left > 0 ? (
                              <span className="ml-2 text-xs text-muted">
                                {t('workshop.offline.stock').replace('{n}', String(left))}
                              </span>
                            ) : (
                              <span className="ml-2 text-xs font-semibold text-danger">
                                {t('workshop.offline.stockOut')}
                              </span>
                            )
                          })()}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums">{formatCurrency(p.price)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {n.items.length === 0 ? (
            <p className="text-sm text-muted">{t('workshop.note.noItems')}</p>
          ) : (
            <div className="divide-y divide-border">
              {n.items.map((i) => (
                <div
                  key={i.productId}
                  data-note-line={i.productId}
                  // The scroll margin keeps a line scrolled to clear of the sticky total bar below it.
                  className={`flex min-h-14 scroll-mb-44 flex-wrap items-center gap-3 py-2.5 transition-colors duration-500 sm:scroll-mb-28 ${addedLine === i.productId ? 'bg-primary-soft' : ''}`}
                >
                  <div className="flex-1 min-w-[160px]">
                    <p className="font-medium text-sm">
                      {i.itemType === 'SERVICE' && <Wrench className="mr-1 inline h-3.5 w-3.5 text-primary" />}
                      {i.productName}
                    </p>
                    <p className="text-xs text-muted">{i.productSku}</p>
                    {i.priceReason && priceOf(i) < i.listPrice && (
                      <p className="text-xs text-warning-fg">
                        {t('discount.line.from').replace('{price}', formatCurrency(i.listPrice))} ·{' '}
                        {t(`discount.reason.${i.priceReason}`)}
                        {i.priceNote ? ` — ${i.priceNote}` : ''}
                      </p>
                    )}
                  </div>
                  {i.itemType === 'SERVICE' && isOpen ? (
                    <input
                      key={`${i.productId}-${i.unitPrice}${priceEdit?.productId === i.productId ? '-edit' : ''}`}
                      defaultValue={priceOf(i)}
                      inputMode="numeric"
                      aria-label={t('workshop.note.agreedPrice')}
                      title={t('workshop.note.agreedPrice')}
                      onBlur={(e) => {
                        const v = Number(e.target.value.replace(/\D/g, ''))
                        if (v === priceOf(i)) return
                        // Below the list price needs a reason, asked for in the dialog.
                        if (v < i.listPrice) setPriceEdit({ productId: i.productId, price: v })
                        else void setItem(i.productId, i.quantity, v === i.listPrice ? null : v)
                      }}
                      className="h-10 w-28 border border-border px-3 text-right text-sm tabular-nums focus:border-primary focus:outline-none"
                    />
                  ) : (
                    <span className="w-28 text-right text-sm tabular-nums">{formatCurrency(priceOf(i))}</span>
                  )}
                  {isOpen && (
                    <button
                      onClick={() => setPriceEdit({ productId: i.productId, price: priceOf(i) })}
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-muted hover:bg-surface-soft hover:text-primary"
                      aria-label={`${t('discount.line.button')} ${i.productName}`}
                      title={t('discount.line.button')}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <div className="flex items-center gap-1">
                    {isOpen && (
                      <button
                        onClick={() => void setItem(i.productId, i.quantity - 1, i.unitPrice, keptReason(i))}
                        className="flex h-10 w-10 items-center justify-center rounded-full border border-border-strong text-fg hover:border-primary"
                        aria-label="-"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <span className="w-8 text-center text-sm font-semibold tabular-nums">{i.quantity}</span>
                    {isOpen && (
                      <button
                        onClick={() => void setItem(i.productId, i.quantity + 1, i.unitPrice, keptReason(i))}
                        className="flex h-10 w-10 items-center justify-center rounded-full border border-border-strong text-fg hover:border-primary"
                        aria-label="+"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <span className="w-28 text-right text-sm font-semibold tabular-nums">
                    {formatCurrency(priceOf(i) * i.quantity)}
                  </span>
                  {isOpen && (
                    <button
                      onClick={() => void setItem(i.productId, 0, null)}
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-danger hover:bg-danger-bg"
                      aria-label={t('common.delete')}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        {n.status === 'paid' && n.paid && (
          <p className="text-sm text-warning-fg">
            {t('workshop.offline.paidWaiting').replace('{number}', n.paid.transactionNumber)}
          </p>
        )}

        {isOpen && (
          <div
            data-note-total-bar
            className="glass-bar sticky bottom-0 z-30 -mx-4 rounded-none border-t border-border bg-white/95 px-4 py-3 backdrop-blur md:mx-0 md:rounded-xl md:border"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs text-muted">
                  {discount > 0
                    ? `${formatCurrency(subtotal)} − ${formatCurrency(discount)}`
                    : t('workshop.note.subtotal')}
                </p>
                <p className="text-2xl font-extrabold tabular-nums text-fg">{formatCurrency(total)}</p>
                {manual && (
                  <p className={`text-xs ${discountProblem ? 'text-danger' : 'text-primary'}`}>
                    {discountProblem
                      ? t('discount.total.tooLarge')
                      : t('discount.applied')
                          .replace('{amount}', formatCurrency(manual.amount))
                          .replace('{reason}', t(`discount.reason.${manual.reason}`))}
                  </p>
                )}
              </div>
              {vouchers.length > 0 && (
                <div className="flex-1 max-w-xs">
                  <select
                    value={voucherCode}
                    onChange={(e) => setVoucherCode(e.target.value)}
                    aria-label={t('workshop.note.useVoucher')}
                    className="h-11 w-full border border-primary/40 bg-primary-soft px-3 text-sm text-fg"
                  >
                    <option value="">{t('workshop.note.noVoucher')}</option>
                    {vouchers.map((v) => (
                      <option key={v.id} value={v.code}>
                        {v.code} · {describeReward(v.reward)}
                      </option>
                    ))}
                  </select>
                  {voucherProblem && <p className="mt-1 text-xs text-danger">{voucherProblem}</p>}
                </div>
              )}
              <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                <Button variant="outline" size="lg" onClick={() => setCancelOpen(true)}>
                  {t('workshop.note.cancel')}
                </Button>
                <Button
                  variant="outline"
                  size="lg"
                  onClick={() => setDiscountOpen(true)}
                  disabled={n.items.length === 0}
                  iconLeft={<BadgePercent className="h-4 w-4" aria-hidden />}
                >
                  {t('discount.total.button')}
                </Button>
                <Button
                  size="xl"
                  className="flex-1 sm:flex-none"
                  onClick={() => void startPay()}
                  disabled={!canPay}
                  loading={preparing}
                  title={!shift ? t('workshop.note.needShift') : undefined}
                >
                  {t('workshop.note.pay')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {isOpen && !shift && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warning-border bg-warning-bg px-4 py-3">
            <p className="flex-1 text-sm text-warning-fg">
              {online ? t('workshop.note.needShift') : t('workshop.offline.needShift')}
            </p>
            {online && outletId && (
              <Button size="sm" onClick={() => setShiftOpen(true)}>
                {t('shift.open.button')}
              </Button>
            )}
          </div>
        )}
        {shiftOpen && (
          <OpenShiftModal outletId={outletId} outletName={outlet?.name} onClose={() => setShiftOpen(false)} />
        )}
        {/* A scan with no text field focused adds the item to this note. */}
        <BarcodeWedge
          onScan={(c) => void onScan(c)}
          enabled={
            isOpen &&
            !payOpen &&
            !offlinePayOpen &&
            !cancelOpen &&
            !discountOpen &&
            !shiftOpen &&
            !priceEdit &&
            !unknownCode
          }
        />
        <StockFillModal
          target={fillTarget}
          offline={!online}
          busy={fillBusy}
          error={null}
          stockPageHref={canOpenRoute(profile?.role, '/warehouse/stock') ? '/warehouse/stock' : null}
          onClose={() => setFillTarget(null)}
          onSubmit={(quantity, note) => void fillAndAdd(quantity, note)}
        />
        {unknownCode && (
          <AssignBarcodeModal
            code={unknownCode}
            products={catalog.products}
            onAssigned={(p) => void onBarcodeAssigned(p)}
            onClose={() => setUnknownCode(null)}
          />
        )}

        {payOpen && shift && (
          <PaymentModal
            isOpen={payOpen}
            onClose={() => setPayOpen(false)}
            transactionId={txRef}
            outletId={n.outletId}
            shiftId={shift.id}
            deviceId={shift.deviceId ?? undefined}
            amount={total}
            items={n.items.map((i) => ({
              productId: i.productId,
              productName: i.productName,
              productSku: i.productSku,
              quantity: i.quantity,
              unitPrice: priceOf(i),
            }))}
            discountAmount={discount}
            serviceOrderId={n.id}
            voucherCode={voucher?.code}
            customerName={n.customer?.name}
            customerPhone={n.customer?.phone ?? undefined}
            onAbandonPending={(paymentId) => abandonCheckout.mutate({ id: n.id, paymentId })}
            onSuccess={onPaid}
            onError={(message) => showToast(workshopErrorMessage(new Error(message), language), 'error')}
          />
        )}

        {offlinePayOpen && (
          <OfflineCashModal amount={total} onConfirm={payOffline} onClose={() => setOfflinePayOpen(false)} />
        )}

        {priceEdit &&
          (() => {
            const line = n.items.find((i) => i.productId === priceEdit.productId)
            if (!line) return null
            return (
              <PriceOverrideModal
                itemName={line.productName}
                listPrice={line.listPrice}
                currentPrice={priceEdit.price}
                current={{ reason: line.priceReason, note: line.priceNote }}
                allowAbove={line.itemType === 'SERVICE'}
                onSave={(change) => void savePrice(line, change)}
                onClose={() => setPriceEdit(null)}
              />
            )
          })()}

        {discountOpen && (
          <ManualDiscountModal
            due={subtotal - voucherCut}
            current={manual}
            onSave={(d) => void saveDiscount(d)}
            onClose={() => setDiscountOpen(false)}
          />
        )}

        {scannerOpen && <BarcodeScanner onScan={(c) => void onScan(c)} onClose={() => setScannerOpen(false)} />}

        <ConfirmModal
          isOpen={cancelOpen}
          onClose={() => setCancelOpen(false)}
          onConfirm={() => void confirmCancel()}
          danger
          title={t('workshop.note.cancelTitle')}
          message={t('workshop.note.cancelBody')}
          cancelLabel={t('common.back')}
          confirmLabel={t('workshop.note.cancelConfirm')}
          confirmDisabled={!cancelReason.trim()}
        >
          <Textarea
            label={t('workshop.note.cancelReason')}
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            fullWidth
          />
        </ConfirmModal>
      </div>
      {receiptModal}
    </>
  )
}
