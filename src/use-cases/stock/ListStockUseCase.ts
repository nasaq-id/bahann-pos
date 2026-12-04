import { ProductRepository } from '@/domain/repositories/ProductRepository';
import { DailyStockRepository } from '@/domain/repositories/DailyStockRepository';
import { StockMovementRepository, StockMovement, StockMovementFilters } from '@/domain/repositories/StockMovementRepository';

export interface InventoryItem {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  price: number | null;
  currentStock: number;
  stockByOutlet: Array<{
    outletId: string;
    outletName: string;
    stock: number;
    lastUpdated: string;
  }>;
}

export class ListStockUseCase {
  constructor(
    private readonly productRepo: ProductRepository,
    private readonly dailyStockRepo: DailyStockRepository,
    private readonly stockMovementRepo: StockMovementRepository,
  ) {}

  async getLatest(outletId: string, productId: string) {
    return this.dailyStockRepo.getLatestByProduct(outletId, productId);
  }

  /**
   * Products whose stock is counted (TRACKED; services and other untracked items have no stock) with their current
   * level per outlet. Products are read 1000 at a time and every level in one read, so a catalogue of any size is
   * complete and the page does not make one query per product. Levels are those of `outletIds`, the outlets the
   * caller may see.
   */
  async getInventoryList(tenantId: string, outletIds: string[]): Promise<InventoryItem[]> {
    const visible = new Set(outletIds);
    const products: Awaited<ReturnType<ProductRepository['list']>>['data'] = [];
    for (let page = 1; page <= 20; page++) {
      const { data, total } = await this.productRepo.list({ tenantId, stockBehavior: 'TRACKED' }, page, 1000);
      products.push(...data);
      if (data.length < 1000 || products.length >= total) break;
    }

    const levels = (await this.dailyStockRepo.currentLevels(tenantId))
      .filter((l) => visible.has(l.outletId));
    const byProduct = new Map<string, typeof levels>();
    for (const level of levels) {
      const list = byProduct.get(level.productId) ?? [];
      list.push(level);
      byProduct.set(level.productId, list);
    }

    return products.map((product) => {
      const stockByOutlet = byProduct.get(product.id) ?? [];
      return {
        id: product.id,
        sku: product.sku,
        name: product.name,
        category: product.category,
        price: product.price,
        currentStock: stockByOutlet.reduce((sum, l) => sum + l.stock, 0),
        stockByOutlet: stockByOutlet.map((l) => ({
          outletId: l.outletId,
          outletName: l.outletName,
          stock: l.stock,
          lastUpdated: l.stockDate,
        })),
      };
    });
  }

  async getMovements(filters: StockMovementFilters): Promise<{ movements: StockMovement[]; total: number }> {
    const result = await this.stockMovementRepo.list(filters);
    return { movements: result.data, total: result.total };
  }
}
