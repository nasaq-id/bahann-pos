import { friendlyError } from '@/lib/errors/friendlyError'

type Translate = (key: string) => string

const KNOWN = ['BARCODE_TAKEN', 'BARCODE_ALREADY_SET', 'BARCODE_CHANGED', 'BARCODE_SERVICE', 'BARCODE_NOT_YOURS']

/**
 * Text for an error from products.assignBarcode / clearBarcode. The server answers "CODE" or "CODE:detail"
 * (src/server/lib/barcodeAssign.ts); a code that does not read as a barcode comes back as a validation error.
 */
export function barcodeErrorText(error: unknown, t: Translate): string {
  const err = error as { message?: string; data?: { code?: string } } | null
  const message = err?.message ?? ''
  const [code, ...rest] = message.split(':')
  const detail = rest.join(':')
  if (KNOWN.includes(code)) {
    return t(`products.barcodes.error.${code}`).replace('{name}', detail).replace('{detail}', detail)
  }
  if (message.includes('BARCODE_INVALID')) return t('products.barcodes.error.BARCODE_INVALID')
  if (err?.data?.code === 'FORBIDDEN') return t('products.barcodes.error.forbidden')
  return friendlyError(error, t('products.codes.failed'))
}
