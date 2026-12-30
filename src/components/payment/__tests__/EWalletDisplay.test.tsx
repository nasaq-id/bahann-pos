import { render, screen } from '@testing-library/react'
import { LanguageProvider } from '@/lib/i18n/LanguageContext'
import { EWalletDisplay } from '../EWalletDisplay'

// The store's payment settings as the query returns them; undefined while loading or after it failed.
let settings: { ewallet: { phone: string } } | undefined
jest.mock('@/lib/trpc/client', () => ({
  trpc: { payments: { getSettings: { useQuery: () => ({ data: settings }) } } },
}))

const SUPPORT = '6280000000099'

const renderIt = (phone?: string | null) =>
  render(
    <LanguageProvider>
      <EWalletDisplay
        phone={phone}
        amount={12000}
        transactionId="TRX-UJI-1"
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      />
    </LanguageProvider>,
  )

describe('EWalletDisplay', () => {
  const before = process.env.NEXT_PUBLIC_SUPPORT_WA
  beforeEach(() => {
    settings = undefined
    process.env.NEXT_PUBLIC_SUPPORT_WA = SUPPORT
  })
  afterAll(() => {
    process.env.NEXT_PUBLIC_SUPPORT_WA = before
  })

  it("shows the store's number from the checkout at once, while the settings still load", () => {
    renderIt('081200000000')
    expect(screen.getAllByText('081200000000').length).toBeGreaterThan(0)
    expect(screen.queryByText(SUPPORT)).toBeNull()
    expect(screen.getByRole('button', { name: /Dana masuk/ })).toBeEnabled()
  })

  it('falls back to the saved settings, never to the support number', () => {
    settings = { ewallet: { phone: '082200000000' } }
    renderIt(null)
    expect(screen.getAllByText('082200000000').length).toBeGreaterThan(0)
    expect(screen.queryByText(SUPPORT)).toBeNull()
  })

  it('without a store number: a warning, no number, and no confirm', () => {
    renderIt(null)
    expect(screen.getByRole('alert')).toHaveTextContent('Nomor e-wallet toko belum diisi')
    expect(screen.queryByText(SUPPORT)).toBeNull()
    expect(screen.getByRole('button', { name: /Dana masuk/ })).toBeDisabled()
  })
})
