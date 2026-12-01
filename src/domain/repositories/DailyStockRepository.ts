import { DailyStock } from '../entities/DailyStock';

export interface DailyStockWithOutlet extends DailyStock {
  outletName?: string;
}

export interface DailyStockRepository {
  save(stock: DailyStock): Promise<void>;
  /**
   * Stock in or out at an outlet today, applied to the current level under the stock lock in one database
   * transaction with its stock_movements row. Throws InsufficientStockError rather than go below zero.
   */
  recordMovement(input: {
    tenantId: string;
    outletId: string;
    productId: string;
    stockIn: number;
    stockOut: number;
    userId: string;
    /** 'receive' (goods in) or 'adjustment' (taken out by hand), kept on the stock movement. */
    kind?: 'receive' | 'adjustment';
    /** Why, or a note (supplier, invoice, "rusak"), kept on the stock movement. */
    reason?: string | null;
  }): Promise<{ previousStock: number; newStock: number }>;
  getLatestByProduct(outletId: string, productId: string): Promise<DailyStock | null>;
  getByDate(outletId: string, productId: string, date: Date): Promise<DailyStock | null>;
  getStockByProduct(productId: string, outletId?: string, tenantId?: string): Promise<DailyStockWithOutlet[]>;
}
