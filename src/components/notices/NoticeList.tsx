'use client'

import { BadgePercent, Ban, PackagePlus, QrCode, Repeat, Tag, Undo2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useLanguage } from '@/lib/i18n/LanguageContext'
import { formatCurrency } from '@/lib/utils'

export interface Notice {
  at: string
  kind: 'void' | 'refund' | 'exchange' | 'discount' | 'qris' | 'stock_fill' | 'price_change'
  transactionId: string
  saleNumber: string
  outletName: string | null
  actorName: string | null
  amount: number
  reason: string | null
  details: {
    direct?: boolean
    approvedBy?: string | null
    newNumber?: string
    reasons?: string[]
    reference?: string
    uniqueCode?: number
    /** Stock filled in from the cashier screen. */
    productName?: string
    quantity?: number
    previousStock?: number | null
    newStock?: number | null
    /** A price or cost change (one product), or an import that changed prices (productCount products). */
    productCount?: number
    oldPrice?: number | null
    newPrice?: number | null
    oldCost?: number | null
    newCost?: number | null
    source?: string
  }
  unread: boolean
}

const ICONS: Record<Notice['kind'], ReactNode> = {
  void: <Ban className="h-4 w-4" />,
  refund: <Undo2 className="h-4 w-4" />,
  exchange: <Repeat className="h-4 w-4" />,
  discount: <BadgePercent className="h-4 w-4" />,
  qris: <QrCode className="h-4 w-4" />,
  stock_fill: <PackagePlus className="h-4 w-4" />,
  price_change: <Tag className="h-4 w-4" />,
}

/** What cashiers did to sales, one line each: what, how much, who, where, when, why, and whether a PIN was used. */
export function NoticeList({ notices }: { notices: Notice[] }) {
  const { t, language } = useLanguage()
  const when = (iso: string) =>
    new Date(iso).toLocaleString(language === 'en' ? 'en-GB' : 'id-ID', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
  const title = (n: Notice) => {
    const amount = formatCurrency(Math.abs(n.amount))
    if (n.kind === 'exchange') {
      const key =
        n.amount > 0 ? 'notices.exchange.paid' : n.amount < 0 ? 'notices.exchange.back' : 'notices.exchange.even'
      return t(key).replace('{number}', n.saleNumber).replace('{amount}', amount)
    }
    if (n.kind === 'price_change') {
      const d = n.details
      if (d.source === 'catalog_import' && !d.productName)
        return t('notices.price_change.import').replace('{n}', String(d.productCount ?? 0))
      const money = (v: number | null | undefined) => (v === null || v === undefined ? '—' : formatCurrency(v))
      const parts: string[] = []
      if (d.oldPrice !== d.newPrice)
        parts.push(
          t('notices.price_change.price').replace('{from}', money(d.oldPrice)).replace('{to}', money(d.newPrice)),
        )
      if (d.oldCost !== d.newCost)
        parts.push(t('notices.price_change.cost').replace('{from}', money(d.oldCost)).replace('{to}', money(d.newCost)))
      return `${t('notices.price_change.title').replace('{name}', d.productName ?? '')}: ${parts.join(' · ')}`
    }
    if (n.kind === 'stock_fill')
      return t('notices.stock_fill')
        .replace('{n}', String(n.details.quantity ?? 0))
        .replace('{name}', n.details.productName ?? '')
        .replace('{from}', String(n.details.previousStock ?? 0))
        .replace('{to}', String(n.details.newStock ?? 0))
    return t(`notices.${n.kind}`).replace('{number}', n.saleNumber).replace('{amount}', amount)
  }
  const reason = (n: Notice) =>
    n.kind === 'discount'
      ? [...(n.details.reasons ?? []).map((r) => t(`discount.reason.${r}`)), n.reason].filter(Boolean).join(' · ')
      : n.reason
  return (
    <ul className="divide-y divide-gray-100">
      {notices.map((n) => (
        <li key={`${n.kind}-${n.transactionId}-${n.at}`} className="flex gap-3 py-3 first:pt-0 last:pb-0">
          <span
            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${n.kind === 'void' ? 'bg-red-50 text-red-700' : n.kind === 'discount' ? 'bg-amber-50 text-amber-800' : 'bg-teal-50 text-teal-800'}`}
          >
            {ICONS[n.kind]}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-gray-900">
              {n.unread && (
                <span
                  className="mr-1.5 inline-block h-2 w-2 rounded-full bg-red-600 align-middle"
                  aria-label={t('notices.unread')}
                />
              )}
              {title(n)}
            </p>
            <p className="text-xs text-gray-600">
              {[n.actorName ?? '—', n.outletName, when(n.at)].filter(Boolean).join(' · ')}
              {n.kind !== 'discount' && (n.details.direct || n.details.approvedBy) && (
                <span className={`ml-1.5 font-medium ${n.details.direct ? 'text-amber-800' : 'text-gray-700'}`}>
                  ·{' '}
                  {n.details.direct
                    ? t('notices.direct')
                    : t('notices.approvedBy').replace('{name}', n.details.approvedBy ?? '')}
                </span>
              )}
            </p>
            {reason(n) && <p className="mt-0.5 text-xs italic text-gray-700">“{reason(n)}”</p>}
          </div>
        </li>
      ))}
    </ul>
  )
}
