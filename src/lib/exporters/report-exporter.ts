/**
 * Finance report export (Laporan Keuangan): the period's summary, sales per day and best-selling products, as Excel
 * (one sheet each) or PDF. Built on the shared writer in ./sheet.
 */

import { formatCurrency } from '@/lib/utils'
import { addDays, businessDate } from '@/lib/business/timezone'
import { downloadPdf, downloadXlsx, wibDate, type AnySheet, type ExportColumn, type ExportHeader } from './sheet'
import { exportWords } from './transactions-exporter'
import type { ReportPeriod } from '@/lib/business/reportPeriod'

export interface ReportData {
  stats: {
    totalRevenue: number
    transactionCount: number
    totalItemsSold: number
    totalCogs: number
    uncostedLines: number
    grossProfit: number
    totalExpenses: number
    operatingProfit: number
  }
  salesTrend: { date: string; revenue: number; itemsSold: number }[]
  topProducts: { productName: string; productSku: string; totalQuantity: number; totalRevenue: number }[]
}

type Translate = (key: string) => string

/** "Periode: 02/11/2026 – 01/12/2026" for the last `days` days, or all time for 0. */
export function periodLine(period: ReportPeriod, t: Translate, today = businessDate()): string {
  if (typeof period !== 'number')
    return `${t('reports.export.period')}: ${wibDate(period.from)} – ${wibDate(period.to)}`
  const days = period
  if (!days) return `${t('reports.export.period')}: ${t('reports.export.allTime')}`
  return `${t('reports.export.period')}: ${wibDate(addDays(today, -(days - 1)))} – ${wibDate(today)}`
}

function summaryRows(data: ReportData, t: Translate): [string, number][] {
  const s = data.stats
  const k = (key: string) => t(`reports.export.summary.${key}`)
  return [
    [k('revenue'), s.totalRevenue],
    [k('transactions'), s.transactionCount],
    [k('items'), s.totalItemsSold],
    [k('average'), s.transactionCount ? Math.round(s.totalRevenue / s.transactionCount) : 0],
    [k('cogs'), s.totalCogs],
    [k('grossProfit'), s.grossProfit],
    [k('expenses'), s.totalExpenses],
    [k('operatingProfit'), s.operatingProfit],
  ]
}

function sheets(data: ReportData, t: Translate): { summary: AnySheet; trend: AnySheet; products: AnySheet } {
  const c = (key: string) => t(`reports.export.col.${key}`)
  const revenue = data.topProducts.reduce((sum, p) => sum + p.totalRevenue, 0)

  const summary: AnySheet = {
    name: t('reports.export.sheet.summary'),
    columns: [
      { header: c('item'), value: (r: [string, number]) => r[0] },
      { header: c('value'), kind: 'number', value: (r: [string, number]) => r[1] },
    ] satisfies ExportColumn<[string, number]>[],
    rows: summaryRows(data, t),
  }
  const trend: AnySheet = {
    name: t('reports.export.sheet.daily'),
    columns: [
      { header: c('date'), kind: 'date', value: (d) => d.date },
      { header: c('revenue'), kind: 'money', value: (d) => d.revenue, total: true },
      { header: c('itemsSold'), kind: 'number', value: (d) => d.itemsSold, total: true },
    ] satisfies ExportColumn<ReportData['salesTrend'][number]>[],
    rows: data.salesTrend,
  }
  const products: AnySheet = {
    name: t('reports.export.sheet.products'),
    columns: [
      { header: c('rank'), kind: 'number', value: (p) => data.topProducts.indexOf(p) + 1, pdfWidth: 12 },
      { header: c('product'), value: (p) => p.productName },
      { header: c('sku'), value: (p) => (p.productSku === 'N/A' ? null : p.productSku) },
      { header: c('qty'), kind: 'number', value: (p) => p.totalQuantity, total: true },
      { header: c('revenue'), kind: 'money', value: (p) => p.totalRevenue, total: true },
      {
        header: c('share'),
        value: (p) => (revenue ? `${((p.totalRevenue / revenue) * 100).toFixed(1).replace('.', ',')}%` : null),
      },
    ] satisfies ExportColumn<ReportData['topProducts'][number]>[],
    rows: data.topProducts,
  }
  return { summary, trend, products }
}

const fileName = (ext: string) => `laporan-keuangan-${businessDate()}.${ext}`

export async function exportReportXlsx(data: ReportData, header: ExportHeader, t: Translate) {
  const { summary, trend, products } = sheets(data, t)
  await downloadXlsx(fileName('xlsx'), withCostNote(header, data, t), [summary, trend, products], exportWords(t))
}

export async function exportReportPdf(data: ReportData, header: ExportHeader, t: Translate) {
  const { trend, products } = sheets(data, t)
  const s = data.stats
  const k = (key: string) => t(`reports.export.summary.${key}`)
  await downloadPdf(fileName('pdf'), withCostNote(header, data, t), [trend, products], exportWords(t), {
    orientation: 'portrait',
    summary: [
      [k('revenue'), formatCurrency(s.totalRevenue)],
      [k('transactions'), s.transactionCount.toLocaleString('id-ID')],
      [k('grossProfit'), formatCurrency(s.grossProfit)],
      [k('operatingProfit'), formatCurrency(s.operatingProfit)],
    ],
  })
}

/** Profit is only as good as the cost prices: say how many sold lines had none. */
function withCostNote(header: ExportHeader, data: ReportData, t: Translate): ExportHeader {
  if (!data.stats.uncostedLines) return header
  return {
    ...header,
    lines: [...(header.lines ?? []), t('reports.export.uncosted').replace('{count}', String(data.stats.uncostedLines))],
  }
}
