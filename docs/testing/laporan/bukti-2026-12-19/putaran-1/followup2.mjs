// FNB checkout + corrections stress test against the LOCAL dev server and LOCAL Supabase only.
// Usage: source e2e-env.sh; node fnb-checkout.mjs
import { execFileSync } from 'node:child_process'
import { writeFileSync, appendFileSync } from 'node:fs'

const BASE = process.env.E2E_BASE_URL || 'http://localhost:3123'
const DB = process.env.LOCAL_DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
if (!/127\.0\.0\.1|localhost/.test(BASE) || !/127\.0\.0\.1|localhost/.test(DB)) {
  console.error('Refusing: not a local target')
  process.exit(2)
}
const RUN = process.env.REUSE_RUN
const EMAIL = `ci+e2e-fnb-${RUN}@lakupos.test`
const PASSWORD = 'E2eTest!' + RUN
const PIN = '4321'
const OUT = new URL('./results-' + RUN + '.json', import.meta.url).pathname

const results = []
const DIR = new URL('./', import.meta.url).pathname
const TXLOG = DIR + 'transactions.jsonl'
const ERRLOG = DIR + 'errors.jsonl'
let seq = 0
let currentStep = ''
let expectingRefusal = false
const MUTATIONS_TO_PRINT = /payments\.|transactions\.(void|refund|exchange)|transactionApprovals\.|shifts\.(open|submit|approve)/
function brief(input) {
  if (!input || typeof input !== 'object') return input
  const o = { ...input }
  if (o.password) o.password = '***'
  if (o.currentPassword) o.currentPassword = '***'
  if (o.pin) o.pin = o.pin === '4321' ? '(benar)' : '(salah)'
  if (o.token) o.token = '***'
  if (Array.isArray(o.items)) o.items = o.items.map((i) => `${i.quantity}x${(i.productId || '').slice(0, 8)}${i.priceOverride ? '@' + i.priceOverride.unitPrice : ''}`).join(',')
  return o
}
function logCall(path, input, res, body, ms) {
  seq++
  const d = body?.result?.data?.json
  const err = body?.error?.json
  const ok = !err
  const rec = {
    seq,
    time: new Date().toISOString(),
    step: currentStep,
    call: path,
    input: brief(input),
    ok,
    httpStatus: res.status,
    ms,
    transactionNumber: d?.transactionNumber ?? d?.result?.newNumber ?? d?.outcome?.exchange?.newNumber ?? null,
    transactionId: d?.transactionId ?? d?.result?.newSaleId ?? input?.transactionId ?? null,
    amount: d?.amount ?? d?.result?.newTotal ?? null,
    status: d?.status ?? d?.outcome?.status ?? null,
    change: d?.result?.change ?? d?.outcome?.exchange?.change ?? null,
    refundAmount: d?.approval?.amount ?? d?.outcome?.refund?.amount ?? d?.outcome?.exchange?.returned ?? null,
    errorCode: err?.data?.code ?? null,
    errorMessage: err?.message ?? null,
    expectedRefusal: !ok && expectingRefusal,
  }
  appendFileSync(TXLOG, JSON.stringify(rec) + '\n')
  if (!ok && !expectingRefusal) appendFileSync(ERRLOG, JSON.stringify({ seq, time: rec.time, step: currentStep, call: path, input: brief(input), httpStatus: res.status, response: body }) + '\n')
  if (MUTATIONS_TO_PRINT.test(path) && !path.startsWith('payments.update')) {
    const n = String(seq).padStart(3, '0')
    const tag = ok ? 'OK  ' : expectingRefusal ? 'TOLAK(sesuai harapan)' : 'ERR '
    const method = input?.method ?? (path.split('.')[1])
    const amt = rec.amount != null ? rp(rec.amount) : rec.refundAmount != null ? 'refund ' + rp(rec.refundAmount) : ''
    const chg = rec.change != null ? ` kembali ${rp(rec.change)}` : input?.amountPaid != null && rec.amount != null ? ` kembali ${rp(input.amountPaid - rec.amount)}` : ''
    console.log(`#${n} ${tag} ${method} ${rec.transactionNumber ?? ''} ${amt}${chg} ${ok ? '' : rec.errorCode + ' ' + rec.errorMessage} ${ms}ms`.replace(/ +/g, ' '))
  }
}
const timings = []

function sql(q) {
  const out = execFileSync('psql', [DB, '-At', '-v', 'ON_ERROR_STOP=1', '-c', `select coalesce(json_agg(x),'[]'::json) from (${q}) x`], {
    encoding: 'utf8',
  })
  return JSON.parse(out.trim())
}
function sqlExec(q) {
  return execFileSync('psql', [DB, '-At', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim()
}

class Client {
  constructor() {
    this.cookies = {}
  }
  cookieHeader() {
    return Object.entries(this.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
  store(res) {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(';')
      const i = pair.indexOf('=')
      this.cookies[pair.slice(0, i)] = pair.slice(i + 1)
    }
  }
  async raw(path, input, kind) {
    const headers = { 'content-type': 'application/json', cookie: this.cookieHeader() }
    const t0 = performance.now()
    let res
    if (kind === 'query') {
      const qs = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`
      res = await fetch(`${BASE}/api/trpc/${path}${qs}`, { headers })
    } else {
      res = await fetch(`${BASE}/api/trpc/${path}`, { method: 'POST', headers, body: JSON.stringify({ json: input ?? null }) })
    }
    this.store(res)
    const text = await res.text()
    const ms = Math.round(performance.now() - t0)
    let body = {}
    try {
      body = JSON.parse(text)
    } catch {
      body = { error: { json: { message: `non-JSON ${res.status}: ${text.slice(0, 200)}` } } }
    }
    timings.push({ path, ms, status: res.status })
    logCall(path, input, res, body, ms)
    return { res, body, ms }
  }
  async call(path, input, kind = 'mutation') {
    if (this.cookies.auth_token && Date.now() - (this.loginAt ?? 0) > 12 * 60 * 1000 && path !== 'auth.refresh') {
      await this.refresh()
    }
    let { res, body, ms } = await this.raw(path, input, kind)
    if (body.error && body.error.json?.data?.code === 'UNAUTHORIZED' && this.cookies.refresh_token && !path.startsWith('auth.') && !/PIN/.test(body.error.json?.message ?? '')) {
      await this.refresh()
      ;({ res, body, ms } = await this.raw(path, input, kind))
    }
    if (body.error) {
      const e = new Error(body.error.json?.message ?? JSON.stringify(body.error))
      e.code = body.error.json?.data?.code
      e.http = res.status
      e.ms = ms
      throw e
    }
    const out = body.result?.data?.json
    return out
  }
  async refresh() {
    const { body } = await this.raw('auth.refresh', null, 'mutation')
    if (body.error) console.log('  (refresh failed: ' + body.error.json?.message + ')')
    this.loginAt = Date.now()
  }
  q(path, input) {
    return this.call(path, input, 'query')
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}
const rp = (n) => 'Rp' + Number(n).toLocaleString('id-ID')
const eq = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005

// kind: 'checkout' | 'correction' | 'refusal' | 'check' | 'setup'
async function step(kind, name, fn) {
  currentStep = name
  const t0 = performance.now()
  try {
    const detail = await fn()
    const ms = Math.round(performance.now() - t0)
    results.push({ kind, name, ok: true, detail: detail ?? '', ms })
    console.log(`  OK   [${kind}] ${name}${detail ? ' — ' + detail : ''} (${ms}ms)`)
    return true
  } catch (e) {
    const ms = Math.round(performance.now() - t0)
    results.push({ kind, name, ok: false, detail: e.message, code: e.code, http: e.http, ms })
    console.log(`  FAIL [${kind}] ${name} — ${e.code ?? ''} ${e.message} (${ms}ms)`)
    if (kind !== 'refusal' || !/refused with 500|accepted, but|unexpected message/.test(e.message) || true)
      appendFileSync(ERRLOG, JSON.stringify({ time: new Date().toISOString(), stepFailed: name, kind, message: e.message, code: e.code ?? null, http: e.http ?? null, stack: e.stack?.split('\n').slice(0, 3) }) + '\n')
    return false
  }
}
async function expectRefusal(c, name, fn, pattern) {
  return step('refusal', name, async () => {
    try {
      expectingRefusal = true
      await fn()
    } catch (e) {
      expectingRefusal = false
      assert(e.http !== 500 && e.code !== 'INTERNAL_SERVER_ERROR', `refused with 500/INTERNAL: ${e.message}`)
      if (pattern) assert(pattern.test(e.message), `unexpected message: ${e.code} ${e.message}`)
      return `${e.code}: ${e.message}`
    }
    expectingRefusal = false
    throw new Error('accepted, but should have been refused')
  })
}

const c = new Client()
await step('setup', 'Login (same tenant)', async () => { await c.call('auth.login', { email: EMAIL, password: PASSWORD }); c.loginAt = Date.now() })
const [u] = sql(`select tenant_id from users where email='${EMAIL}'`)
const T = u.tenant_id
const outlet = (await c.q('outlets.getAll')).outlets[0]
const prods = sql(`select id, name from products where tenant_id='${T}'`)
const P = (n) => prods.find((p) => p.name === n)
let shift
await step('setup', 'Open shift 3 (opening Rp50.000)', async () => { shift = await c.call('shifts.open', { outletId: outlet.id, openingCash: 50000 }) })
let q1, q2
await step('checkout', 'QRIS checkout 1x Mie Ayam', async () => {
  q1 = await c.call('payments.startCheckout', { outletId: outlet.id, shiftId: shift.id, method: 'qris', items: [{ productId: P('Mie Ayam').id, quantity: 1 }] })
  assert(q1.status === 'pending' && eq(q1.amount, 15000), JSON.stringify(q1).slice(0, 200))
  return `${q1.transactionNumber} qrisAmount ${q1.qrisAmount} uniqueCode ${q1.uniqueCode}`
})
await step('checkout', 'Second QRIS same amount gets unique code', async () => {
  q2 = await c.call('payments.startCheckout', { outletId: outlet.id, shiftId: shift.id, method: 'qris', items: [{ productId: P('Mie Ayam').id, quantity: 1 }] })
  assert(q2.uniqueCode > 0 && eq(q2.amount, 15000), `uniqueCode ${q2.uniqueCode} amount ${q2.amount}`)
  return `qrisAmount ${q2.qrisAmount}`
})
await expectRefusal(c, 'QRIS confirm without reference refused', () => c.call('payments.confirmCheckout', { paymentId: q1.paymentId }), /REFERENCE_REQUIRED/)
await step('checkout', 'QRIS confirm #1 with reference', async () => {
  await c.call('payments.confirmCheckout', { paymentId: q1.paymentId, reference: 'REF' + RUN + 'A' })
  const [t] = sql(`select status, payment_method from transactions where id='${q1.transactionId}'`)
  assert(t.status === 'completed', t.status)
  return 'payment_method ' + t.payment_method
})
await expectRefusal(c, 'QRIS confirm #2 with same reference refused', () => c.call('payments.confirmCheckout', { paymentId: q2.paymentId, reference: 'REF' + RUN + 'A' }), /REFERENCE_USED/)
await step('checkout', 'QRIS confirm #2 with own reference', async () => {
  await c.call('payments.confirmCheckout', { paymentId: q2.paymentId, reference: 'REF' + RUN + 'B' })
  const [p] = sql(`select amount, unique_code, reference_code, status from payments where id='${q2.paymentId}'`)
  const [t] = sql(`select total_amount from transactions where id='${q2.transactionId}'`)
  assert(eq(t.total_amount, 15000) && eq(p.amount, 15000), JSON.stringify({ p, t }))
  return JSON.stringify(p)
})
let d1
await step('checkout', 'Debit card checkout (Ayam + Es Teh Rp30.000)', async () => {
  d1 = await c.call('payments.startCheckout', { outletId: outlet.id, shiftId: shift.id, method: 'debit', items: [{ productId: P('Ayam Geprek').id, quantity: 1 }, { productId: P('Es Teh Manis').id, quantity: 1 }] })
  assert(d1.status === 'paid' && eq(d1.amount, 30000), JSON.stringify(d1).slice(0, 200))
  const [t] = sql(`select status, payment_method, change_amount from transactions where id='${d1.transactionId}'`)
  assert(t.status === 'completed' && t.payment_method === 'card', JSON.stringify(t))
  return d1.transactionNumber
})
await step('correction', 'Refund debit sale Rp10.000 (no cash out)', async () => {
  const req = await c.call('transactions.refund', { transactionId: d1.transactionId, reason: 'Refund ke kartu debit', refundAmount: 10000 })
  await c.call('transactionApprovals.approve', { approvalId: req.approval.id, pin: PIN })
  const [r] = sql(`select cash_amount, payment_method from transaction_refunds where transaction_id='${d1.transactionId}'`)
  assert(eq(r.cash_amount, 0), JSON.stringify(r))
  return JSON.stringify(r)
})
await step('check', 'Close shift 3 with opening only (no cash sales) -> closed', async () => {
  await c.call('shifts.submit', { shiftId: shift.id, actualCash: 50000 })
  const [s] = sql(`select status, expected_cash from shifts where id='${shift.id}'`)
  assert(s.status === 'closed' && eq(s.expected_cash, 50000), JSON.stringify(s))
  return JSON.stringify(s)
})
await step('check', 'reconcile_tenant final', async () => {
  const o = sqlExec(`select reconcile_tenant('${T}')`)
  assert(o === '[]', o.slice(0, 800))
  return '0 issues'
})
await step('check', 'summary vs DB final', async () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
  const s = await c.q('transactions.getSummary', { dateFrom: today, dateTo: today })
  const net = (m) => sql(`select (select coalesce(sum(total_amount),0) from transactions where tenant_id='${T}' and status in ('completed','refunded') ${m ? `and payment_method='${m}'` : ''}) - (select coalesce(sum(amount),0) from transaction_refunds where tenant_id='${T}' ${m ? `and payment_method='${m}'` : ''}) n`)[0].n
  const pairs = [['totalRevenue', null], ['cashSales', 'cash'], ['cardSales', 'card'], ['transferSales', 'transfer'], ['ewalletSales', 'ewallet']]
  const bad = pairs.filter(([k, m]) => !eq(s[k], net(m))).map(([k, m]) => `${k} ${s[k]} != ${net(m)}`)
  assert(!bad.length, bad.join('; '))
  return JSON.stringify(s)
})
const failed = results.filter((r) => !r.ok)
console.log(`FOLLOWUP2 ${results.length - failed.length}/${results.length} ok`)
writeFileSync(DIR + 'followup2-results.json', JSON.stringify({ results, timings }, null, 2))
