'use client'

import { useEffect, useEffectEvent } from 'react'

// A USB scanner acts as a keyboard ("keyboard wedge"): the Metrologic scanner tested on 27 Nov 2026 types
// 13 digits and Enter in about 50 ms, 4 ms per key. People type 80 ms or more per key, so a gap above
// MAX_GAP_MS starts a new code and typing never builds one up.
const MAX_GAP_MS = 50
const MIN_LENGTH = 4

type Field = HTMLInputElement | HTMLTextAreaElement

const isField = (el: EventTarget | null): el is HTMLElement =>
  el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))

/** Puts a controlled field back to what it held before the scan, so React's state follows. */
function restore(el: Field, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

interface WedgeOptions {
  /**
   * Also catch a scan typed into a text field: the field gets back what it held before, the Enter does not submit
   * its form, and the code goes to onScan. For a form with one barcode field (adding a product), so a scan lands
   * there wherever the cursor is.
   */
  inFields?: boolean
}

/**
 * Catches a scanned code when no text field has focus, so a scan is never lost. Inside a text field the
 * field itself receives the code and its own Enter handler decides, unless `inFields` is set.
 */
export function useBarcodeWedge(
  onScan: (code: string) => void,
  enabled = true,
  { inFields = false }: WedgeOptions = {},
) {
  const handleScan = useEffectEvent(onScan)

  useEffect(() => {
    if (!enabled) return
    let buffer = ''
    let lastKeyAt = 0
    // The field the run of keys started in, and its value before the first key.
    let start: { el: Field; value: string } | null = null

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target
      const inField = isField(target)
      if (inField && !inFields) return

      if (e.timeStamp - lastKeyAt > MAX_GAP_MS) {
        buffer = ''
        start =
          inField && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
            ? { el: target, value: target.value }
            : null
      }
      lastKeyAt = e.timeStamp

      // Most scanners end a code with Enter; some come set to Tab. Typing by hand never fills the buffer this fast.
      if (e.key === 'Enter' || (e.key === 'Tab' && buffer.length >= MIN_LENGTH)) {
        if (buffer.length >= MIN_LENGTH) {
          e.preventDefault()
          if (inFields) e.stopPropagation()
          if (start && start.el.value !== start.value) restore(start.el, start.value)
          handleScan(buffer)
        }
        buffer = ''
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buffer += e.key
      }
    }

    // Capture phase in field mode, so the Enter is stopped before the field's form or its own handler sees it.
    window.addEventListener('keydown', onKeyDown, inFields)
    return () => window.removeEventListener('keydown', onKeyDown, inFields)
  }, [enabled, inFields])
}

/** The hook as a component, for screens that can only render it below an early return. */
export function BarcodeWedge({ onScan, enabled = true }: { onScan: (code: string) => void; enabled?: boolean }) {
  useBarcodeWedge(onScan, enabled)
  return null
}
