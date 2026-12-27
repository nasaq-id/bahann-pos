import { CreateTransactionUseCase } from '@/use-cases/transaction/CreateTransactionUseCase'
import { DomainException, InsufficientStockError } from '@/domain/errors/DomainException'

const product = (overrides: Record<string, unknown> = {}) => ({
  id: 'prod-1',
  sku: 'AQUA',
  name: 'Air Mineral',
  price: 5000,
  cost_price: 3000,
  stock_behavior: 'TRACKED',
  tenant_id: 'tenant-1',
  ...overrides,
})

const sale = (overrides: Record<string, unknown> = {}) => ({
  id: 'tx-1',
  replayed: false,
  shortages: [],
  paymentId: 'pay-1',
  paymentStatus: 'paid',
  amount: 10000,
  loyalty: null,
  ...overrides,
})

type Ledger = { before: Record<string, unknown> | null; after: Record<string, unknown>[] }
const move = (previousStock: number, newStock: number, userId: string | null = 'someone', referenceType = 'sale') => ({
  previousStock,
  newStock,
  userId,
  referenceType,
})

function makeUseCase({
  stockAkhir = 18 as number | null,
  products = [product()],
  ledger = { before: null, after: [] } as Ledger,
} = {}) {
  const stored = {
    id: 'tx-1',
    transactionId: 'TRX-1',
    tenantId: 'tenant-1',
    outletId: 'outlet-1',
    status: 'completed',
    totalAmount: 10000,
    items: [],
    createdAt: new Date(),
  }
  const transactionRepo = {
    checkout: jest.fn().mockResolvedValue(sale()),
    replayCheckout: jest.fn().mockResolvedValue(sale({ replayed: true })),
    confirmPayment: jest
      .fn()
      .mockResolvedValue({ alreadyPaid: false, transactionId: 'tx-1', shortages: [], loyalty: null }),
    voidSale: jest.fn().mockResolvedValue('completed'),
    findByTransactionId: jest.fn().mockResolvedValue(null),
    findById: jest.fn().mockResolvedValue(stored),
  }
  const dailyStockRepo = {
    getLatestByProduct: jest
      .fn()
      .mockResolvedValue(
        stockAkhir === null
          ? null
          : { id: 'stock-1', stockAwal: 20, stockIn: 0, stockOut: 2, stockAkhir, createdAt: new Date() },
      ),
  }
  const productRepo = { getByIds: jest.fn().mockResolvedValue(products) }
  const promotions = {
    validate: jest.fn().mockResolvedValue({ discountAmount: 1000, promoId: 'promo-1' }),
    priceForOfflineSale: jest.fn().mockResolvedValue({ discountAmount: 1000, promoId: 'promo-1' }),
  }
  const stockLedger = { ledgerSince: jest.fn().mockResolvedValue(ledger) }
  const useCase = new CreateTransactionUseCase(
    transactionRepo as never,
    dailyStockRepo as never,
    productRepo as never,
    promotions,
    stockLedger as never,
  )
  return { useCase, transactionRepo, dailyStockRepo, stored, promotions, stockLedger }
}

const baseInput = {
  tenantId: 'tenant-1',
  outletId: 'outlet-1',
  cashierId: 'user-1',
  paymentMethod: 'cash' as const,
  planLimit: null,
  currentMonthCount: 0,
  payment: { instant: true, methodCode: 'cash', paymentMethodId: null },
}

const qris = { instant: false, methodCode: 'qris', paymentMethodId: 'pm-1' }

describe('CreateTransactionUseCase stock check', () => {
  it('refuses a pending (POS checkout) sale that exceeds stock before writing anything, naming the product', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 18 })

    const sale = useCase.execute({ ...baseInput, payment: qris, items: [{ productId: 'prod-1', quantity: 50 }] })
    await expect(sale).rejects.toBeInstanceOf(DomainException)
    await expect(sale).rejects.toThrow('Insufficient stock for "Air Mineral": 18 available, 50 requested')
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('adds up two lines of the same product before checking', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 5 })

    await expect(
      useCase.execute({
        ...baseInput,
        payment: qris,
        items: [
          { productId: 'prod-1', quantity: 3 },
          { productId: 'prod-1', quantity: 3 },
        ],
      }),
    ).rejects.toBeInstanceOf(InsufficientStockError)
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('writes a sale within stock in one call, without allowing a shortfall', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 18 })

    await useCase.execute({ ...baseInput, payment: qris, items: [{ productId: 'prod-1', quantity: 5 }] })

    expect(transactionRepo.checkout).toHaveBeenCalledTimes(1)
    expect(transactionRepo.checkout.mock.calls[0][0].transaction).toEqual(
      expect.objectContaining({ status: 'pending', amountPaid: 0 }),
    )
    expect(transactionRepo.checkout.mock.calls[0][0].allowShortStock).toBe(false)
  })

  it('does not check stock for untracked items', async () => {
    const untracked = makeUseCase({ products: [product({ stock_behavior: 'UNTRACKED' })] })
    await untracked.useCase.execute({ ...baseInput, payment: qris, items: [{ productId: 'prod-1', quantity: 500 }] })
    expect(untracked.dailyStockRepo.getLatestByProduct).not.toHaveBeenCalled()
  })

  it('refuses a tracked product never counted at the outlet: its stock has to be filled in first', async () => {
    const unrecorded = makeUseCase({ stockAkhir: null })
    await expect(
      unrecorded.useCase.execute({ ...baseInput, payment: qris, items: [{ productId: 'prod-1', quantity: 1 }] }),
    ).rejects.toThrow(InsufficientStockError)
    expect(unrecorded.transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('refuses an offline sale of a product never counted, unless stock was filled in since the shift opened', async () => {
    const never = makeUseCase({ stockAkhir: null, ledger: { before: null, after: [] } })
    await expect(
      never.useCase.execute({ ...offlineSale, items: [{ productId: 'prod-1', quantity: 1 }] }),
    ).rejects.toThrow(InsufficientStockError)
    expect(never.transactionRepo.checkout).not.toHaveBeenCalled()
  })

  const shift = { openedAt: new Date(Date.now() - 60 * 60_000), closedAt: null }
  const offlineSale = {
    ...baseInput,
    amountPaid: 50000,
    occurredAt: new Date(Date.now() - 10 * 60_000),
    offlineShift: shift,
    allowShortStock: true,
  }

  it('lets an offline sale go short when other cashiers took the stock while the device was offline', async () => {
    // 6 when the shift opened, someone else sold 5 since: 1 left, but this cashier could have seen 6.
    const { useCase, transactionRepo, stockLedger } = makeUseCase({
      stockAkhir: 1,
      ledger: { before: move(10, 6), after: [move(6, 1, 'other-cashier')] },
    })

    await useCase.execute({ ...offlineSale, items: [{ productId: 'prod-1', quantity: 5 }] })

    expect(stockLedger.ledgerSince).toHaveBeenCalledWith('tenant-1', 'outlet-1', 'prod-1', shift.openedAt)
    expect(transactionRepo.checkout.mock.calls[0][0].allowShortStock).toBe(true)
  })

  it('refuses an offline sale of more than the stock its cashier could ever have seen', async () => {
    // 1 when the shift opened and nothing came in: "offline" cannot sell 2.
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 1, ledger: { before: move(3, 1), after: [] } })

    await expect(
      useCase.execute({ ...offlineSale, items: [{ productId: 'prod-1', quantity: 2 }] }),
    ).rejects.toBeInstanceOf(InsufficientStockError)
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it("counts the cashier's own sales since the shift opened, and goods that came in", async () => {
    // 4 at open, this cashier sold 3 (online or offline), 2 came in: 3 seen at most.
    const ledger = { before: move(0, 4), after: [move(4, 1, 'user-1'), move(1, 3, 'clerk', 'receive')] }
    const within = makeUseCase({ stockAkhir: 0, ledger })
    await within.useCase.execute({ ...offlineSale, items: [{ productId: 'prod-1', quantity: 3 }] })
    expect(within.transactionRepo.checkout.mock.calls[0][0].allowShortStock).toBe(true)

    const past = makeUseCase({ stockAkhir: 0, ledger })
    await expect(
      past.useCase.execute({ ...offlineSale, items: [{ productId: 'prod-1', quantity: 4 }] }),
    ).rejects.toBeInstanceOf(InsufficientStockError)
  })

  it('never lets a sale that only says it was offline go short without a shift to measure from', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 1 })
    await expect(
      useCase.execute({ ...offlineSale, offlineShift: null, items: [{ productId: 'prod-1', quantity: 5 }] }),
    ).rejects.toBeInstanceOf(InsufficientStockError)
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('does not read the history when an offline sale is within stock', async () => {
    const { useCase, transactionRepo, stockLedger } = makeUseCase({ stockAkhir: 18 })
    await useCase.execute({ ...offlineSale, items: [{ productId: 'prod-1', quantity: 5 }] })
    expect(stockLedger.ledgerSince).not.toHaveBeenCalled()
    expect(transactionRepo.checkout).toHaveBeenCalled()
  })

  it('names the product when the database finds the stock short under its lock', async () => {
    const { useCase, transactionRepo } = makeUseCase({ stockAkhir: 18 })
    transactionRepo.checkout.mockRejectedValueOnce(new InsufficientStockError('prod-1', 1, 2))

    await expect(
      useCase.execute({ ...baseInput, amountPaid: 10000, items: [{ productId: 'prod-1', quantity: 2 }] }),
    ).rejects.toThrow('Insufficient stock for "Air Mineral": 1 available, 2 requested')
  })

  it('snapshots the product cost price on each sold item', async () => {
    const { useCase, transactionRepo } = makeUseCase()

    await useCase.execute({ ...baseInput, amountPaid: 10000, items: [{ productId: 'prod-1', quantity: 2 }] })

    expect(transactionRepo.checkout.mock.calls[0][0].items).toEqual([
      expect.objectContaining({ productId: 'prod-1', quantity: 2, unitPrice: 5000, lineTotal: 10000, unitCost: 3000 }),
    ])
  })
})

describe('CreateTransactionUseCase replays', () => {
  it('returns a sale the database already had as replayed', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    transactionRepo.checkout.mockResolvedValueOnce(sale({ replayed: true }))

    const result = await useCase.execute({
      ...baseInput,
      transactionId: 'TRX-1',
      amountPaid: 10000,
      items: [{ productId: 'prod-1', quantity: 2 }],
    })

    expect(result).toMatchObject({ replayed: true, transactionId: 'TRX-1' })
  })

  it('refuses a transaction id already used at another outlet', async () => {
    const { useCase, transactionRepo, stored } = makeUseCase()
    transactionRepo.checkout.mockResolvedValueOnce(sale({ replayed: true }))
    transactionRepo.findById.mockResolvedValueOnce({ ...stored, outletId: 'outlet-2' })

    await expect(
      useCase.execute({
        ...baseInput,
        transactionId: 'TRX-1',
        amountPaid: 10000,
        items: [{ productId: 'prod-1', quantity: 2 }],
      }),
    ).rejects.toThrow('Transaction ID conflict')
  })
})

describe('CreateTransactionUseCase checkout', () => {
  it('prices a promo code on the server from the cart, not from the client', async () => {
    const { useCase, transactionRepo, promotions } = makeUseCase()

    await useCase.execute({
      ...baseInput,
      amountPaid: 9000,
      promotion: { code: 'HEMAT' },
      items: [{ productId: 'prod-1', quantity: 2 }],
    })

    expect(promotions.validate).toHaveBeenCalledWith({ code: 'HEMAT', cartTotal: 10000 }, 'tenant-1')
    const write = transactionRepo.checkout.mock.calls[0][0]
    expect(write.promotion).toEqual({ promotionId: 'promo-1', discount: 1000, enforceLimit: true })
    expect(write.transaction).toEqual(
      expect.objectContaining({ discountAmount: 1000, totalAmount: 9000, status: 'completed' }),
    )
  })

  it('answers an existing sale number with the stored checkout and writes nothing', async () => {
    const { useCase, transactionRepo, stored } = makeUseCase()
    transactionRepo.findByTransactionId.mockResolvedValueOnce(stored)

    const result = await useCase.execute({
      ...baseInput,
      transactionId: 'TRX-1',
      amountPaid: 10000,
      items: [{ productId: 'prod-1', quantity: 2 }],
    })

    expect(transactionRepo.findByTransactionId).toHaveBeenCalledWith('tenant-1', 'TRX-1')
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
    expect(transactionRepo.replayCheckout).toHaveBeenCalledWith('tx-1')
    expect(result).toMatchObject({ replayed: true, payment: { id: 'pay-1' } })
  })

  it('records no change on a card sale, whatever amount the client sends', async () => {
    const { useCase, transactionRepo } = makeUseCase()

    await useCase.execute({
      ...baseInput,
      paymentMethod: 'card',
      payment: { instant: true, methodCode: 'debit', paymentMethodId: null },
      amountPaid: 1_000_000,
      items: [{ productId: 'prod-1', quantity: 2 }],
    })

    expect(transactionRepo.checkout.mock.calls[0][0].transaction).toEqual(
      expect.objectContaining({ totalAmount: 10000, amountPaid: 10000, changeAmount: 0 }),
    )
  })

  it('keeps the cash given and the change on a cash sale', async () => {
    const { useCase, transactionRepo } = makeUseCase()

    await useCase.execute({ ...baseInput, amountPaid: 20000, items: [{ productId: 'prod-1', quantity: 2 }] })

    expect(transactionRepo.checkout.mock.calls[0][0].transaction).toEqual(
      expect.objectContaining({ totalAmount: 10000, amountPaid: 20000, changeAmount: 10000 }),
    )
  })

  it('returns the payment and stamp result of the checkout', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    transactionRepo.checkout.mockResolvedValueOnce(sale({ loyalty: { awarded: true, balance: 3, required: 10 } }))

    const result = await useCase.execute({
      ...baseInput,
      amountPaid: 10000,
      items: [{ productId: 'prod-1', quantity: 2 }],
    })

    expect(result.payment).toEqual({ id: 'pay-1', status: 'paid', amount: 10000 })
    expect(result.loyalty).toEqual({ awarded: true, balance: 3, required: 10 })
  })
})

describe('CreateTransactionUseCase payment and void', () => {
  it('confirms a pending payment in one call', async () => {
    const { useCase, transactionRepo } = makeUseCase()

    await expect(
      useCase.confirmPayment({ tenantId: 'tenant-1', paymentId: 'pay-1', actorId: 'user-2', proofUrl: 'p.jpg' }),
    ).resolves.toMatchObject({ alreadyPaid: false, transactionId: 'tx-1' })
    expect(transactionRepo.confirmPayment).toHaveBeenCalledWith('tenant-1', 'pay-1', 'user-2', 'p.jpg', null, undefined)
  })

  it('passes the reference of a QRIS payment through to the confirmation', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.confirmPayment({ tenantId: 'tenant-1', paymentId: 'pay-1', actorId: 'user-2', reference: '7A21F9' })
    expect(transactionRepo.confirmPayment).toHaveBeenCalledWith('tenant-1', 'pay-1', 'user-2', null, null, '7A21F9')
  })

  it('voids through the database and reports the previous status', async () => {
    const { useCase, transactionRepo } = makeUseCase()

    await expect(
      useCase.voidSale({
        tenantId: 'tenant-1',
        transactionId: 'tx-1',
        reason: 'salah input',
        voidedBy: 'user-2',
        approvalId: 'appr-1',
      }),
    ).resolves.toBe('completed')
    expect(transactionRepo.voidSale).toHaveBeenCalledWith('tenant-1', 'tx-1', 'salah input', 'user-2', 'appr-1')
  })
})

describe('CreateTransactionUseCase prices', () => {
  const labour = product({ id: 'svc-1', sku: 'JASA', name: 'Jasa Servis', price: 50000, stock_behavior: 'UNTRACKED' })

  it('charges the list price even when the client sends another price', async () => {
    const { useCase, transactionRepo } = makeUseCase({ products: [labour] })
    await useCase.execute({ ...baseInput, payment: qris, items: [{ productId: 'svc-1', quantity: 1, unitPrice: 1 }] })
    expect(transactionRepo.checkout.mock.calls[0][0].transaction).toEqual(expect.objectContaining({ subtotal: 50000 }))
  })

  it('charges the price agreed on a service note', async () => {
    const { useCase, transactionRepo } = makeUseCase({ products: [labour] })
    await useCase.execute({
      ...baseInput,
      payment: qris,
      items: [{ productId: 'svc-1', quantity: 1, agreedUnitPrice: 45000 }],
    })
    expect(transactionRepo.checkout.mock.calls[0][0].transaction).toEqual(expect.objectContaining({ subtotal: 45000 }))
  })
})

describe('CreateTransactionUseCase manual discounts', () => {
  const pending = { ...baseInput, payment: qris }

  it('sells a line below its price only with a reason, and records both prices', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await expect(
      useCase.execute({
        ...pending,
        items: [{ productId: 'prod-1', quantity: 2, priceOverride: { unitPrice: 4000 } }],
      }),
    ).rejects.toMatchObject({ code: 'DISCOUNT_REASON_REQUIRED' })

    await useCase.execute({
      ...pending,
      items: [
        {
          productId: 'prod-1',
          quantity: 2,
          priceOverride: { unitPrice: 4000, reason: 'DAMAGED', note: 'segel sobek' },
        },
      ],
    })
    expect(transactionRepo.checkout.mock.calls[0][0].transaction).toEqual(expect.objectContaining({ subtotal: 8000 }))
    expect(transactionRepo.checkout.mock.calls.at(-1)[0].items).toEqual([
      expect.objectContaining({
        unitPrice: 4000,
        listPrice: 5000,
        discountReason: 'DAMAGED',
        discountNote: 'segel sobek',
      }),
    ])
  })

  it('ignores an override that is not below the catalogue price', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.execute({
      ...pending,
      items: [{ productId: 'prod-1', quantity: 1, priceOverride: { unitPrice: 9000, reason: 'OTHER' } }],
    })
    expect(transactionRepo.checkout.mock.calls.at(-1)[0].items).toEqual([
      expect.objectContaining({ unitPrice: 5000, discountReason: null }),
    ])
  })

  it('adds an amount off the sale to the promo discount, with its reason', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.execute({
      ...pending,
      promotion: { code: 'HEMAT' },
      items: [{ productId: 'prod-1', quantity: 2 }],
      manualDiscount: { amount: 500, reason: 'ROUNDING' },
    })
    expect(transactionRepo.checkout.mock.calls[0][0].transaction).toEqual(
      expect.objectContaining({
        subtotal: 10000,
        discountAmount: 1500,
        manualDiscount: 500,
        discountReason: 'ROUNDING',
        totalAmount: 8500,
      }),
    )
  })

  it('refuses an amount off larger than what is left to pay', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await expect(
      useCase.execute({
        ...pending,
        promotion: { code: 'HEMAT' },
        items: [{ productId: 'prod-1', quantity: 2 }],
        manualDiscount: { amount: 9500, reason: 'OWNER_POLICY' },
      }),
    ).rejects.toMatchObject({ code: 'DISCOUNT_TOO_LARGE' })
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it("keeps a service note's reason for its agreed price", async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.execute({
      ...pending,
      items: [
        {
          productId: 'prod-1',
          quantity: 1,
          agreedUnitPrice: 4500,
          agreedReason: { reason: 'OWNER_POLICY', note: null },
        },
      ],
    })
    expect(transactionRepo.checkout.mock.calls.at(-1)[0].items).toEqual([
      expect.objectContaining({
        unitPrice: 4500,
        listPrice: 5000,
        discountReason: 'OWNER_POLICY',
      }),
    ])
  })
})

describe('CreateTransactionUseCase promotions on offline sales', () => {
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000)
  const offline = { ...baseInput, amountPaid: 9000, occurredAt: minutesAgo(30), allowShortStock: true }

  it('refuses a promotion named by id with a discount amount on an online sale', async () => {
    const { useCase, transactionRepo, promotions } = makeUseCase()
    await expect(
      useCase.execute({
        ...baseInput,
        amountPaid: 1000,
        promotion: { promotionId: 'promo-1', discount: 9000 },
        items: [{ productId: 'prod-1', quantity: 2 }],
      }),
    ).rejects.toMatchObject({ code: 'PROMOTION_NOT_APPLICABLE' })
    expect(promotions.priceForOfflineSale).not.toHaveBeenCalled()
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('prices an offline promotion at the time of the sale and keeps the discount it gave', async () => {
    const { useCase, transactionRepo, promotions } = makeUseCase()
    await useCase.execute({
      ...offline,
      promotion: { promotionId: 'promo-1', discount: 1000 },
      items: [{ productId: 'prod-1', quantity: 2 }],
    })

    expect(promotions.priceForOfflineSale).toHaveBeenCalledWith(
      { promotionId: 'promo-1', cartTotal: 10000, at: offline.occurredAt },
      'tenant-1',
    )
    expect(transactionRepo.checkout.mock.calls[0][0].promotion).toEqual({
      promotionId: 'promo-1',
      discount: 1000,
      enforceLimit: false,
    })
  })

  it('refuses an offline discount larger than the promotion gives', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await expect(
      useCase.execute({
        ...offline,
        amountPaid: 1000,
        promotion: { promotionId: 'promo-1', discount: 9000 },
        items: [{ productId: 'prod-1', quantity: 2 }],
      }),
    ).rejects.toMatchObject({ code: 'PROMOTION_NOT_APPLICABLE' })
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('refuses an offline sale dated in the future or too long ago', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await expect(
      useCase.execute({ ...offline, occurredAt: minutesAgo(-60), items: [{ productId: 'prod-1', quantity: 1 }] }),
    ).rejects.toMatchObject({ code: 'OFFLINE_SALE_TIME_INVALID' })
    await expect(
      useCase.execute({
        ...offline,
        occurredAt: minutesAgo(8 * 24 * 60),
        items: [{ productId: 'prod-1', quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'OFFLINE_SALE_TIME_INVALID' })
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('refuses an offline sale dated outside its shift', async () => {
    const { useCase } = makeUseCase()
    await expect(
      useCase.execute({
        ...offline,
        occurredAt: minutesAgo(120),
        offlineShift: { openedAt: minutesAgo(60), closedAt: null },
        items: [{ productId: 'prod-1', quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'OFFLINE_SALE_TIME_INVALID' })
  })

  it('answers a resend of an offline sale already recorded, whatever its time', async () => {
    const { useCase, transactionRepo, stored } = makeUseCase()
    transactionRepo.findByTransactionId.mockResolvedValueOnce(stored)
    const result = await useCase.execute({
      ...offline,
      transactionId: 'TRX-1',
      occurredAt: minutesAgo(30 * 24 * 60),
      items: [{ productId: 'prod-1', quantity: 1 }],
    })
    expect(result.replayed).toBe(true)
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })
})

describe('CreateTransactionUseCase cashier discount permissions', () => {
  const pending = { ...baseInput, payment: qris }
  const allow = (...granted: string[]) => jest.fn(async (permission: string) => granted.includes(permission))

  it('asks for nothing when the cashier gives no discount', async () => {
    const { useCase } = makeUseCase()
    const canGiveDiscount = allow()
    await useCase.execute({
      ...pending,
      canGiveDiscount,
      promotion: { code: 'HEMAT' },
      items: [{ productId: 'prod-1', quantity: 2 }],
    })
    expect(canGiveDiscount).not.toHaveBeenCalled()
  })

  it('needs the small-discount permission for a discount up to 10%', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    const canGiveDiscount = allow('pos.discount.apply_small')
    await useCase.execute({
      ...pending,
      canGiveDiscount,
      items: [{ productId: 'prod-1', quantity: 2 }],
      manualDiscount: { amount: 1000, reason: 'ROUNDING' },
    })
    expect(canGiveDiscount).toHaveBeenCalledWith('pos.discount.apply_small')
    expect(transactionRepo.checkout).toHaveBeenCalled()
  })

  it('refuses a discount above 10% without the large-discount permission, counting line overrides too', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    const canGiveDiscount = allow('pos.discount.apply_small')
    await expect(
      useCase.execute({
        ...pending,
        canGiveDiscount,
        items: [{ productId: 'prod-1', quantity: 2, priceOverride: { unitPrice: 4000, reason: 'DAMAGED' } }],
        manualDiscount: { amount: 500, reason: 'ROUNDING' },
      }),
    ).rejects.toMatchObject({ code: 'DISCOUNT_NOT_ALLOWED', statusCode: 403 })
    expect(canGiveDiscount).toHaveBeenCalledWith('pos.discount.apply_large')
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('lets a manager give a large discount', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.execute({
      ...pending,
      canGiveDiscount: allow('pos.discount.apply_small', 'pos.discount.apply_large'),
      items: [{ productId: 'prod-1', quantity: 2, priceOverride: { unitPrice: 1000, reason: 'OWNER_POLICY' } }],
    })
    expect(transactionRepo.checkout).toHaveBeenCalled()
  })

  it("counts a service note's agreed price below list as a discount given by hand", async () => {
    const { useCase, transactionRepo } = makeUseCase()
    const canGiveDiscount = allow('pos.discount.apply_small')
    await expect(
      useCase.execute({
        ...pending,
        canGiveDiscount,
        items: [
          {
            productId: 'prod-1',
            quantity: 1,
            agreedUnitPrice: 1000,
            agreedReason: { reason: 'OWNER_POLICY', note: null },
          },
        ],
      }),
    ).rejects.toMatchObject({ code: 'DISCOUNT_NOT_ALLOWED' })
    expect(canGiveDiscount).toHaveBeenCalledWith('pos.discount.apply_large')
    expect(transactionRepo.checkout).not.toHaveBeenCalled()
  })

  it('does not check a note price at or above list', async () => {
    const { useCase } = makeUseCase()
    const canGiveDiscount = allow()
    await useCase.execute({
      ...pending,
      canGiveDiscount,
      items: [{ productId: 'prod-1', quantity: 1, agreedUnitPrice: 6000 }],
    })
    expect(canGiveDiscount).not.toHaveBeenCalled()
  })

  it('lets any discount through in a store that does not check them (no check passed)', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.execute({
      ...pending,
      items: [{ productId: 'prod-1', quantity: 2, priceOverride: { unitPrice: 1000, reason: 'OWNER_POLICY' } }],
      manualDiscount: { amount: 500, reason: 'ROUNDING' },
    })
    expect(transactionRepo.checkout).toHaveBeenCalled()
  })
})

describe('CreateTransactionUseCase customer', () => {
  it('keeps a member chosen at the quick cashier on the sale', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.execute({
      ...baseInput,
      amountPaid: 10000,
      customerId: 'cust-1',
      items: [{ productId: 'prod-1', quantity: 2 }],
    })
    expect(transactionRepo.checkout.mock.calls[0][0].transaction.customerId).toBe('cust-1')
  })

  it("uses a service note's own customer when the sale pays a note", async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.execute({
      ...baseInput,
      amountPaid: 10000,
      customerId: 'cust-1',
      items: [{ productId: 'prod-1', quantity: 2 }],
      note: { serviceOrderId: 'note-1', customerId: 'note-customer', vehicleId: 'vehicle-1', voucher: null },
    })
    expect(transactionRepo.checkout.mock.calls[0][0].transaction.customerId).toBe('note-customer')
  })

  it('leaves a walk-in sale without a customer', async () => {
    const { useCase, transactionRepo } = makeUseCase()
    await useCase.execute({ ...baseInput, amountPaid: 10000, items: [{ productId: 'prod-1', quantity: 2 }] })
    expect(transactionRepo.checkout.mock.calls[0][0].transaction.customerId).toBeNull()
  })
})
