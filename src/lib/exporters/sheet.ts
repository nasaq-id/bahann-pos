/**
 * Shared Excel (.xlsx) and PDF report writer, loaded only when someone exports.
 *
 * Every report has the same shape: a header block (store, title, filters, when it was made, in WIB), one table per
 * sheet with typed columns, and an optional totals row. Money and counts are real numbers in Excel (format #,##0) and
 * date-times are real Excel dates in WIB, so the owner can sort, filter and sum without cleaning the file first.
 * Excel is used instead of CSV because Excel in Indonesian locale reads a comma CSV as one column.
 */

import { BUSINESS_TIMEZONE } from '@/lib/business/timezone'
import { formatCurrency } from '@/lib/utils'
import type { Font as ExcelFont } from 'exceljs'

export type ColumnKind = 'text' | 'money' | 'number' | 'datetime' | 'date'

export interface ExportColumn<T> {
  header: string
  kind?: ColumnKind
  value: (row: T) => string | number | Date | null | undefined
  /** Sum this column in the totals row. */
  total?: boolean
  /** PDF only: a fixed width in mm; others share what is left. */
  pdfWidth?: number
  /** Left out of the PDF (kept in Excel), for wide tables on A4. */
  excelOnly?: boolean
}

export interface ExportSheet<T> {
  name: string
  columns: ExportColumn<T>[]
  rows: T[]
}

/** Sheets of different row types in one file. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySheet = ExportSheet<any>

export interface ExportHeader {
  title: string
  /** The store's name, printed above the title. */
  store?: string
  /** Filters and period, one line each. */
  lines?: string[]
  /** The store's logo for the Excel letterhead; the Laku POS mark when absent. */
  logoUrl?: string | null
}

/** Words the writer needs; the caller passes them from i18n. */
export interface ExportWords {
  total: string
  generatedAt: string
  page: string
  of: string
}

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000

/** "01/12/2026 18:41" in WIB, whatever the device's time zone. */
export function wibDateTime(value: string | Date): string {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const parts = new Intl.DateTimeFormat('id-ID', {
    timeZone: BUSINESS_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`
}

/** "01/12/2026" for a business date "2026-12-01", or the WIB date of an instant. */
export function wibDate(value: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-')
    return `${d}/${m}/${y}`
  }
  return wibDateTime(value).slice(0, 10)
}

/** Excel serial day number of an instant as WIB wall-clock time (Excel dates have no time zone). */
function excelSerial(value: string | Date, dateOnly: boolean): number | null {
  if (dateOnly && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return (
      Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10))) / 86_400_000 +
      25_569
    )
  }
  const ms = new Date(value).getTime()
  if (Number.isNaN(ms)) return null
  const serial = (ms + WIB_OFFSET_MS) / 86_400_000 + 25_569
  return dateOnly ? Math.floor(serial) : serial
}

const isNumeric = (kind?: ColumnKind) => kind === 'money' || kind === 'number'

function plainCell<T>(col: ExportColumn<T>, row: T): string {
  const v = col.value(row)
  if (v === null || v === undefined || v === '') return '-'
  if (col.kind === 'money') return formatCurrency(Number(v))
  if (col.kind === 'number') return Number(v).toLocaleString('id-ID')
  if (col.kind === 'datetime') return wibDateTime(v as string | Date)
  if (col.kind === 'date') return wibDate(v as string | Date)
  return String(v)
}

function columnTotal<T>(col: ExportColumn<T>, rows: T[]): number {
  return rows.reduce((sum, row) => sum + (Number(col.value(row)) || 0), 0)
}

/** Sheet names: at most 31 characters, none of : \ / ? * [ ]. */
function sheetName(name: string): string {
  return name.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31) || 'Sheet'
}

/** The Laku POS mark, used when the store has no logo of its own. */
export const DEFAULT_EXPORT_LOGO = '/icon-192x192.png'

/** Excel styling: Laku teal, hairline grid, one typeface at 12pt (Excel falls back to its default if it is missing). */
const XLSX_FONT = 'Plus Jakarta Sans'
const XLSX_BRAND = 'FF0F5F56'
const XLSX_BRAND_SOFT = 'FFE5F3EF'
const XLSX_INK = 'FF1F2A27'
const XLSX_MUTED = 'FF5F6B66'
const XLSX_GRID = 'FFC9D3CF'
const XLSX_ZEBRA = 'FFF6F8F7'

interface LogoImage {
  buffer: ArrayBuffer
  extension: 'png' | 'jpeg'
  /** Width over height. */
  ratio: number
}

/** PNG width/height from its IHDR chunk, for the logo's aspect ratio when no canvas is available. */
function pngRatio(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const w = view.getUint32(16)
  const h = view.getUint32(20)
  return w > 0 && h > 0 ? w / h : 1
}

/**
 * The logo as PNG or JPEG bytes. In the browser it is redrawn on a canvas, so a WebP logo (which Excel cannot show)
 * works too; a logo that cannot be read leaves the header without one rather than failing the export.
 */
async function loadLogo(url: string): Promise<LogoImage | null> {
  try {
    const response = await fetch(url)
    if (!response.ok) return null
    const blob = await response.blob()
    if (typeof document !== 'undefined' && typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(blob)
      const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!png) return null
      return { buffer: await png.arrayBuffer(), extension: 'png', ratio: bitmap.width / bitmap.height }
    }
    const buffer = await blob.arrayBuffer()
    const bytes = new Uint8Array(buffer)
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return { buffer, extension: 'png', ratio: pngRatio(bytes) }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { buffer, extension: 'jpeg', ratio: 1 }
    return null
  } catch {
    return null
  }
}

/** Saves the finished file; replaced in tests. */
export const fileSaver = {
  save(filename: string, data: ArrayBuffer) {
    const blob = new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },
}

/**
 * The .xlsx file: on every sheet a letterhead (logo, store, title, filters, when it was made) closed by a double
 * rule, then the table with a teal heading row, a hairline grid, light banding, an autofilter, frozen headings,
 * and the totals row. Printing is landscape, one page wide, with the heading row repeated.
 */
export async function buildXlsx(header: ExportHeader, sheets: AnySheet[], words: ExportWords): Promise<ArrayBuffer> {
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  book.creator = 'Laku POS'
  const generated = `${words.generatedAt}: ${wibDateTime(new Date())} WIB`
  const logo = await loadLogo(header.logoUrl || DEFAULT_EXPORT_LOGO)
  const logoId = logo ? book.addImage({ buffer: logo.buffer, extension: logo.extension }) : null

  // family 2 (sans serif) makes Excel fall back to a sans font, not a serif one, where the typeface is not installed.
  const font = (extra: Partial<ExcelFont> = {}): Partial<ExcelFont> => ({
    name: XLSX_FONT,
    family: 2,
    size: 12,
    ...extra,
  })
  const thin = { style: 'thin' as const, color: { argb: XLSX_GRID } }
  const grid = { top: thin, left: thin, bottom: thin, right: thin }

  for (const sheet of sheets) {
    const cols = sheet.columns
    const width = Math.max(cols.length, 1)
    const ws = book.addWorksheet(sheetName(sheet.name), {
      pageSetup: {
        paperSize: 9,
        orientation: 'landscape',
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
        margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 },
      },
    })

    // Letterhead, centred across the table's width.
    const top: { text: string; font: Partial<ExcelFont>; height: number }[] = []
    if (header.store)
      top.push({ text: header.store, font: font({ size: 18, bold: true, color: { argb: XLSX_BRAND } }), height: 30 })
    top.push({ text: header.title, font: font({ size: 14, bold: true, color: { argb: XLSX_INK } }), height: 24 })
    for (const line of header.lines ?? [])
      top.push({ text: line, font: font({ color: { argb: XLSX_MUTED } }), height: 19 })
    top.push({ text: generated, font: font({ color: { argb: XLSX_MUTED } }), height: 19 })
    top.forEach((line, i) => {
      const row = ws.getRow(i + 1)
      row.height = line.height
      const cell = row.getCell(1)
      cell.value = line.text
      cell.font = line.font
      cell.alignment = { horizontal: 'center', vertical: 'middle' }
      if (width > 1) ws.mergeCells(i + 1, 1, i + 1, width)
    })
    for (let c = 1; c <= width; c++) {
      ws.getRow(top.length).getCell(c).border = { bottom: { style: 'double', color: { argb: XLSX_BRAND } } }
    }
    if (logoId !== null && logo) {
      const kopPx = (top.reduce((sum, line) => sum + line.height, 0) * 4) / 3
      const height = Math.min(72, Math.max(32, kopPx - 12))
      ws.addImage(logoId, {
        tl: { col: 0.08, row: 0.12 },
        ext: { width: Math.round(height * logo.ratio), height: Math.round(height) },
        editAs: 'oneCell',
      })
    }
    ws.getRow(top.length + 1).height = 10

    // Heading row.
    const headerRow = top.length + 2
    const heading = ws.getRow(headerRow)
    heading.height = 26
    cols.forEach((col, c) => {
      const cell = heading.getCell(c + 1)
      cell.value = col.header
      cell.font = font({ bold: true, color: { argb: 'FFFFFFFF' } })
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_BRAND } }
      // Centred, so the autofilter button at the right edge never covers a heading.
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.border = grid
    })

    // Body.
    const bodyFont = font({ color: { argb: XLSX_INK } })
    const band = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: XLSX_ZEBRA } }
    sheet.rows.forEach((data, i) => {
      const row = ws.getRow(headerRow + 1 + i)
      row.height = 20
      cols.forEach((col, c) => {
        const cell = row.getCell(c + 1)
        const v = col.value(data)
        if (v !== null && v !== undefined && v !== '') {
          if (isNumeric(col.kind)) {
            const n = Number(v)
            if (Number.isFinite(n)) {
              cell.value = n
              cell.numFmt = '#,##0'
            } else cell.value = String(v)
          } else if (col.kind === 'datetime' || col.kind === 'date') {
            const serial = excelSerial(v as string | Date, col.kind === 'date')
            if (serial === null) cell.value = String(v)
            else {
              cell.value = serial
              cell.numFmt = col.kind === 'date' ? 'dd/mm/yyyy' : 'dd/mm/yyyy hh:mm'
            }
          } else cell.value = String(v)
        }
        cell.font = bodyFont
        cell.border = grid
        cell.alignment = { horizontal: isNumeric(col.kind) ? 'right' : 'left', vertical: 'middle' }
        if (i % 2 === 1) cell.fill = band
      })
    })

    // Totals.
    let lastRow = headerRow + sheet.rows.length
    if (cols.some((c) => c.total) && sheet.rows.length > 0) {
      lastRow += 1
      const row = ws.getRow(lastRow)
      row.height = 24
      const strong = { style: 'medium' as const, color: { argb: XLSX_BRAND } }
      cols.forEach((col, c) => {
        const cell = row.getCell(c + 1)
        if (c === 0 && !col.total) cell.value = words.total
        else if (col.total) {
          const from = `${ws.getColumn(c + 1).letter}${headerRow + 1}`
          const to = `${ws.getColumn(c + 1).letter}${headerRow + sheet.rows.length}`
          cell.value = { formula: `SUM(${from}:${to})`, result: columnTotal(col, sheet.rows) }
          cell.numFmt = '#,##0'
        }
        cell.font = font({ bold: true, color: { argb: XLSX_INK } })
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: XLSX_BRAND_SOFT } }
        cell.border = { ...grid, top: strong, bottom: strong }
        cell.alignment = { horizontal: isNumeric(col.kind) || col.total ? 'right' : 'left', vertical: 'middle' }
      })
    }

    if (cols.length > 0) {
      ws.autoFilter = {
        from: { row: headerRow, column: 1 },
        to: { row: headerRow + sheet.rows.length, column: cols.length },
      }
    }
    ws.views = [{ state: 'frozen', ySplit: headerRow, xSplit: 0, showGridLines: false }]
    ws.pageSetup.printTitlesRow = `${headerRow}:${headerRow}`
    cols.forEach((col, c) => {
      // The heading also holds the autofilter button.
      const longest = Math.max(
        col.header.length + 4,
        ...sheet.rows.slice(0, 500).map((row) => plainCell(col, row).length),
      )
      const base = col.kind === 'datetime' ? 18 : col.kind === 'date' ? 13 : Math.ceil(longest * 1.15) + 3
      ws.getColumn(c + 1).width = Math.min(Math.max(base, 10), 64)
    })
  }

  return (await book.xlsx.writeBuffer()) as ArrayBuffer
}

export async function downloadXlsx(filename: string, header: ExportHeader, sheets: AnySheet[], words: ExportWords) {
  fileSaver.save(filename, await buildXlsx(header, sheets, words))
  recordExport(filename, 'xlsx', header, sheets)
}

/**
 * Tells the server an export was made (audit.recordExport), so the activity log shows who took which data out.
 * In the background: a failure never stops the download, and outside the browser (tests) nothing is sent.
 */
function recordExport(filename: string, format: 'xlsx' | 'pdf', header: ExportHeader, sheets: AnySheet[]) {
  if (typeof window === 'undefined' || process.env.NODE_ENV === 'test') return
  const rows = sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0)
  const kind = filename.replace(/-\d{4}-\d{2}-\d{2}.*$/, '').replace(/\.(xlsx|pdf)$/, '') || header.title
  import('@/lib/trpc/client')
    .then(({ vanillaTrpc }) =>
      vanillaTrpc.audit.recordExport.mutate({
        kind: kind.slice(0, 60),
        format,
        rows,
        filters: [header.title, ...(header.lines ?? [])].slice(0, 10).map((l) => l.slice(0, 200)),
      }),
    )
    .catch(() => {})
}

export interface PdfOptions {
  orientation?: 'portrait' | 'landscape'
  /** Figures printed under the header, e.g. [['Penjualan', 'Rp 1.250.000']]. */
  summary?: [string, string][]
}

export async function downloadPdf(
  filename: string,
  header: ExportHeader,
  sheets: AnySheet[],
  words: ExportWords,
  options: PdfOptions = {},
) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: options.orientation ?? 'landscape', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 12
  const pagesToken = '{total_pages}'

  let y = margin + 2
  if (header.store) {
    doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(15, 95, 86)
    doc.text(header.store, margin, y)
    y += 6
  }
  doc.setFont('helvetica', 'bold').setFontSize(15).setTextColor(23, 32, 29)
  doc.text(header.title, margin, y)
  y += 5.5
  doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(90, 99, 96)
  for (const line of [...(header.lines ?? []), `${words.generatedAt}: ${wibDateTime(new Date())} WIB`]) {
    doc.text(line, margin, y)
    y += 4.2
  }

  if (options.summary?.length) {
    y += 1.5
    const boxWidth = (pageWidth - margin * 2 - (options.summary.length - 1) * 3) / options.summary.length
    options.summary.forEach(([label, value], i) => {
      const x = margin + i * (boxWidth + 3)
      doc.setDrawColor(222, 228, 226).setFillColor(246, 248, 247).roundedRect(x, y, boxWidth, 13, 2, 2, 'FD')
      doc
        .setFont('helvetica', 'normal')
        .setFontSize(7.5)
        .setTextColor(90, 99, 96)
        .text(label, x + 3, y + 4.6)
      doc
        .setFont('helvetica', 'bold')
        .setFontSize(11)
        .setTextColor(23, 32, 29)
        .text(value, x + 3, y + 10.2)
    })
    y += 17
  }

  sheets.forEach((sheet, index) => {
    const cols = sheet.columns.filter((c) => !c.excelOnly)
    if (sheets.length > 1) {
      if (index > 0) y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 8
      if (y > pageHeight - 30) {
        doc.addPage()
        y = margin + 2
      }
      doc
        .setFont('helvetica', 'bold')
        .setFontSize(10)
        .setTextColor(23, 32, 29)
        .text(sheet.name, margin, y + 2)
      y += 4.5
    }
    const hasTotals = cols.some((c) => c.total) && sheet.rows.length > 0
    autoTable(doc, {
      startY: y + 1,
      margin: { left: margin, right: margin, bottom: 14 },
      head: [cols.map((c) => c.header)],
      body: sheet.rows.map((row) => cols.map((c) => plainCell(c, row))),
      foot: hasTotals
        ? [
            cols.map((c, i) =>
              c.total
                ? plainCell({ ...c, value: () => columnTotal(c, sheet.rows) }, sheet.rows[0])
                : i === 0
                  ? words.total
                  : '',
            ),
          ]
        : undefined,
      showFoot: 'lastPage',
      theme: 'plain',
      styles: {
        font: 'helvetica',
        fontSize: 7.8,
        cellPadding: { top: 1.9, bottom: 1.9, left: 2, right: 2 },
        textColor: [40, 48, 45],
        overflow: 'linebreak',
      },
      headStyles: { fillColor: [241, 244, 243], textColor: [90, 99, 96], fontStyle: 'bold', fontSize: 7.2 },
      footStyles: { fillColor: [241, 244, 243], textColor: [23, 32, 29], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [250, 251, 251] },
      columnStyles: Object.fromEntries(
        cols.map((c, i) => [
          i,
          {
            halign: isNumeric(c.kind) ? 'right' : 'left',
            ...(c.pdfWidth ? { cellWidth: c.pdfWidth } : {}),
            ...(c.kind === 'datetime' ? { cellWidth: c.pdfWidth ?? 25 } : {}),
          },
        ]),
      ),
      didParseCell: (data) => {
        if (data.section !== 'body') {
          const col = cols[data.column.index]
          if (col && isNumeric(col.kind)) data.cell.styles.halign = 'right'
        }
      },
      didDrawCell: (data) => {
        if (data.section === 'head' && data.column.index === 0) {
          doc.setDrawColor(15, 95, 86).setLineWidth(0.5)
          doc.line(margin, data.cell.y + data.cell.height, pageWidth - margin, data.cell.y + data.cell.height)
        }
      },
      didDrawPage: () => {
        doc.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(120, 128, 125)
        const n = (doc as unknown as { internal: { getNumberOfPages: () => number } }).internal.getNumberOfPages()
        doc.text(`${header.title} · ${words.page} ${n} ${words.of} ${pagesToken}`, pageWidth - margin, pageHeight - 7, {
          align: 'right',
        })
        if (header.store) doc.text(header.store, margin, pageHeight - 7)
      },
    })
  })

  if (typeof doc.putTotalPages === 'function') doc.putTotalPages(pagesToken)
  doc.save(filename)
  recordExport(filename, 'pdf', header, sheets)
}

/**
 * Every row a paged list query returns, page by page, without duplicates. Pages are read newest first, so a sale made
 * during the export only pushes rows down and shows up twice at a page edge; the key drops the second copy.
 */
export async function fetchAllPages<T>(
  fetchPage: (offset: number, limit: number) => Promise<T[]>,
  key: (row: T) => string,
  { pageSize = 500, max = 20_000 }: { pageSize?: number; max?: number } = {},
): Promise<{ rows: T[]; capped: boolean }> {
  const seen = new Set<string>()
  const rows: T[] = []
  for (let offset = 0; offset < max; offset += pageSize) {
    const page = await fetchPage(offset, pageSize)
    for (const row of page) {
      const k = key(row)
      if (!seen.has(k)) {
        seen.add(k)
        rows.push(row)
      }
    }
    if (page.length < pageSize) return { rows, capped: false }
  }
  return { rows: rows.slice(0, max), capped: true }
}
