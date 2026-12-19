// Re-runs the error cases the load test found, against the local server, and prints what the browser receives.
const BASE = 'http://localhost:3123'
const cookies = {}
async function call(path, input, kind = 'mutation') {
  const headers = { 'content-type': 'application/json', cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') }
  const res = kind === 'query'
    ? await fetch(`${BASE}/api/trpc/${path}?input=${encodeURIComponent(JSON.stringify({ json: input }))}`, { headers })
    : await fetch(`${BASE}/api/trpc/${path}`, { method: 'POST', headers, body: JSON.stringify({ json: input ?? null }) })
  for (const c of res.headers.getSetCookie?.() ?? []) { const [p] = c.split(';'); const i = p.indexOf('='); cookies[p.slice(0, i)] = p.slice(i + 1) }
  const body = await res.json().catch(() => ({}))
  return { status: res.status, error: body.error?.json, data: body.result?.data?.json }
}
const login = await call('auth.login', { email: 'ci+e2e-retail-lt140447@lakupos.test', password: 'E2eTest!lt140447' })
if (login.error) { console.log('login failed', login.status, login.error.message); process.exit(1) }
const outlet = (await call('outlets.getAll', undefined, 'query')).data.outlets[0]
const products = (await call('products.getAll', undefined, 'query')).data
const list = Array.isArray(products) ? products : products.products ?? products.items
const p = list.find((x) => x.stock_behavior === 'TRACKED' || x.stockBehavior === 'TRACKED') ?? list[0]
let shift = await call('shifts.open', { outletId: outlet.id, openingCash: 100000 })
const shiftId = shift.data?.id ?? (await call('shifts.getActive', { outletId: outlet.id }, 'query')).data?.id
const co = (extra) => call('payments.startCheckout', { outletId: outlet.id, shiftId, method: 'cash', items: [{ productId: p.id, quantity: 1 }], ...extra })
const cases = [
  ['bayar kurang', () => co({ amountPaid: 1 })],
  ['qty pecahan 1.5', () => co({ amountPaid: 999999, items: [{ productId: p.id, quantity: 1.5 }] })],
  ['produk tidak ada', () => co({ amountPaid: 999999, items: [{ productId: '00000000-0000-4000-8000-000000000000', quantity: 1 }] })],
  ['kode promo salah', () => co({ amountPaid: 999999, promotionCode: 'TIDAKADA' })],
  ['stok masuk 0/keluar 0', () => call('stock.record', { productId: p.id, outletId: outlet.id, stockIn: 0, stockOut: 0 })],
  ['QRIS tanpa template (500)', () => call('payments.updateQRIS', { imageBase64: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', qrisPayload: null })],
  ['checkout normal', () => co({ amountPaid: 999999 })],
]
for (const [name, fn] of cases) {
  const r = await fn()
  console.log(`${name.padEnd(28)} HTTP ${r.status}  ${r.error ? `${r.error.data?.code}  "${r.error.message}"` : 'OK ' + (r.data?.transactionNumber ?? '')}`)
}
