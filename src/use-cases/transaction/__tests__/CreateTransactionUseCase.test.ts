import { CreateTransactionUseCase } from '@/use-cases/transaction/CreateTransactionUseCase';
import { DomainException, InsufficientStockError } from '@/domain/errors/DomainException';

const product = (overrides: Record<string, unknown> = {}) => ({
  id: 'prod-1', sku: 'AQUA', name: 'Air Mineral', price: 5000, cost_price: 3000,
  stock_behavior: 'TRACKED', tenant_id: 'tenant-1', ...overrides,
});

function makeUseCase({ stockAkhir = 18 as number | null, products = [product()] } = {}) {
  const stored = {
    id: 'tx-1', transactionId: 'TRX-1', tenantId: 'tenant-1', outletId: 'outlet-1', status: 'completed', totalAmount: 10000,
    items: [], createdAt: new Date(),
  };
  const transactionRepo = {
    createSale: jest.fn().mockResolvedValue({ id: 'tx-1', replayed: false, shortages: [] }),
    finalizeSale: jest.fn().mockResolvedValue({ alreadyCompleted: false, shortages: [] }),
    voidSale: jest.fn().mockResolvedValue('completed'),
    findByTransactionId: jest.fn().mockResolvedValue(null),
    findById: jest.fn().mockResolvedValue(stored),
  };
  const dailyStockRepo = {
    getLatestByProduct: jest.fn().mockResolvedValue(
      stockAkhir === null ? null : { id: 'stock-1', stockAwal: 20, stockIn: 0, stockOut: 2, stockAkhir, createdAt: new Date() },
    ),
  };
  const productRepo = { getByIds: jest.fn().mockResolvedValue(products) };
  const useCase = new CreateTransactionUseCase(transactionRepo as never, dailyStockRepo as never, productRepo as never);
  return { useCase, transactionRepo, dailyStockRepo, stored };
}

const baseInput = {
  tenantId: 'tenant-1', outletId: 'outlet-1', cashierId: 'user-1',
  paymentMethod: 'cash' as const, discountAmount: 0, planLimit: null, currentMonthCount: 0,
};

describe('CreateTransactionUseCase stock check', () => {
  it('refuses a pending (POS checkout) sale that exceeds stock before writing anything, naming the product', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 18 });

    const sale = useCase.execute({ ...baseInput, status: 'pending', amountPaid: 0, items: [{ productId: 'prod-1', quantity: 50 }] });
    await expect(sale).rejects.toBeInstanceOf(DomainException);
    await expect(sale).rejects.toThrow('Insufficient stock for "Air Mineral": 18 available, 50 requested');
    expect(transactionRepo.createSale).not.toHaveBeenCalled();
  });

  it('adds up two lines of the same product before checking', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 5 });

    await expect(useCase.execute({
      ...baseInput, status: 'pending', amountPaid: 0, items: [{ productId: 'prod-1', quantity: 3 }, { productId: 'prod-1', quantity: 3 }],
    })).rejects.toBeInstanceOf(InsufficientStockError);
    expect(transactionRepo.createSale).not.toHaveBeenCalled();
  });

  it('writes a sale within stock in one call, without allowing a shortfall', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 18 });

    await useCase.execute({ ...baseInput, status: 'pending', amountPaid: 0, items: [{ productId: 'prod-1', quantity: 5 }] });

    expect(transactionRepo.createSale).toHaveBeenCalledTimes(1);
    expect(transactionRepo.createSale.mock.calls[0][0]).toEqual(expect.objectContaining({ status: 'pending', amountPaid: 0 }));
    expect(transactionRepo.createSale.mock.calls[0][2]).toBe(false);
  });

  it('does not check stock for untracked items or products with no stock record', async () => {
    const untracked = makeUseCase({ products: [product({ stock_behavior: 'UNTRACKED' })] });
    await untracked.useCase.execute({ ...baseInput, status: 'pending', amountPaid: 0, items: [{ productId: 'prod-1', quantity: 500 }] });
    expect(untracked.dailyStockRepo.getLatestByProduct).not.toHaveBeenCalled();

    const unrecorded = makeUseCase({ stockAkhir: null });
    await unrecorded.useCase.execute({ ...baseInput, status: 'pending', amountPaid: 0, items: [{ productId: 'prod-1', quantity: 500 }] });
    expect(unrecorded.transactionRepo.createSale).toHaveBeenCalled();
  });

  it('lets an offline sale that was already paid through, for the database to take what is left', async () => {
    const { useCase, transactionRepo, dailyStockRepo } = makeUseCase({ stockAkhir: 1 });

    await useCase.execute({ ...baseInput, amountPaid: 50000, allowShortStock: true, items: [{ productId: 'prod-1', quantity: 5 }] });

    expect(dailyStockRepo.getLatestByProduct).not.toHaveBeenCalled();
    expect(transactionRepo.createSale.mock.calls[0][2]).toBe(true);
  });

  it('names the product when the database finds the stock short under its lock', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 18 });
    transactionRepo.createSale.mockRejectedValueOnce(new InsufficientStockError('prod-1', 1, 2));

    await expect(useCase.execute({ ...baseInput, amountPaid: 10000, items: [{ productId: 'prod-1', quantity: 2 }] }))
      .rejects.toThrow('Insufficient stock for "Air Mineral": 1 available, 2 requested');
  });

  it('snapshots the product cost price on each sold item', async () => {
    const { useCase, transactionRepo } = makeUseCase();

    await useCase.execute({ ...baseInput, amountPaid: 10000, items: [{ productId: 'prod-1', quantity: 2 }] });

    expect(transactionRepo.createSale.mock.calls[0][1]).toEqual([
      expect.objectContaining({ productId: 'prod-1', quantity: 2, unitPrice: 5000, lineTotal: 10000, unitCost: 3000 }),
    ]);
  });
});

describe('CreateTransactionUseCase replays', () => {
  it('returns a sale the database already had as replayed', async () => {
    const { useCase, transactionRepo } = makeUseCase();
    transactionRepo.createSale.mockResolvedValueOnce({ id: 'tx-1', replayed: true, shortages: [] });

    const result = await useCase.execute({ ...baseInput, transactionId: 'TRX-1', amountPaid: 10000, items: [{ productId: 'prod-1', quantity: 2 }] });

    expect(result).toMatchObject({ replayed: true, transactionId: 'TRX-1' });
  });

  it('refuses a transaction id already used at another outlet', async () => {
    const { useCase, transactionRepo, stored } = makeUseCase();
    transactionRepo.createSale.mockResolvedValueOnce({ id: 'tx-1', replayed: true, shortages: [] });
    transactionRepo.findById.mockResolvedValueOnce({ ...stored, outletId: 'outlet-2' });

    await expect(useCase.execute({ ...baseInput, transactionId: 'TRX-1', amountPaid: 10000, items: [{ productId: 'prod-1', quantity: 2 }] }))
      .rejects.toThrow('Transaction ID conflict');
  });
});

describe('CreateTransactionUseCase finalize and void', () => {
  it('completes a pending sale in one call and returns it reloaded', async () => {
    const { useCase, transactionRepo, stored } = makeUseCase();

    await expect(useCase.finalizePendingTransaction({ tenantId: 'tenant-1', transactionId: 'tx-1', amountPaid: 10000, actorId: 'user-2' }))
      .resolves.toBe(stored);
    expect(transactionRepo.finalizeSale).toHaveBeenCalledWith('tenant-1', 'tx-1', 10000, 'user-2');
  });

  it('voids through the database and reports the previous status', async () => {
    const { useCase, transactionRepo } = makeUseCase();

    await expect(useCase.voidSale({ tenantId: 'tenant-1', transactionId: 'tx-1', reason: 'salah input', voidedBy: 'user-2', approvalId: 'appr-1' }))
      .resolves.toBe('completed');
    expect(transactionRepo.voidSale).toHaveBeenCalledWith('tenant-1', 'tx-1', 'salah input', 'user-2', 'appr-1');
  });
});

describe('CreateTransactionUseCase prices', () => {
  const labour = product({ id: 'svc-1', sku: 'JASA', name: 'Jasa Servis', price: 50000, stock_behavior: 'UNTRACKED' });

  it('charges the list price even when the client sends another price', async () => {
    const { useCase, transactionRepo } = makeUseCase({ products: [labour] });
    await useCase.execute({ ...baseInput, status: 'pending', amountPaid: 0, items: [{ productId: 'svc-1', quantity: 1, unitPrice: 1 }] });
    expect(transactionRepo.createSale.mock.calls[0][0]).toEqual(expect.objectContaining({ subtotal: 50000 }));
  });

  it('charges the price agreed on a service note', async () => {
    const { useCase, transactionRepo } = makeUseCase({ products: [labour] });
    await useCase.execute({ ...baseInput, status: 'pending', amountPaid: 0, items: [{ productId: 'svc-1', quantity: 1, agreedUnitPrice: 45000 }] });
    expect(transactionRepo.createSale.mock.calls[0][0]).toEqual(expect.objectContaining({ subtotal: 45000 }));
  });
});

describe('CreateTransactionUseCase manual discounts', () => {
  const pending = { ...baseInput, status: 'pending' as const, amountPaid: 0 };

  it('sells a line below its price only with a reason, and records both prices', async () => {
    const { useCase, transactionRepo } = makeUseCase();
    await expect(useCase.execute({
      ...pending, items: [{ productId: 'prod-1', quantity: 2, priceOverride: { unitPrice: 4000 } }],
    })).rejects.toMatchObject({ code: 'DISCOUNT_REASON_REQUIRED' });

    await useCase.execute({
      ...pending, items: [{ productId: 'prod-1', quantity: 2, priceOverride: { unitPrice: 4000, reason: 'DAMAGED', note: 'segel sobek' } }],
    });
    expect(transactionRepo.createSale.mock.calls[0][0]).toEqual(expect.objectContaining({ subtotal: 8000 }));
    expect(transactionRepo.createSale.mock.calls.at(-1)[1]).toEqual([expect.objectContaining({
      unitPrice: 4000, listPrice: 5000, discountReason: 'DAMAGED', discountNote: 'segel sobek',
    })]);
  });

  it('ignores an override that is not below the catalogue price', async () => {
    const { useCase, transactionRepo } = makeUseCase();
    await useCase.execute({ ...pending, items: [{ productId: 'prod-1', quantity: 1, priceOverride: { unitPrice: 9000, reason: 'OTHER' } }] });
    expect(transactionRepo.createSale.mock.calls.at(-1)[1]).toEqual([expect.objectContaining({ unitPrice: 5000, discountReason: null })]);
  });

  it('adds an amount off the sale to the promo discount, with its reason', async () => {
    const { useCase, transactionRepo } = makeUseCase();
    await useCase.execute({
      ...pending, discountAmount: 1000, items: [{ productId: 'prod-1', quantity: 2 }],
      manualDiscount: { amount: 500, reason: 'ROUNDING' },
    });
    expect(transactionRepo.createSale.mock.calls[0][0]).toEqual(expect.objectContaining({
      subtotal: 10000, discountAmount: 1500, manualDiscount: 500, discountReason: 'ROUNDING', totalAmount: 8500,
    }));
  });

  it('refuses an amount off larger than what is left to pay', async () => {
    const { useCase, transactionRepo } = makeUseCase();
    await expect(useCase.execute({
      ...pending, discountAmount: 6000, items: [{ productId: 'prod-1', quantity: 2 }],
      manualDiscount: { amount: 5000, reason: 'OWNER_POLICY' },
    })).rejects.toMatchObject({ code: 'DISCOUNT_TOO_LARGE' });
    expect(transactionRepo.createSale).not.toHaveBeenCalled();
  });

  it("keeps a service note's reason for its agreed price", async () => {
    const { useCase, transactionRepo } = makeUseCase();
    await useCase.execute({
      ...pending, items: [{ productId: 'prod-1', quantity: 1, agreedUnitPrice: 4500, agreedReason: { reason: 'OWNER_POLICY', note: null } }],
    });
    expect(transactionRepo.createSale.mock.calls.at(-1)[1]).toEqual([expect.objectContaining({
      unitPrice: 4500, listPrice: 5000, discountReason: 'OWNER_POLICY',
    })]);
  });
});
