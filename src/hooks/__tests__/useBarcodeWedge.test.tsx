import { renderHook } from '@testing-library/react'
import { useBarcodeWedge } from '../useBarcodeWedge'

/** Types `text` then Enter on `target`, `gapMs` apart, as the scanner or a person would. */
function type(text: string, gapMs: number, target: EventTarget = document.body, end = 'Enter') {
  let at = 1000
  for (const key of [...text, end]) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'timeStamp', { value: at })
    target.dispatchEvent(event)
    at += gapMs
  }
}

describe('useBarcodeWedge', () => {
  it('passes on a code typed at scanner speed and ended by Enter', () => {
    const onScan = jest.fn()
    renderHook(() => useBarcodeWedge(onScan))
    type('2000000000039', 4)
    expect(onScan).toHaveBeenCalledWith('2000000000039')
  })

  it('keeps upper-case SKUs (the scanner sends Shift + letter)', () => {
    const onScan = jest.fn()
    renderHook(() => useBarcodeWedge(onScan))
    type('JAS-00001', 4)
    expect(onScan).toHaveBeenCalledWith('JAS-00001')
  })

  it('also takes a scanner set to end a code with Tab, and leaves a Tab pressed by hand alone', () => {
    const onScan = jest.fn()
    renderHook(() => useBarcodeWedge(onScan))
    type('8991234567890', 4, document.body, 'Tab')
    expect(onScan).toHaveBeenCalledWith('8991234567890')
    type('ab', 120, document.body, 'Tab')
    expect(onScan).toHaveBeenCalledTimes(1)
  })

  it('ignores typing at human speed', () => {
    const onScan = jest.fn()
    renderHook(() => useBarcodeWedge(onScan))
    type('2000000000039', 120)
    expect(onScan).not.toHaveBeenCalled()
  })

  it('leaves a scan into a text field to that field', () => {
    const onScan = jest.fn()
    renderHook(() => useBarcodeWedge(onScan))
    const input = document.createElement('input')
    document.body.appendChild(input)
    type('2000000000039', 4, input)
    expect(onScan).not.toHaveBeenCalled()
    input.remove()
  })

  it('does nothing while disabled', () => {
    const onScan = jest.fn()
    renderHook(() => useBarcodeWedge(onScan, false))
    type('2000000000039', 4)
    expect(onScan).not.toHaveBeenCalled()
  })

  describe('inFields (adding a product)', () => {
    /** As a browser does: each key's character lands in the field after its keydown, unless prevented. */
    function typeInto(input: HTMLInputElement, text: string, gapMs: number) {
      let at = 1000
      for (const key of [...text, 'Enter']) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        Object.defineProperty(event, 'timeStamp', { value: at })
        const go = input.dispatchEvent(event)
        if (go && key !== 'Enter') input.value += key
        at += gapMs
      }
    }

    it('takes a scan typed into another field and gives that field back its text', () => {
      const onScan = jest.fn()
      renderHook(() => useBarcodeWedge(onScan, true, { inFields: true }))
      const name = document.createElement('input')
      name.value = 'Oli Yamalube'
      document.body.appendChild(name)
      const changes: string[] = []
      name.addEventListener('input', () => changes.push(name.value))
      typeInto(name, '8991234567890', 4)
      expect(onScan).toHaveBeenCalledWith('8991234567890')
      expect(name.value).toBe('Oli Yamalube')
      expect(changes).toEqual(['Oli Yamalube'])
      name.remove()
    })

    it('stops the scanner Enter from submitting the form', () => {
      renderHook(() => useBarcodeWedge(jest.fn(), true, { inFields: true }))
      const input = document.createElement('input')
      document.body.appendChild(input)
      const submits = jest.fn()
      document.body.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.defaultPrevented) submits()
      })
      typeInto(input, '2000000000039', 4)
      expect(submits).not.toHaveBeenCalled()
      input.remove()
    })

    it('leaves typing at human speed alone, Enter included', () => {
      const onScan = jest.fn()
      renderHook(() => useBarcodeWedge(onScan, true, { inFields: true }))
      const input = document.createElement('input')
      document.body.appendChild(input)
      typeInto(input, '8991234567890', 120)
      expect(onScan).not.toHaveBeenCalled()
      expect(input.value).toBe('8991234567890')
      input.remove()
    })
  })
})
