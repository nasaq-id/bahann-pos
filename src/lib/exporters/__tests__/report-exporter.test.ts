import type { WorkBook } from 'xlsx'
import { exportReportXlsx, periodLine, type ReportData } from '@/lib/exporters/report-exporter'
import { fileSaver } from '@/lib/exporters/sheet'

const XLSX = jest.requireActual('xlsx') as typeof import('xlsx')
// The writer hands the finished file to fileSaver.save; read it back as Excel would.
const writeFile = jest.fn()
jest.spyOn(fileSaver, 'save').mockImplementation((filename: string, data: ArrayBuffer) => {
  writeFile(XLSX.read(new Uint8Array(data), { type: 'array', cellNF: true, cellFormula: true }), filename)
})

const t = (key: string) => key

const data: ReportData = {
  stats: {
    totalRevenue: 300000,
    transactionCount: 3,
    totalItemsSold: 5,
    totalCogs: 120000,
    uncostedLines: 2,
    grossProfit: 180000,
    totalExpenses: 50000,
    operatingProfit: 130000,
  },
  salesTrend: [
    { date: '2026-11-30', revenue: 100000, itemsSold: 2 },
    { date: '2026-12-01', revenue: 200000, itemsSold: 3 },
  ],
  topProducts: [
    { productName: 'Oli', productSku: 'OLI-1', totalQuantity: 3, totalRevenue: 225000 },
    { productName: 'Servis', productSku: 'N/A', totalQuantity: 2, totalRevenue: 75000 },
  ],
}

describe('report exporter', () => {
  it('describes the period in WIB dates', () => {
    expect(periodLine(7, t, '2026-12-01')).toBe('reports.export.period: 25/11/2026 – 01/12/2026')
    expect(periodLine(0, t, '2026-12-01')).toBe('reports.export.period: reports.export.allTime')
    expect(periodLine({ from: '2026-11-01', to: '2026-11-30' }, t)).toBe(
      'reports.export.period: 01/11/2026 – 30/11/2026',
    )
  })

  it('writes summary, daily and product sheets with totals and shares, and warns about missing cost prices', async () => {
    await exportReportXlsx(data, { title: 'Laporan', lines: ['p'] }, t)
    const book = writeFile.mock.calls[0][0] as WorkBook
    expect(book.SheetNames).toEqual([
      'reports.export.sheet.summary',
      'reports.export.sheet.daily',
      'reports.export.sheet.products',
    ])

    const rows = (name: string): unknown[][] => XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true })
    expect(rows('reports.export.sheet.summary').flat()).toContain('reports.export.uncosted')

    const daily = rows('reports.export.sheet.daily')
    expect(daily[daily.length - 1]).toEqual(['export.total', 300000, 5])

    const products = rows('reports.export.sheet.products')
    const oli = products.find((r) => r[1] === 'Oli')!
    expect(oli).toEqual([1, 'Oli', 'OLI-1', 3, 225000, '75,0%'])
    expect(products.find((r) => r[1] === 'Servis')![2]).toBeUndefined()
  })
})
