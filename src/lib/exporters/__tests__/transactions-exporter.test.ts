import type { WorkBook, WorkSheet } from 'xlsx'
import {
  exportTransactionsPDF,
  exportTransactionsXlsx,
  netAmount,
  type ExportTransaction,
} from '@/lib/exporters/transactions-exporter'
import { fetchAllPages, fileSaver, wibDate, wibDateTime } from '@/lib/exporters/sheet'

const XLSX = jest.requireActual('xlsx') as typeof import('xlsx')
// The writer hands the finished file to fileSaver.save; read it back as Excel would.
const writeFile = jest.fn()
jest.spyOn(fileSaver, 'save').mockImplementation((filename: string, data: ArrayBuffer) => {
  writeFile(XLSX.read(new Uint8Array(data), { type: 'array', cellNF: true, cellFormula: true }), filename)
})

const save = jest.fn()
const autoTable = jest.fn()
const text = jest.fn()
jest.mock('jspdf', () => ({
  jsPDF: jest.fn().mockImplementation(() => {
    const doc: Record<string, unknown> = {
      internal: { pageSize: { getWidth: () => 297, getHeight: () => 210 }, getNumberOfPages: () => 1 },
      text: (...args: unknown[]) => {
        text(...args)
        return doc
      },
      save,
    }
    for (const m of [
      'setFont',
      'setFontSize',
      'setTextColor',
      'setDrawColor',
      'setFillColor',
      'setLineWidth',
      'roundedRect',
      'line',
      'addPage',
      'putTotalPages',
    ]) {
      doc[m] = () => doc
    }
    return doc
  }),
}))
jest.mock('jspdf-autotable', () => ({ autoTable: (...args: unknown[]) => autoTable(...args) }))

const words: Record<string, string> = {
  'transactions.export.col.id': 'No',
  'transactions.export.col.date': 'Waktu',
  'transactions.export.col.subtotal': 'Subtotal',
  'transactions.export.col.net': 'Bersih',
  'transactions.export.col.refund': 'Refund',
  'transactions.export.col.total': 'Total',
  'transactions.export.sheet.sales': 'Penjualan',
  'transactions.export.sheet.items': 'Item',
  'export.total': 'Total',
  'export.status.completed': 'Selesai',
  'export.status.voided': 'Dibatalkan',
  'dashboard.methods.cash': 'Tunai',
  'transactions.export.totalRevenue': 'Penjualan bersih',
}
const t = (key: string) => words[key] ?? key
const header = { title: 'Laporan Transaksi', store: 'Bengkel Uji', lines: ['Semua transaksi'] }

function makeTx(overrides: Partial<ExportTransaction> = {}): ExportTransaction {
  return {
    transactionId: 'TRX-001',
    createdAt: '2026-10-11T17:30:00Z',
    status: 'completed',
    paymentMethod: 'cash',
    subtotal: 50000,
    discountAmount: 0,
    taxAmount: 0,
    totalAmount: 50000,
    outlet: { name: 'Outlet Utama' },
    cashier: { name: 'Kasir 1' },
    items: [{ productName: 'Oli', productSku: 'OLI-1', quantity: 2, unitPrice: 25000, lineTotal: 50000 }],
    ...overrides,
  }
}

function cellsOfColumn(ws: WorkSheet, header: string) {
  const XLSX = jest.requireActual('xlsx')
  const rows: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true })
  const headerRow = rows.findIndex((r) => r.includes(header))
  const c = rows[headerRow].indexOf(header)
  return {
    headerRow,
    values: rows.slice(headerRow + 1).map((r) => r[c]),
    address: (r: number) => XLSX.utils.encode_cell({ r, c }),
  }
}

describe('export dates', () => {
  it('prints WIB whatever the device time zone', () => {
    expect(wibDateTime('2026-10-11T17:30:00Z')).toBe('12/10/2026 00:30')
    expect(wibDate('2026-12-01')).toBe('01/12/2026')
  })
})

describe('transactions exporter', () => {
  beforeEach(() => jest.clearAllMocks())

  it('counts only paid sales, less refunds', () => {
    expect(netAmount(makeTx({ refundAmount: 10000 }))).toBe(40000)
    expect(netAmount(makeTx({ status: 'voided' }))).toBe(0)
    expect(netAmount(makeTx({ status: 'pending' }))).toBe(0)
  })

  it('writes an Excel file with sales and item sheets, real numbers and WIB dates, and a summed net column', async () => {
    await exportTransactionsXlsx(
      [makeTx({ refundAmount: 10000 }), makeTx({ transactionId: 'TRX-002', status: 'voided', totalAmount: 99000 })],
      header,
      t,
    )

    expect(writeFile).toHaveBeenCalledTimes(1)
    const [book, filename] = writeFile.mock.calls[0] as [WorkBook, string]
    expect(filename).toMatch(/^transaksi-\d{4}-\d{2}-\d{2}\.xlsx$/)
    expect(book.SheetNames).toEqual(['Penjualan', 'Item'])

    const sales = book.Sheets.Penjualan
    expect(sales.A1.v).toBe('Bengkel Uji')
    const net = cellsOfColumn(sales, 'Bersih')
    expect(net.values.slice(0, 2)).toEqual([40000, 0])
    const netCell = sales[net.address(net.headerRow + 1)]
    expect(netCell).toMatchObject({ t: 'n', v: 40000, z: '#,##0' })
    const totalCell = sales[net.address(net.headerRow + 3)]
    expect(totalCell.v).toBe(40000)
    expect(totalCell.f).toMatch(/^SUM\(/)
    expect(sales['!autofilter']).toBeDefined()

    const date = cellsOfColumn(sales, 'Waktu')
    const dateCell = sales[date.address(date.headerRow + 1)]
    expect(dateCell.z).toBe('dd/mm/yyyy hh:mm')
    // 12 Oct 2026 00:30 WIB as an Excel serial day
    expect(dateCell.v).toBeCloseTo(Date.UTC(2026, 9, 12, 0, 30) / 86_400_000 + 25_569, 6)

    const items = book.Sheets.Item
    expect(cellsOfColumn(items, 'No').values).toEqual(['TRX-001', 'TRX-002'])
  })

  it('builds a PDF with a summary, without the Excel-only columns', async () => {
    await exportTransactionsPDF(
      [makeTx(), makeTx({ transactionId: 'TRX-002', status: 'voided', totalAmount: 99000 })],
      header,
      t,
    )

    const options = autoTable.mock.calls[0][1]
    expect(options.body).toHaveLength(2)
    expect(options.body[1][0]).toBe('TRX-002')
    expect(options.head[0]).not.toContain('Subtotal')
    expect(options.foot[0].some((s: string) => /Rp\s?50\.000/.test(s))).toBe(true)
    const printed = text.mock.calls.map((c) => String(c[0]))
    expect(printed).toContain('Penjualan bersih')
    expect(printed.some((s) => /Rp\s?50\.000/.test(s))).toBe(true)
    expect(save).toHaveBeenCalledWith(expect.stringMatching(/^transaksi-.*\.pdf$/))
  })
})

describe('fetchAllPages', () => {
  it('reads every page and drops a row seen twice at a page edge', async () => {
    const data = Array.from({ length: 7 }, (_, i) => ({ id: String(i) }))
    const pages = [data.slice(0, 3), data.slice(2, 5), data.slice(5, 7)]
    const fetchPage = jest.fn(async (offset: number) => pages[offset / 3] ?? [])
    const { rows, capped } = await fetchAllPages(fetchPage, (r) => r.id, { pageSize: 3 })
    expect(rows.map((r) => r.id)).toEqual(['0', '1', '2', '3', '4', '5', '6'])
    expect(capped).toBe(false)
  })

  it('says when it stopped at the cap', async () => {
    let n = 0
    const { rows, capped } = await fetchAllPages(
      async (_o, limit) => Array.from({ length: limit }, () => ({ id: String(n++) })),
      (r) => r.id,
      { pageSize: 2, max: 4 },
    )
    expect(rows).toHaveLength(4)
    expect(capped).toBe(true)
  })
})
