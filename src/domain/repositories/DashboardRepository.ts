export interface SalesSummary {
  totalRevenue: number
  transactionCount: number
  totalItemsSold: number
  /** Cost of goods sold from per-sale cost snapshots. */
  totalCogs: number
  /** Line items sold without a known cost; gross profit excludes their cost. */
  uncostedLines: number
}

export interface ExpenseSummary {
  totalExpenses: number
  expenseCount: number
}

export interface SalesTrendRow {
  saleDate: string
  revenue: number
  itemsSold: number
}

export interface TopProductRow {
  productId: string
  productName: string
  productSku: string
  totalQuantity: number
  totalRevenue: number
}

export interface LowStockItem {
  productId: string
  productName: string
  productSku: string
  productCategory: string | null
  outletId: string
  outletName: string
  currentStock: number
  date: string
}

export interface RecentTransaction {
  id: string
  transactionId: string
  productName: string
  productSku: string
  outletName: string
  cashierName: string
  date: string
  quantity: number
  revenue: number
  status: string
  totalAmount: number
  createdAt: string
}

export interface DashboardRepository {
  getSalesSummary(outletIds: string[], startDate: string, endDate: string): Promise<SalesSummary>
  getSalesTrend(outletIds: string[], startDate: string, endDate: string): Promise<SalesTrendRow[]>
  /** Non-voided operational expenses; dates are calendar days (YYYY-MM-DD), inclusive. */
  getExpenseSummary(outletIds: string[], startDate: string, endDate: string): Promise<ExpenseSummary>
  getTopProducts(outletIds: string[], startDate: string, endDate: string, limit: number): Promise<TopProductRow[]>
  getLowStock(outletIds: string[], threshold: number): Promise<LowStockItem[]>
  /**
   * `limit` counts sales, each listed once per line; `statuses` narrows them (all statuses when left out);
   * `cashierId` keeps only that cashier's sales.
   */
  getRecentTransactions(
    outletIds: string[],
    limit: number,
    startDate?: string,
    endDate?: string,
    statuses?: string[],
    cashierId?: string,
  ): Promise<RecentTransaction[]>
  getProductCount(tenantId: string): Promise<number>
  getOutletCount(tenantId: string): Promise<number>
}
