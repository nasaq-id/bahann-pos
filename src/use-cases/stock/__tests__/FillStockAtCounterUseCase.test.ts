import { FillStockAtCounterUseCase, COUNTER_FILL_MAX } from '../FillStockAtCounterUseCase'

const product = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  name: 'Kampas Rem',
  stock_behavior: 'TRACKED',
  ...over,
})

function setup(opts: { latest?: number | null; product?: Record<string, unknown> | null } = {}) {
  const recordMovement = jest.fn(async (input: { stockIn: number }) => ({
    previousStock: opts.latest ?? 0,
    newStock: (opts.latest ?? 0) + input.stockIn,
  }))
  const getLatestByProduct = jest.fn(async () =>
    opts.latest === undefined || opts.latest === null ? null : ({ stockAkhir: opts.latest } as never),
  )
  const getByIds = jest.fn(async () => (opts.product === null ? [] : [product(opts.product ?? {})]) as never)
  const useCase = new FillStockAtCounterUseCase({ getLatestByProduct, recordMovement } as never, { getByIds } as never)
  return { useCase, recordMovement, getLatestByProduct }
}

const input = { tenantId: 't1', outletId: 'o1', productId: 'p1', quantity: 3, userId: 'u1', note: ' dari gudang ' }

describe('FillStockAtCounterUseCase', () => {
  it('fills a product never counted at the outlet, as a counter fill under the cashier', async () => {
    const { useCase, recordMovement } = setup({ latest: null })
    await expect(useCase.execute(input)).resolves.toEqual({ productName: 'Kampas Rem', previousStock: 0, newStock: 3 })
    expect(recordMovement).toHaveBeenCalledWith(
      expect.objectContaining({ stockIn: 3, stockOut: 0, userId: 'u1', kind: 'counter_fill', reason: 'dari gudang' }),
    )
  })

  it('fills a product at zero or below zero', async () => {
    await expect(setup({ latest: 0 }).useCase.execute(input)).resolves.toMatchObject({ newStock: 3 })
    await expect(setup({ latest: -2 }).useCase.execute(input)).resolves.toMatchObject({ newStock: 1 })
  })

  it('refuses online once the product has stock: it is not a second goods-in screen', async () => {
    const { useCase, recordMovement } = setup({ latest: 4 })
    await expect(useCase.execute(input)).rejects.toThrow('COUNTER_FILL_NOT_EMPTY')
    expect(recordMovement).not.toHaveBeenCalled()
  })

  it('accepts an offline fill even if the stock was filled meanwhile', async () => {
    const { useCase, getLatestByProduct } = setup({ latest: 4 })
    await expect(useCase.execute({ ...input, offline: true })).resolves.toMatchObject({ newStock: 7 })
    expect(getLatestByProduct).not.toHaveBeenCalled()
  })

  it('refuses a quantity out of range, an untracked product and an unknown one', async () => {
    for (const quantity of [0, -1, 1.5, COUNTER_FILL_MAX + 1])
      await expect(setup().useCase.execute({ ...input, quantity })).rejects.toThrow('COUNTER_FILL_QUANTITY')
    await expect(setup({ product: { stock_behavior: 'UNTRACKED' } }).useCase.execute(input)).rejects.toThrow(
      'COUNTER_FILL_NOT_TRACKED',
    )
    await expect(setup({ product: null }).useCase.execute(input)).rejects.toThrow('Product not found')
  })
})
