import { buildSetupGuide, SetupFacts } from '@/domain/services/SetupGuide'

const fresh: SetupFacts = {
  outlets: 1,
  outletsWithoutAddress: 1,
  products: 0,
  trackedProducts: 0,
  trackedWithoutStock: 0,
  paymentMethods: 0,
  staff: 0,
  mechanics: 0,
  hasSale: false,
  hasClosedShift: false,
}
const retail = { inventory: true, workshop: false }
const workshop = { inventory: true, workshop: true }

const keys = (g: ReturnType<typeof buildSetupGuide>) => g.phases.flatMap((p) => p.steps.map((s) => s.key))

describe('buildSetupGuide', () => {
  it('starts a new store at the outlet address, with the business type already done', () => {
    const g = buildSetupGuide(fresh, retail)
    expect(keys(g)).toEqual([
      'businessType',
      'outletAddress',
      'products',
      'stock',
      'payments',
      'staff',
      'firstSale',
      'closeShift',
    ])
    expect(g.current?.key).toBe('outletAddress')
    expect(g.phaseNumber).toBe(1)
    expect(g.requiredDone).toBe(1)
    expect(g.requiredTotal).toBe(6)
    expect(g.ready).toBe(false)
  })

  it('moves to the catalog phase once every outlet has an address', () => {
    const g = buildSetupGuide({ ...fresh, outletsWithoutAddress: 0 }, retail)
    expect(g.current?.key).toBe('products')
    expect(g.phaseNumber).toBe(2)
    expect(g.phases[0].done).toBe(true)
  })

  it('counts outlets and products still missing only when more than one is left', () => {
    expect(buildSetupGuide({ ...fresh, outlets: 3, outletsWithoutAddress: 2 }, retail).current?.remaining).toBe(2)
    expect(
      buildSetupGuide({ ...fresh, outlets: 3, outletsWithoutAddress: 1 }, retail).current?.remaining,
    ).toBeUndefined()
    const g = buildSetupGuide(
      { ...fresh, outletsWithoutAddress: 0, products: 9, trackedProducts: 9, trackedWithoutStock: 4 },
      retail,
    )
    expect(g.current).toMatchObject({ key: 'stock', remaining: 4, href: '/warehouse/stock' })
  })

  it('drops the stock step when the store has only untracked items, and without the inventory module', () => {
    expect(keys(buildSetupGuide({ ...fresh, products: 5, trackedProducts: 0 }, retail))).not.toContain('stock')
    expect(keys(buildSetupGuide(fresh, { inventory: false, workshop: false }))).not.toContain('stock')
  })

  it('asks a workshop for a mechanic and sends its first sale to the service notes', () => {
    const g = buildSetupGuide({ ...fresh, outletsWithoutAddress: 0, products: 2, trackedProducts: 1 }, workshop)
    expect(g.current?.key).toBe('mechanics')
    expect(g.phases[3].steps.find((s) => s.key === 'firstSale')?.href).toBe('/pos/notes')
    expect(buildSetupGuide(fresh, retail).phases[3].steps.find((s) => s.key === 'firstSale')?.href).toBe('/pos/sales')
  })

  it('never holds the store back for optional steps', () => {
    const g = buildSetupGuide(
      {
        ...fresh,
        outletsWithoutAddress: 0,
        products: 3,
        trackedProducts: 2,
        hasSale: true,
        hasClosedShift: true,
      },
      retail,
    )
    expect(g.ready).toBe(true)
    expect(g.current).toBeNull()
    expect(g.requiredDone).toBe(g.requiredTotal)
    expect(g.phases[2].done).toBe(true)
    expect(g.phases[2].steps.every((s) => s.optional && !s.done)).toBe(true)
    expect(g.phaseNumber).toBe(4)
  })

  it('is not ready while a tracked product has no stock, even after a sale', () => {
    const g = buildSetupGuide(
      {
        ...fresh,
        outletsWithoutAddress: 0,
        products: 3,
        trackedProducts: 3,
        trackedWithoutStock: 1,
        hasSale: true,
        hasClosedShift: true,
      },
      retail,
    )
    expect(g.ready).toBe(false)
    expect(g.current?.key).toBe('stock')
  })

  it('treats a store with no outlet as not having an address yet', () => {
    expect(buildSetupGuide({ ...fresh, outlets: 0, outletsWithoutAddress: 0 }, retail).current?.key).toBe(
      'outletAddress',
    )
  })
})
