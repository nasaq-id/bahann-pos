import { DashboardUseCase } from '@/use-cases/dashboard/DashboardUseCase'
import type { DashboardRepository } from '@/domain/repositories/DashboardRepository'

function makeRepo(overrides: Partial<DashboardRepository> = {}): jest.Mocked<DashboardRepository> {
  return {
    getSalesSummary: jest.fn().mockResolvedValue({
      totalRevenue: 1_000_000,
      transactionCount: 4,
      totalItemsSold: 9,
      totalCogs: 400_000,
      uncostedLines: 0,
    }),
    getExpenseSummary: jest.fn().mockResolvedValue({ totalExpenses: 250_000, expenseCount: 2 }),
    getSalesTrend: jest.fn().mockResolvedValue([]),
    getTopProducts: jest.fn().mockResolvedValue([]),
    getLowStock: jest.fn().mockResolvedValue([]),
    getRecentTransactions: jest.fn().mockResolvedValue([]),
    getProductCount: jest.fn().mockResolvedValue(3),
    getOutletCount: jest.fn().mockResolvedValue(1),
    ...overrides,
  } as jest.Mocked<DashboardRepository>
}

describe('DashboardUseCase.getStats', () => {
  it('reports revenue as gross sales, then gross and operating profit', async () => {
    const repo = makeRepo()
    const stats = await new DashboardUseCase(repo).getStats(['outlet-1'], 'tenant-1', 7)

    expect(stats.totalRevenue).toBe(1_000_000)
    expect(stats.totalCogs).toBe(400_000)
    expect(stats.grossProfit).toBe(600_000)
    expect(stats.totalExpenses).toBe(250_000)
    expect(stats.expenseCount).toBe(2)
    expect(stats.operatingProfit).toBe(350_000)
    expect(stats.profitMargin).toBeCloseTo(35)
  })

  it('passes through how many sold items had no cost price', async () => {
    const repo = makeRepo({
      getSalesSummary: jest.fn().mockResolvedValue({
        totalRevenue: 500_000,
        transactionCount: 2,
        totalItemsSold: 3,
        totalCogs: 0,
        uncostedLines: 3,
      }),
    })
    const stats = await new DashboardUseCase(repo).getStats(['outlet-1'], 'tenant-1', 7)

    expect(stats.uncostedLines).toBe(3)
    expect(stats.grossProfit).toBe(500_000)
  })

  it('queries sales and expenses over the same WIB business days', async () => {
    const repo = makeRepo()
    await new DashboardUseCase(repo).getStats(['outlet-1'], 'tenant-1', 7)

    const [, salesStart, salesEnd] = repo.getSalesSummary.mock.calls[0]
    const [outletIds, expenseStart, expenseEnd] = repo.getExpenseSummary.mock.calls[0]
    expect(outletIds).toEqual(['outlet-1'])
    expect(salesStart).toBe(`${expenseStart}T00:00:00+07:00`)
    expect(salesEnd).toBe(`${expenseEnd}T23:59:59.999+07:00`)
    expect(expenseStart).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('shows a loss and no margin when expenses exceed zero revenue', async () => {
    const repo = makeRepo({
      getSalesSummary: jest
        .fn()
        .mockResolvedValue({ totalRevenue: 0, transactionCount: 0, totalItemsSold: 0, totalCogs: 0, uncostedLines: 0 }),
    })
    const stats = await new DashboardUseCase(repo).getStats(['outlet-1'], 'tenant-1', 1)

    expect(stats.operatingProfit).toBe(-250_000)
    expect(stats.profitMargin).toBeNull()
  })

  it('skips expense queries when the user has no outlets', async () => {
    const repo = makeRepo()
    const stats = await new DashboardUseCase(repo).getStats([], 'tenant-1', 7)

    expect(repo.getExpenseSummary).not.toHaveBeenCalled()
    expect(stats.totalExpenses).toBe(0)
    expect(stats.operatingProfit).toBe(0)
  })
})

describe('DashboardUseCase.getRecentTransactions', () => {
  it('passes the statuses to narrow to, and asks nothing without outlets', async () => {
    const repo = makeRepo()
    const useCase = new DashboardUseCase(repo)
    await useCase.getRecentTransactions(['outlet-1'], 10, 7, ['completed'])
    expect(repo.getRecentTransactions).toHaveBeenCalledWith(
      ['outlet-1'],
      10,
      expect.any(String),
      expect.any(String),
      ['completed'],
      undefined,
    )
    await expect(useCase.getRecentTransactions([], 10)).resolves.toEqual([])
    expect(repo.getRecentTransactions).toHaveBeenCalledTimes(1)
  })

  it("narrows to one cashier's sales when asked", async () => {
    const repo = makeRepo()
    await new DashboardUseCase(repo).getRecentTransactions(['outlet-1'], 5, undefined, ['completed'], 'cashier-1')
    expect(repo.getRecentTransactions).toHaveBeenCalledWith(
      ['outlet-1'],
      5,
      expect.any(String),
      expect.any(String),
      ['completed'],
      'cashier-1',
    )
  })
})

describe('DashboardUseCase with a chosen date span', () => {
  it('reads sales and expenses over the chosen WIB days, both ends included', async () => {
    const repo = makeRepo()
    await new DashboardUseCase(repo).getStats(['outlet-1'], 'tenant-1', { from: '2026-11-01', to: '2026-11-30' })

    const [, salesStart, salesEnd] = repo.getSalesSummary.mock.calls[0]
    const [, expenseStart, expenseEnd] = repo.getExpenseSummary.mock.calls[0]
    expect(salesStart).toBe('2026-11-01T00:00:00+07:00')
    expect(salesEnd).toBe('2026-11-30T23:59:59.999+07:00')
    expect([expenseStart, expenseEnd]).toEqual(['2026-11-01', '2026-11-30'])
  })

  it('swaps a span given the wrong way round', async () => {
    const repo = makeRepo()
    await new DashboardUseCase(repo).getStats(['outlet-1'], 'tenant-1', { from: '2026-11-30', to: '2026-11-01' })
    expect(repo.getExpenseSummary.mock.calls[0].slice(1)).toEqual(['2026-11-01', '2026-11-30'])
  })

  it('gives the trend one point for every day of the span, sales or not', async () => {
    const repo = makeRepo({
      getSalesTrend: jest.fn().mockResolvedValue([{ saleDate: '2026-11-03', revenue: 150_000, itemsSold: 2 }]),
    })
    const trend = await new DashboardUseCase(repo).getSalesTrend(['outlet-1'], { from: '2026-11-01', to: '2026-11-05' })

    expect(trend.map((p) => p.date)).toEqual(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'])
    expect(trend.find((p) => p.date === '2026-11-03')).toEqual({ date: '2026-11-03', revenue: 150_000, itemsSold: 2 })
    expect(trend.filter((p) => p.revenue === 0)).toHaveLength(4)
  })
})
