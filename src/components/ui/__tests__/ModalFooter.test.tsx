import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LanguageProvider } from '@/lib/i18n/LanguageContext'
import { ModalFooter } from '../ModalFooter'
import { ConfirmModal } from '../ConfirmModal'
import { Button } from '../Button'

describe('ModalFooter', () => {
  it('puts the dismiss button before the primary in the DOM', () => {
    render(
      <ModalFooter left={<span>Total Rp 0</span>}>
        <Button variant="outline">Batal</Button>
        <Button>Simpan</Button>
      </ModalFooter>,
    )
    const buttons = screen.getAllByRole('button').map((b) => b.textContent)
    expect(buttons).toEqual(['Batal', 'Simpan'])
    expect(screen.getByText('Total Rp 0')).toBeInTheDocument()
  })
})

describe('ConfirmModal', () => {
  const renderIt = (props: Partial<Parameters<typeof ConfirmModal>[0]> = {}) => {
    const onConfirm = jest.fn()
    const onClose = jest.fn()
    render(
      <LanguageProvider>
        <ConfirmModal
          isOpen
          onClose={onClose}
          onConfirm={onConfirm}
          title="Hapus produk?"
          message="Tidak bisa dibatalkan."
          confirmLabel="Hapus"
          danger
          {...props}
        />
      </LanguageProvider>,
    )
    return { onConfirm, onClose }
  }

  it('is a named dialog with Batal then the confirm', async () => {
    const { onConfirm, onClose } = renderIt()
    const dialog = screen.getByRole('dialog', { name: 'Hapus produk?' })
    expect(dialog).toBeInTheDocument()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Batal' }))
    expect(onClose).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Hapus' }))
    expect(onConfirm).toHaveBeenCalled()
  })

  it('closes on Escape', async () => {
    const { onClose } = renderIt()
    await userEvent.setup().keyboard('{Escape}')
    expect(onClose).toHaveBeenCalled()
  })

  it('cannot confirm twice while loading', () => {
    renderIt({ loading: true })
    expect(screen.getByRole('button', { name: 'Hapus' })).toBeDisabled()
  })
})
