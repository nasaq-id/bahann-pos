import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { request, type FullConfig } from '@playwright/test'
import { testAccount, trpcMutation, trpcQuery } from './trpc'

// Logs in once (login is rate-limited), checks the tenant is the workshop test
// tenant with the module on, opens a cashier shift if none is open (paying a note
// needs one), and saves the session for the tests.
const SESSION = 'e2e/.auth/workshop.json'
const SETUP_STEPS = [
  'businessType',
  'outletAddress',
  'products',
  'stock',
  'mechanics',
  'payments',
  'staff',
  'firstSale',
  'closeShift',
]

export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL!
  let api
  let user: { name: string; email: string; role: string }
  if (process.env.WORKSHOP_TEST_PASSWORD) {
    const { email, password } = testAccount()
    api = await request.newContext({ baseURL })
    ;({ user } = await trpcMutation<{ user: typeof user }>(api, 'auth.login', { email, password }))
  } else {
    // No password given: renew the session the last run saved (its refresh token lasts 30 days).
    if (!existsSync(SESSION)) throw new Error('Set E2E_EMAIL and WORKSHOP_TEST_PASSWORD (see e2e/workshop/README.md).')
    api = await request.newContext({ baseURL, storageState: SESSION })
    await trpcMutation(api, 'auth.refresh')
    user = await trpcQuery<typeof user>(api, 'auth.getProfile')
    if (!user?.email?.includes('+bengkel-uji@')) throw new Error(`Refusing to run against ${user?.email}`)
  }

  const profile = await trpcQuery<{ enabledModules?: string[] } | null>(api, 'businessProfile.getMyProfile')
  if (!profile?.enabledModules?.includes('workshop')) {
    throw new Error(`The workshop module is off for ${user.email}; run scripts/workshop-test-tenant.mjs first.`)
  }

  const { outlets } = await trpcQuery<{ outlets: { id: string }[] }>(api, 'outlets.getAll')
  for (const outlet of outlets) {
    const shift = await trpcQuery(api, 'shifts.getActive', { outletId: outlet.id })
    if (!shift) await trpcMutation(api, 'shifts.open', { outletId: outlet.id, openingCash: 0 })
  }

  // The cookies carry the session; the app layout also expects the display copy of
  // the user that the login page keeps in localStorage.
  const state = await api.storageState()
  state.origins = [
    {
      origin: new URL(baseURL).origin,
      localStorage: [
        { name: 'user', value: JSON.stringify({ name: user.name, email: user.email, role: user.role }) },
        // The owner's setup guide opens by itself on a store not yet ready (the test store is one) and covers the page;
        // marking every step as already seen keeps it shut, as for an owner who has looked at it.
        { name: `lakupos.setup.seen.${user.email}`, value: SETUP_STEPS.join(',') },
      ],
    },
  ]
  mkdirSync('e2e/.auth', { recursive: true })
  writeFileSync(SESSION, JSON.stringify(state, null, 2))
  await api.dispose()
}
