import { render, screen } from '@testing-library/react'
import { LanguageProvider } from '@/lib/i18n/LanguageContext'
import { PrintReceipt, type ReceiptData } from '../PrintReceipt'

const base: ReceiptData = {
  transactionId: 'TRX-1',
  date: '20 Desember 2026',
  time: '08:00:00',
  cashier: 'Kasir 3',
  store: { name: 'Mr Bengkel', logoUrl: null },
  outlet: { name: 'Cabang Utama', address: 'Jl. Merdeka 1' },
  items: [{ name: 'Busi', sku: 'BS-1', quantity: 1, unitPrice: 25000, total: 25000 }],
  subtotal: 25000,
  total: 25000,
  payment: { method: 'cash', amount: 25000, change: 0 },
}

const renderReceipt = (data: ReceiptData) =>
  render(
    <LanguageProvider>
      <PrintReceipt data={data} />
    </LanguageProvider>,
  )

describe('PrintReceipt', () => {
  it("prints the store's name, the outlet and no contact line when the store has none", () => {
    const { container } = renderReceipt(base)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Mr Bengkel')
    expect(screen.getByText('Cabang Utama')).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/Laku POS|Tel:|Email:/)
  })

  it('names the payment method in the reader’s language', () => {
    renderReceipt(base)
    expect(screen.getByText('Tunai')).toBeInTheDocument()
    renderReceipt({ ...base, payment: { method: 'credit', amount: 25000, change: 0 } })
    expect(screen.getByText('Kartu Kredit')).toBeInTheDocument()
  })

  it("prints a quick-cashier member's stamp card and new voucher", () => {
    renderReceipt({
      ...base,
      member: { name: 'Hunt Satu', code: 'M0005', stamps: { balance: 0, required: 10 }, newVouchers: ['SRV-1'] },
    })
    expect(screen.getByText(/M0005 · Hunt Satu/)).toBeInTheDocument()
    expect(screen.getByText('Kartu servis: 0 dari 10')).toBeInTheDocument()
    expect(screen.getByText(/SRV-1/)).toBeInTheDocument()
  })
})
