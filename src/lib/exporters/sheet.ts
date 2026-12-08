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

export async function downloadXlsx(filename: string, header: ExportHeader, sheets: AnySheet[], words: ExportWords) {
  const XLSX = await import('xlsx')
  const book = XLSX.utils.book_new()
  const generated = `${words.generatedAt}: ${wibDateTime(new Date())} WIB`

  for (const sheet of sheets) {
    const top: (string | null)[][] = []
    if (header.store) top.push([header.store])
    top.push([header.title])
    for (const line of header.lines ?? []) top.push([line])
    top.push([generated], [])
    const headerRow = top.length

    const ws = XLSX.utils.aoa_to_sheet([...top, sheet.columns.map((c) => c.header)])
    const cols = sheet.columns

    sheet.rows.forEach((row, i) => {
      cols.forEach((col, c) => {
        const address = XLSX.utils.encode_cell({ r: headerRow + 1 + i, c })
        const v = col.value(row)
        if (v === null || v === undefined || v === '') return
        if (isNumeric(col.kind)) {
          const n = Number(v)
          ws[address] = Number.isFinite(n) ? { t: 'n', v: n, z: '#,##0' } : { t: 's', v: String(v) }
        } else if (col.kind === 'datetime' || col.kind === 'date') {
          const serial = excelSerial(v as string | Date, col.kind === 'date')
          ws[address] =
            serial === null
              ? { t: 's', v: String(v) }
              : { t: 'n', v: serial, z: col.kind === 'date' ? 'dd/mm/yyyy' : 'dd/mm/yyyy hh:mm' }
        } else {
          ws[address] = { t: 's', v: String(v) }
        }
      })
    })

    let lastRow = headerRow + sheet.rows.length
    if (cols.some((c) => c.total) && sheet.rows.length > 0) {
      lastRow += 1
      cols.forEach((col, c) => {
        const address = XLSX.utils.encode_cell({ r: lastRow, c })
        if (c === 0 && !col.total) ws[address] = { t: 's', v: words.total }
        else if (col.total) {
          const from = XLSX.utils.encode_cell({ r: headerRow + 1, c })
          const to = XLSX.utils.encode_cell({ r: headerRow + sheet.rows.length, c })
          ws[address] = { t: 'n', v: columnTotal(col, sheet.rows), f: `SUM(${from}:${to})`, z: '#,##0' }
        }
      })
    }

    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastRow, c: Math.max(cols.length - 1, 0) } })
    ws['!autofilter'] = {
      ref: XLSX.utils.encode_range({
        s: { r: headerRow, c: 0 },
        e: { r: headerRow + sheet.rows.length, c: cols.length - 1 },
      }),
    }
    ws['!cols'] = cols.map((col) => {
      const longest = Math.max(col.header.length, ...sheet.rows.slice(0, 500).map((row) => plainCell(col, row).length))
      const base = col.kind === 'datetime' ? 17 : col.kind === 'date' ? 11 : longest + 2
      return { wch: Math.min(Math.max(base, 8), 60) }
    })

    XLSX.utils.book_append_sheet(book, ws, sheetName(sheet.name))
  }

  XLSX.writeFile(book, filename, { compression: true })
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
