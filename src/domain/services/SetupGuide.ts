/**
 * The owner's setup guide: what a new store still has to do before the app is ready for the counter,
 * in four phases, the way Shopify's and Square's setup guides lead a new merchant from an empty
 * account to the first sale. Pure: the facts are read elsewhere, this only decides.
 *
 * A step is done by what is in the database, never by a click on "done", so the guide cannot claim
 * a store is ready while it has no products, and it moves on by itself when the owner does a step
 * from anywhere in the app. Optional steps (non-cash payments, cashier accounts) are shown but never
 * hold the store back: a shop can sell for cash with the owner at the counter.
 */

export type SetupPhaseKey = 'profile' | 'catalog' | 'team' | 'selling'

export type SetupStepKey =
  | 'businessType'
  | 'outletAddress'
  | 'products'
  | 'stock'
  | 'mechanics'
  | 'payments'
  | 'staff'
  | 'firstSale'
  | 'closeShift'

/** What the store has, read from the database. */
export interface SetupFacts {
  outlets: number
  /** Outlets with no address: the receipt header shows the outlet's address. */
  outletsWithoutAddress: number
  products: number
  /** Products whose stock is tracked, and how many of them have never had a stock level recorded. */
  trackedProducts: number
  trackedWithoutStock: number
  /** QRIS, bank transfer or e-wallet set up by the store (cash, debit and card need nothing). */
  paymentMethods: number
  /** Accounts in the store other than the owner's. */
  staff: number
  /** Active mechanics (workshop module only). */
  mechanics: number
  /** At least one completed sale, and at least one shift closed. */
  hasSale: boolean
  hasClosedShift: boolean
}

export interface SetupModules {
  inventory: boolean
  workshop: boolean
}

export interface SetupStep {
  key: SetupStepKey
  phase: SetupPhaseKey
  done: boolean
  optional: boolean
  /** Where the owner does it. */
  href: string
  /** How many things are still missing, when it is more than one (outlets without an address, products without stock). */
  remaining?: number
}

export interface SetupPhase {
  key: SetupPhaseKey
  steps: SetupStep[]
  done: boolean
}

export interface SetupGuide {
  phases: SetupPhase[]
  /** Required steps only: optional ones never count against the store. */
  requiredDone: number
  requiredTotal: number
  ready: boolean
  /** The first required step not done yet, in order, or null when the store is ready. */
  current: SetupStep | null
  /** 1-based number of the phase the store is in (the current step's phase), or the last phase when ready. */
  phaseNumber: number
}

const PHASES: SetupPhaseKey[] = ['profile', 'catalog', 'team', 'selling']

export function buildSetupGuide(facts: SetupFacts, modules: SetupModules): SetupGuide {
  const steps: SetupStep[] = []
  const add = (step: SetupStep) => steps.push(step)

  // The business type is chosen when the account is made; it is listed so the owner sees where
  // the store started and can change it (Pengaturan → Jenis Usaha).
  add({ key: 'businessType', phase: 'profile', done: true, optional: false, href: '/settings/business' })
  add({
    key: 'outletAddress',
    phase: 'profile',
    optional: false,
    href: '/outlets',
    done: facts.outlets > 0 && facts.outletsWithoutAddress === 0,
    remaining: facts.outletsWithoutAddress > 1 ? facts.outletsWithoutAddress : undefined,
  })

  add({ key: 'products', phase: 'catalog', done: facts.products > 0, optional: false, href: '/products' })
  // Stock only matters for products whose stock is tracked. A store that has added only services
  // and untracked items has nothing to count; one with no products yet does not know so yet.
  if (modules.inventory && (facts.products === 0 || facts.trackedProducts > 0)) {
    add({
      key: 'stock',
      phase: 'catalog',
      optional: false,
      href: '/warehouse/stock',
      done: facts.trackedProducts > 0 && facts.trackedWithoutStock === 0,
      remaining: facts.trackedWithoutStock > 1 ? facts.trackedWithoutStock : undefined,
    })
  }
  // A service note is written for a mechanic, so a workshop needs at least one before its first note.
  if (modules.workshop) {
    add({ key: 'mechanics', phase: 'catalog', done: facts.mechanics > 0, optional: false, href: '/settings/workshop' })
  }

  add({ key: 'payments', phase: 'team', done: facts.paymentMethods > 0, optional: true, href: '/settings/payments' })
  add({ key: 'staff', phase: 'team', done: facts.staff > 0, optional: true, href: '/settings/users' })

  // A workshop sells through service notes; any other store through the quick cashier.
  add({
    key: 'firstSale',
    phase: 'selling',
    done: facts.hasSale,
    optional: false,
    href: modules.workshop ? '/pos/notes' : '/pos/sales',
  })
  add({ key: 'closeShift', phase: 'selling', done: facts.hasClosedShift, optional: false, href: '/eod' })

  const required = steps.filter((s) => !s.optional)
  const requiredDone = required.filter((s) => s.done).length
  const current = required.find((s) => !s.done) ?? null
  const phases = PHASES.map((key) => {
    const own = steps.filter((s) => s.phase === key)
    return { key, steps: own, done: own.every((s) => s.done || s.optional) }
  })

  return {
    phases,
    requiredDone,
    requiredTotal: required.length,
    ready: current === null,
    current,
    phaseNumber: current ? PHASES.indexOf(current.phase) + 1 : PHASES.length,
  }
}
