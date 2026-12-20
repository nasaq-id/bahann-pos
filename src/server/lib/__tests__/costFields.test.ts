import { withoutCostFields } from '../costFields'

describe('withoutCostFields', () => {
  it('drops cost prices at any depth and keeps everything else', () => {
    const plan = {
      returned: 25000,
      newItems: [{ productSku: 'OLI-MPX2-08', unitPrice: 52000, unitCost: 42000, quantity: 1 }],
      details: {
        exchange: { newItems: [{ unit_cost: 42000, cost_price: 40000, cost: 1, costPrice: 2, name: 'Oli' }] },
      },
      at: '2026-12-20',
      none: null,
    }

    expect(withoutCostFields(plan)).toEqual({
      returned: 25000,
      newItems: [{ productSku: 'OLI-MPX2-08', unitPrice: 52000, quantity: 1 }],
      details: { exchange: { newItems: [{ name: 'Oli' }] } },
      at: '2026-12-20',
      none: null,
    })
  })

  it('does not change the value it was given', () => {
    const row = { unitCost: 1, price: 2 }
    withoutCostFields(row)
    expect(row).toEqual({ unitCost: 1, price: 2 })
  })
})
