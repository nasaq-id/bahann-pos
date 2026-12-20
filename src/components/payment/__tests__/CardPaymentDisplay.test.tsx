import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LanguageProvider } from '@/lib/i18n/LanguageContext'
import { CardPaymentDisplay } from '../CardPaymentDisplay'

const renderIt = () => {
  const onConfirm = jest.fn()
  const onCancel = jest.fn()
  render(
    <LanguageProvider>
      <CardPaymentDisplay method="debit" amount={103500} onCancel={onCancel} onConfirm={onConfirm} />
    </LanguageProvider>,
  )
  return { onConfirm, onCancel }
}

describe('CardPaymentDisplay', () => {
  it('shows the amount for the EDC and records only on the approval button, with the code typed', async () => {
    const { onConfirm } = renderIt()
    expect(screen.getByTestId('card-amount')).toHaveTextContent('103.500')
    expect(onConfirm).not.toHaveBeenCalled()
    await userEvent.type(screen.getByTestId('card-approval-code'), '12-34 56')
    await userEvent.click(screen.getByTestId('card-confirm'))
    expect(onConfirm).toHaveBeenCalledWith('123456')
  })

  it('goes back without recording on Batal', async () => {
    const { onConfirm, onCancel } = renderIt()
    await userEvent.click(screen.getByRole('button', { name: 'Batal' }))
    expect(onCancel).toHaveBeenCalled()
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
