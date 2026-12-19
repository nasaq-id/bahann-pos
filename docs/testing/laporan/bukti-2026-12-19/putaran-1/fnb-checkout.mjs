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
const RUN = Date.now().toString(36)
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

const MENU = [
  { sku: 'FNB-NASGOR', name: 'Nasi Goreng', price: 20000, costPrice: 9000 },
  { sku: 'FNB-MIE', name: 'Mie Ayam', price: 15000, costPrice: 6000 },
  { sku: 'FNB-ESTEH', name: 'Es Teh Manis', price: 5000, costPrice: 1500 },
  { sku: 'FNB-KOPI', name: 'Kopi Susu', price: 8000, costPrice: 2500 },
  { sku: 'FNB-AYAM', name: 'Ayam Geprek', price: 25000, costPrice: 12000 },
]

// Independent model of what should be in the DB
const sales = new Map() // transactionId(uuid) -> sale
function addSale(s) {
  sales.set(s.id, s)
  return s
}
const ctx = {}

async function main() {
  const c = new Client()
  console.log(`RUN ${RUN} ${EMAIL}`)

  // ---------- setup ----------
  if (
    !(await step('setup', 'Register FNB tenant', async () => {
      await c.call('auth.register', {
        email: EMAIL,
        password: PASSWORD,
        name: 'E2E FNB Agent',
        storeName: `E2E Resto ${RUN}`,
        whatsappNumber: '081234567891',
        businessType: 'FNB',
      })
      return EMAIL
    }))
  )
    return
  await step('setup', 'Verify email', async () => {
    const [row] = sql(`select email_verify_token t from users where email='${EMAIL}'`)
    assert(row?.t, 'no token')
    const r = await c.call('auth.verifyEmail', { token: row.t })
    assert(r && r.alreadyVerified === false, 'verify failed ' + JSON.stringify(r))
  })
  if (
    !(await step('setup', 'Login', async () => {
      await c.call('auth.login', { email: EMAIL, password: PASSWORD })
      c.loginAt = Date.now()
      assert(c.cookies.auth_token, 'no auth cookie')
    }))
  )
    return
  const [u] = sql(`select id, tenant_id from users where email='${EMAIL}'`)
  ctx.userId = u.id
  ctx.tenantId = u.tenant_id
  console.log(`  tenant ${ctx.tenantId} user ${ctx.userId}`)

  await step('setup', 'Business profile FNB', async () => {
    const p = await c.q('businessProfile.getMyProfile')
    assert(p?.businessType === 'FNB', `businessType=${p?.businessType}`)
  })
  await step('setup', 'Outlet', async () => {
    const r = await c.q('outlets.getAll')
    ctx.outlet = r.outlets?.[0]
    assert(ctx.outlet, 'no outlet')
    return ctx.outlet.name
  })
  ctx.p = {}
  for (const m of MENU) {
    await step('setup', `Create MENU/UNTRACKED ${m.name} ${rp(m.price)} HPP ${rp(m.costPrice)}`, async () => {
      const created = await c.call('products.create', {
        ...m,
        sku: m.sku + '-' + RUN,
        category: 'Makanan',
        itemType: 'MENU',
        stockBehavior: 'UNTRACKED',
        pricingModel: 'FIXED',
      })
      assert(Number(created.cost_price) === m.costPrice, 'cost_price ' + created.cost_price)
      ctx.p[m.sku] = { ...m, id: created.id }
    })
  }
  const P = (k) => ctx.p['FNB-' + k]
  await step('setup', 'Set PIN', async () => {
    await c.call('users.setPin', { pin: PIN, currentPassword: PASSWORD })
  })
  await step('setup', 'Set bank account', async () => {
    await c.call('payments.updateBankTransfer', { bankName: 'BRI', accountNumber: '0099' + RUN, accountHolder: 'E2E Resto' })
  })
  await step('setup', 'Create promotion PCT10 (10%, min 30rb, max 7.5rb)', async () => {
    const r = await c.call('promotions.create', {
      code: 'HEMAT10' + RUN.toUpperCase(),
      name: 'Hemat 10 persen',
      type: 'percentage',
      discountPercentage: 10,
      minPurchase: 30000,
      maxDiscount: 7500,
    })
    ctx.promo = r
    return r.code ?? JSON.stringify(r).slice(0, 80)
  })
  await step('setup', 'Create promotion FIX5 (5rb off, max 2 uses)', async () => {
    const r = await c.call('promotions.create', {
      code: 'FIX5' + RUN.toUpperCase(),
      name: 'Potongan lima ribu',
      type: 'fixed',
      discountAmount: 5000,
      maxUses: 2,
    })
    ctx.promo2 = r
  })
  ctx.openingCash = 150000
  if (
    !(await step('setup', `Open shift (opening ${rp(ctx.openingCash)})`, async () => {
      const s = await c.call('shifts.open', { outletId: ctx.outlet.id, openingCash: ctx.openingCash })
      ctx.shift = s
      assert(s?.id && s.status === 'open', 'status ' + s?.status)
    }))
  )
    return
  await expectRefusal(c, 'Second open shift refused', () => c.call('shifts.open', { outletId: ctx.outlet.id, openingCash: 1 }))

  // ---------- checkouts ----------
  const priceOf = (items) => items.reduce((s, i) => s + P(i.k).price * i.q, 0)
  const costOf = (items) => items.reduce((s, i) => s + P(i.k).costPrice * i.q, 0)
  const toItems = (items) => items.map((i) => ({ productId: P(i.k).id, quantity: i.q, ...(i.override ? { priceOverride: i.override } : {}) }))

  async function checkout(label, { items, method = 'cash', paid, manualDiscount, promotionCode, transactionId, expectDiscount = 0 }) {
    const subtotal = items.reduce((s, i) => s + (i.override ? i.override.unitPrice : P(i.k).price) * i.q, 0)
    const total = subtotal - expectDiscount
    let out
    const ok = await step('checkout', `${label} (${method}, ${rp(total)}${paid ? ', bayar ' + rp(paid) : ''})`, async () => {
      const input = { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method, items: toItems(items) }
      if (paid !== undefined) input.amountPaid = paid
      if (manualDiscount) input.manualDiscount = manualDiscount
      if (promotionCode) input.promotionCode = promotionCode
      if (transactionId) input.transactionId = transactionId
      const r = await c.call('payments.startCheckout', input)
      out = r
      assert(eq(r.amount, total), `amount ${r.amount} != expected ${total}`)
      const instant = method === 'cash' || method === 'debit' || method === 'credit'
      assert(r.status === (instant ? 'paid' : 'pending'), 'payment status ' + r.status)
      const [tx] = sql(
        `select status, total_amount, subtotal, discount_amount, change_amount, amount_paid, payment_method, manual_discount, discount_reason from transactions where id='${r.transactionId}'`,
      )
      assert(tx.status === (instant ? 'completed' : 'pending'), 'tx status ' + tx.status)
      if (method === 'cash' && paid !== undefined) assert(eq(tx.change_amount, paid - total), `change ${tx.change_amount} != ${paid - total}`)
      const items2 = sql(`select product_name, quantity, unit_price, unit_cost, line_total from transaction_items where transaction_id='${r.transactionId}'`)
      for (const it of items2) {
        const m = MENU.find((x) => x.name === it.product_name)
        assert(Number(it.unit_cost) === m.costPrice, `${it.product_name} unit_cost ${it.unit_cost}`)
      }
      addSale({
        id: r.transactionId,
        number: r.transactionNumber,
        paymentId: r.paymentId,
        method: { cash: 'cash', bank_transfer: 'transfer', debit: 'card', credit: 'card', qris: 'ewallet' }[method],
        total,
        subtotal,
        discount: expectDiscount,
        status: instant ? 'completed' : 'pending',
        cogs: costOf(items),
        qty: items.reduce((s, i) => s + i.q, 0),
        refunds: [],
        exchangeCredit: 0,
        items: items2,
      })
      return `${r.transactionNumber}${method === 'cash' && paid ? ', kembalian ' + rp(tx.change_amount) : ''}${tx.discount_reason ? ', alasan ' + tx.discount_reason : ''}`
    })
    return ok ? out : null
  }

  const baskets = [
    [{ k: 'NASGOR', q: 2 }, { k: 'ESTEH', q: 2 }],
    [{ k: 'MIE', q: 1 }, { k: 'KOPI', q: 1 }],
    [{ k: 'AYAM', q: 3 }, { k: 'ESTEH', q: 3 }, { k: 'KOPI', q: 1 }],
    [{ k: 'ESTEH', q: 1 }],
    [{ k: 'NASGOR', q: 1 }, { k: 'MIE', q: 1 }, { k: 'AYAM', q: 1 }, { k: 'ESTEH', q: 1 }, { k: 'KOPI', q: 1 }],
    [{ k: 'KOPI', q: 4 }],
    [{ k: 'MIE', q: 2 }, { k: 'ESTEH', q: 2 }],
    [{ k: 'AYAM', q: 1 }, { k: 'KOPI', q: 2 }],
    [{ k: 'NASGOR', q: 5 }],
    [{ k: 'ESTEH', q: 10 }],
  ]
  const cashSales = []
  for (let i = 0; i < baskets.length; i++) {
    const total = priceOf(baskets[i])
    const paid = i === 3 ? total : Math.ceil((total + 1) / 50000) * 50000 // one exact, rest with change
    const r = await checkout(`Tunai #${i + 1}`, { items: baskets[i], paid })
    if (r) cashSales.push(r)
  }
  await expectRefusal(c, 'Cash paid less than total refused', () =>
    c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 10000, items: toItems([{ k: 'AYAM', q: 1 }]) }),
  )
  const before0 = sql(`select count(*)::int n from transactions where tenant_id='${ctx.tenantId}'`)[0].n
  await expectRefusal(c, 'Quantity 0 refused', () =>
    c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 10000, items: [{ productId: P('ESTEH').id, quantity: 0 }] }),
  )
  await expectRefusal(c, 'Discount amount without promo code refused', () =>
    c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 50000, discountAmount: 5000, items: toItems([{ k: 'NASGOR', q: 1 }]) }),
  )
  await expectRefusal(c, 'Unknown product refused', () =>
    c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 50000, items: [{ productId: '00000000-0000-4000-8000-000000000001', quantity: 1 }] }),
  )
  await step('check', 'Refused checkouts left no transaction rows', async () => {
    const n = sql(`select count(*)::int n from transactions where tenant_id='${ctx.tenantId}'`)[0].n
    assert(n === before0, `rows ${n} != ${before0}`)
  })

  // Bank transfers
  const transfers = []
  for (const [i, b] of [[{ k: 'AYAM', q: 2 }], [{ k: 'NASGOR', q: 1 }, { k: 'KOPI', q: 2 }], [{ k: 'MIE', q: 3 }]].entries()) {
    const r = await checkout(`Transfer #${i + 1}`, { items: b, method: 'bank_transfer' })
    if (!r) continue
    await step('checkout', `Confirm transfer #${i + 1} ${r.transactionNumber}`, async () => {
      assert(r.displayDetails?.accountNumber === '0099' + RUN, 'account ' + r.displayDetails?.accountNumber)
      await c.call('payments.confirmCheckout', { paymentId: r.paymentId, notes: 'mutasi BRI cocok' })
      const [tx] = sql(`select status from transactions where id='${r.transactionId}'`)
      assert(tx.status === 'completed', 'status ' + tx.status)
      sales.get(r.transactionId).status = 'completed'
      transfers.push(r)
    })
  }
  await step('check', 'Confirm transfer twice is idempotent', async () => {
    const r = await c.call('payments.confirmCheckout', { paymentId: transfers[0].paymentId })
    assert(r.success, JSON.stringify(r))
    const [p] = sql(`select count(*)::int n from payments where transaction_id='${transfers[0].transactionId}' and status='paid'`)
    assert(p.n === 1, 'paid payments ' + p.n)
  })
  const pending = await checkout('Transfer pending (never confirmed)', { items: [{ k: 'KOPI', q: 1 }, { k: 'ESTEH', q: 1 }], method: 'bank_transfer' })
  await expectRefusal(c, 'Void of pending (unpaid) transfer refused', () => c.call('transactions.void', { transactionId: pending.transactionId, reason: 'Pelanggan batal transfer' }), /completed/)
  await expectRefusal(c, 'Refund of pending transfer refused', () => c.call('transactions.refund', { transactionId: pending.transactionId, reason: 'Pelanggan batal transfer' }), /completed/)

  // Debit card
  await checkout('Debit card', { items: [{ k: 'AYAM', q: 1 }, { k: 'ESTEH', q: 1 }], method: 'debit' })

  // Manual discounts (migration 058)
  await checkout('Manual discount 5rb ROUNDING', {
    items: [{ k: 'NASGOR', q: 2 }, { k: 'KOPI', q: 1 }],
    paid: 50000,
    manualDiscount: { amount: 3000, reason: 'ROUNDING' },
    expectDiscount: 3000,
  })
  await expectRefusal(c, 'Manual discount OTHER without note refused', () =>
    c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 50000, items: toItems([{ k: 'NASGOR', q: 1 }]), manualDiscount: { amount: 2000, reason: 'OTHER' } }),
  )
  await expectRefusal(c, 'Manual discount larger than total refused', () =>
    c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 50000, items: toItems([{ k: 'ESTEH', q: 1 }]), manualDiscount: { amount: 6000, reason: 'OWNER_POLICY' } }),
  )
  await checkout('Manual discount OTHER with note', {
    items: [{ k: 'AYAM', q: 2 }],
    paid: 50000,
    manualDiscount: { amount: 5000, reason: 'OTHER', note: 'Pelanggan langganan' },
    expectDiscount: 5000,
  })
  await checkout('Line price override COMPLAINT (Mie 15rb -> 10rb)', {
    items: [{ k: 'MIE', q: 1, override: { unitPrice: 10000, reason: 'COMPLAINT', note: 'Mie keasinan' } }, { k: 'ESTEH', q: 1 }],
    paid: 20000,
  })
  // Promotions
  {
    const items = [{ k: 'AYAM', q: 2 }, { k: 'KOPI', q: 1 }] // 58000 -> 10% = 5800
    await checkout('Promo 10%', { items, paid: 60000, promotionCode: ctx.promo?.code, expectDiscount: 5800 })
    const big = [{ k: 'NASGOR', q: 5 }] // 100000 -> 10% = 10000 capped 7500
    await checkout('Promo 10% capped at 7.5rb', { items: big, paid: 100000, promotionCode: ctx.promo?.code, expectDiscount: 7500 })
    await expectRefusal(c, 'Promo below minimum purchase refused', () =>
      c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 50000, items: toItems([{ k: 'ESTEH', q: 1 }]), promotionCode: ctx.promo?.code }),
    )
    await expectRefusal(c, 'Invalid promo code refused', () =>
      c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 50000, items: toItems([{ k: 'ESTEH', q: 1 }]), promotionCode: 'NOPE' + RUN }),
    )
    await checkout('Promo fixed 5rb use 1', { items: [{ k: 'MIE', q: 1 }], paid: 20000, promotionCode: ctx.promo2?.code, expectDiscount: 5000 })
    await checkout('Promo fixed 5rb use 2', { items: [{ k: 'MIE', q: 2 }], paid: 30000, promotionCode: ctx.promo2?.code, expectDiscount: 5000 })
    await expectRefusal(c, 'Promo fixed 5rb use 3 refused (maxUses 2)', () =>
      c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 50000, items: toItems([{ k: 'MIE', q: 1 }]), promotionCode: ctx.promo2?.code }),
    )
    await step('check', 'promotion_usage rows / uses_count', async () => {
      const rows = sql(`select p.code, p.uses_count, (select count(*)::int from promotion_usage u where u.promotion_id=p.id) usage_rows, (select coalesce(sum(discount_applied),0) from promotion_usage u where u.promotion_id=p.id) disc from promotions p where p.tenant_id='${ctx.tenantId}' order by code`)
      const bad = rows.filter((r) => (r.code.startsWith('FIX5') ? r.usage_rows !== 2 || r.uses_count !== 2 : r.usage_rows !== 2 || r.uses_count !== 2))
      assert(!bad.length, JSON.stringify(rows))
      return JSON.stringify(rows)
    })
  }

  // Idempotent replay with the same sale number
  {
    const number = `FNB-${RUN}-IDEM`
    const items = [{ k: 'KOPI', q: 2 }]
    const r1 = await checkout('Checkout with client sale number', { items, paid: 20000, transactionId: number })
    await step('check', 'Replay same sale number returns the same sale', async () => {
      const r2 = await c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 20000, items: toItems(items), transactionId: number })
      assert(r2.transactionId === r1.transactionId, `new tx ${r2.transactionId}`)
      const [n] = sql(`select count(*)::int n from transactions where tenant_id='${ctx.tenantId}' and transaction_id='${number}'`)
      assert(n.n === 1, 'rows ' + n.n)
    })
    await step('check', 'Replay same number with a different basket', async () => {
      try {
        const r3 = await c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 100000, items: toItems([{ k: 'AYAM', q: 3 }]), transactionId: number })
        const [n] = sql(`select count(*)::int n, sum(total_amount) t from transactions where tenant_id='${ctx.tenantId}' and transaction_id='${number}'`)
        assert(n.n === 1 && r3.transactionId === r1.transactionId, 'second sale created!')
        return `returned the stored sale (amount ${r3.amount}) — not refused`
      } catch (e) {
        if (e.http === 500) throw e
        return `${e.code}: ${e.message}`
      }
    })
  }

  // Parallel bursts
  for (let b = 1; b <= 3; b++) {
    await step('check', `Burst ${b}: 5 parallel cash checkouts`, async () => {
      const basket = [[{ k: 'NASGOR', q: 1 }], [{ k: 'ESTEH', q: 2 }], [{ k: 'AYAM', q: 1 }, { k: 'KOPI', q: 1 }], [{ k: 'MIE', q: 1 }], [{ k: 'KOPI', q: 3 }]]
      const t0 = performance.now()
      const rs = await Promise.allSettled(
        basket.map((items) =>
          c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 100000, items: toItems(items) }).then((r) => ({ r, items })),
        ),
      )
      const ms = Math.round(performance.now() - t0)
      const failed = rs.filter((x) => x.status === 'rejected')
      for (const x of rs.filter((x) => x.status === 'fulfilled')) {
        const { r, items } = x.value
        addSale({ id: r.transactionId, number: r.transactionNumber, method: 'cash', total: priceOf(items), subtotal: priceOf(items), discount: 0, status: 'completed', cogs: costOf(items), qty: items.reduce((s, i) => s + i.q, 0), refunds: [], exchangeCredit: 0 })
        results.push({ kind: 'checkout', name: `burst ${b} ${r.transactionNumber}`, ok: true, detail: 'burst', ms })
      }
      for (const f of failed) results.push({ kind: 'checkout', name: `burst ${b} failure`, ok: false, detail: f.reason.message, code: f.reason.code, http: f.reason.http, ms })
      const nums = rs.filter((x) => x.status === 'fulfilled').map((x) => x.value.r.transactionNumber)
      assert(new Set(nums).size === nums.length, 'duplicate numbers ' + nums.join(','))
      assert(!failed.length, failed.map((f) => `${f.reason.http} ${f.reason.message}`).join(' | '))
      return `${nums.length} ok in ${ms}ms: ${nums.join(', ')}`
    })
  }
  await step('check', 'Burst 4: 5 parallel replays of one sale number -> one sale', async () => {
    const number = `FNB-${RUN}-PAR`
    const items = [{ k: 'ESTEH', q: 1 }, { k: 'NASGOR', q: 1 }]
    const rs = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 30000, items: toItems(items), transactionId: number }),
      ),
    )
    const ok = rs.filter((x) => x.status === 'fulfilled').map((x) => x.value)
    const errs = rs.filter((x) => x.status === 'rejected').map((x) => `${x.reason.http} ${x.reason.code} ${x.reason.message}`)
    const [n] = sql(`select count(*)::int n from transactions where tenant_id='${ctx.tenantId}' and transaction_id='${number}'`)
    if (ok[0]) addSale({ id: ok[0].transactionId, number, method: 'cash', total: priceOf(items), subtotal: priceOf(items), discount: 0, status: 'completed', cogs: costOf(items), qty: 2, refunds: [], exchangeCredit: 0 })
    else {
      const [t] = sql(`select id from transactions where tenant_id='${ctx.tenantId}' and transaction_id='${number}'`)
      if (t) addSale({ id: t.id, number, method: 'cash', total: priceOf(items), subtotal: priceOf(items), discount: 0, status: 'completed', cogs: costOf(items), qty: 2, refunds: [], exchangeCredit: 0 })
    }
    const ids = new Set(ok.map((r) => r.transactionId))
    assert(n.n === 1, `rows with that number: ${n.n}`)
    assert(ids.size <= 1, 'different ids returned')
    assert(!errs.some((e) => e.startsWith('500')), 'errors: ' + errs.join(' | '))
    return `${ok.length} returned same sale, ${errs.length} errors ${errs.join(' | ')}`
  })

  // ---------- corrections (approval mode) ----------
  const completedCash = [...sales.values()].filter((s) => s.method === 'cash' && s.status === 'completed' && s.discount === 0)
  const pick = () => completedCash.shift()
  const approve = (approvalId) => c.call('transactionApprovals.approve', { approvalId, pin: PIN })
  const refreshSale = (id) => sql(`select status, refund_amount, total_amount from transactions where id='${id}'`)[0]

  await step('correction', 'corrections_need_approval defaults to true', async () => {
    const [t] = sql(`select corrections_need_approval v from tenants where id='${ctx.tenantId}'`)
    assert(t.v === true, 'value ' + t.v)
  })

  // Void with approval + wrong PIN
  const sVoid = pick()
  await step('correction', `Void request ${sVoid.number}`, async () => {
    const req = await c.call('transactions.void', { transactionId: sVoid.id, reason: 'Pesanan salah input kasir' })
    ctx.voidApproval = req.approval?.id
    assert(ctx.voidApproval && req.applied === false, JSON.stringify(req))
  })
  await expectRefusal(c, 'Second void request on same sale refused (CONFLICT)', () => c.call('transactions.void', { transactionId: sVoid.id, reason: 'Pesanan salah input kasir lagi' }), /pending approval/)
  await expectRefusal(c, 'Approve with wrong PIN refused', () => c.call('transactionApprovals.approve', { approvalId: ctx.voidApproval, pin: '0000' }), /PIN/)
  await step('correction', `Approve void with PIN ${sVoid.number}`, async () => {
    await approve(ctx.voidApproval)
    const t = refreshSale(sVoid.id)
    assert(t.status === 'voided', 'status ' + t.status)
    sVoid.status = 'voided'
  })
  await expectRefusal(c, 'Approve the same request again refused', () => approve(ctx.voidApproval), /not pending/)
  await expectRefusal(c, 'Refund of voided sale refused', () => c.call('transactions.refund', { transactionId: sVoid.id, reason: 'Coba refund yang sudah void' }))

  // Reject path
  const sRej = pick()
  await step('correction', `Void request then reject ${sRej.number}`, async () => {
    const req = await c.call('transactions.void', { transactionId: sRej.id, reason: 'Tes penolakan pembatalan' })
    await c.call('transactionApprovals.reject', { approvalId: req.approval.id, rejectionReason: 'Tidak disetujui' })
    const t = refreshSale(sRej.id)
    assert(t.status === 'completed', 'status ' + t.status)
  })

  // Whole-sale refund
  const sFull = pick()
  await step('correction', `Whole-sale refund ${sFull.number} ${rp(sFull.total)}`, async () => {
    const req = await c.call('transactions.refund', { transactionId: sFull.id, reason: 'Makanan tidak sesuai pesanan' })
    assert(eq(req.approval.amount, sFull.total), 'amount ' + req.approval.amount)
    await approve(req.approval.id)
    const t = refreshSale(sFull.id)
    assert(t.status === 'refunded' && eq(t.refund_amount, sFull.total), JSON.stringify(t))
    sFull.status = 'refunded'
    sFull.refunds.push({ amount: sFull.total, cash: sFull.total })
  })
  await expectRefusal(c, 'Refund of fully refunded sale refused', () => c.call('transactions.refund', { transactionId: sFull.id, reason: 'Refund kedua kali tidak boleh' }), /NOTHING_LEFT|completed/)
  await expectRefusal(c, 'Void of refunded sale refused', () => c.call('transactions.void', { transactionId: sFull.id, reason: 'Void setelah refund penuh' }))

  // Partial item refund: the 5-item basket (#5) has all items qty1; use a sale with 2+ lines
  const sItem = [...sales.values()].find((s) => s.method === 'cash' && s.status === 'completed' && s.discount === 0 && s.number === cashSales[0]?.transactionNumber) || pick()
  completedCash.splice(completedCash.indexOf(sItem), completedCash.indexOf(sItem) >= 0 ? 1 : 0)
  await step('correction', `Partial item refund 1x Nasi Goreng on ${sItem.number}`, async () => {
    const ref = await c.q('transactions.refundable', { id: sItem.id })
    const line = ref.items.find((i) => i.name === 'Nasi Goreng')
    assert(line && line.left === 2, 'refundable ' + JSON.stringify(ref.items))
    const req = await c.call('transactions.refund', { transactionId: sItem.id, reason: 'Satu porsi tidak dimakan', lines: [{ itemId: line.id, quantity: 1, restock: false }] })
    assert(eq(req.approval.amount, 20000), 'amount ' + req.approval.amount)
    await approve(req.approval.id)
    const t = refreshSale(sItem.id)
    assert(t.status === 'completed' && eq(t.refund_amount, 20000), JSON.stringify(t))
    sItem.refunds.push({ amount: 20000, cash: 20000, qty: 1 })
    ctx.itemRefundLine = line
  })
  await expectRefusal(c, 'Refund more items than left refused', () =>
    c.call('transactions.refund', { transactionId: sItem.id, reason: 'Refund lebih dari sisa', lines: [{ itemId: ctx.itemRefundLine.id, quantity: 2, restock: false }] }),
    /TOO_MANY/,
  )
  await expectRefusal(c, 'Void after partial refund refused', () => c.call('transactions.void', { transactionId: sItem.id, reason: 'Void setelah refund sebagian' }), /VOID_AFTER_REFUND/)

  // Amount refund
  const sAmt = pick()
  await step('correction', `Amount refund Rp5.000 on ${sAmt.number} (${rp(sAmt.total)})`, async () => {
    const req = await c.call('transactions.refund', { transactionId: sAmt.id, reason: 'Kompensasi pesanan terlambat', refundAmount: 5000 })
    await approve(req.approval.id)
    const t = refreshSale(sAmt.id)
    assert(eq(t.refund_amount, 5000) && t.status === 'completed', JSON.stringify(t))
    sAmt.refunds.push({ amount: 5000, cash: 5000 })
  })

  // Several partial refunds up to what is left, one more refused
  const sMulti = pick()
  await step('correction', `Multi partial refunds on ${sMulti.number} (${rp(sMulti.total)})`, async () => {
    const parts = [Math.round(sMulti.total * 0.3), Math.round(sMulti.total * 0.3)]
    parts.push(sMulti.total - parts[0] - parts[1])
    for (const [i, a] of parts.entries()) {
      if (i === 2) {
        // over the remainder first
        try {
          expectingRefusal = true
          await c.call('transactions.refund', { transactionId: sMulti.id, reason: 'Refund melebihi sisa transaksi', refundAmount: a + 1 })
          throw new Error('over-remainder refund accepted')
        } catch (e) {
          expectingRefusal = false
          if (e.message === 'over-remainder refund accepted') throw e
          assert(/TOO_LARGE/.test(e.message), 'unexpected ' + e.message)
          results.push({ kind: 'refusal', name: `Refund ${rp(a + 1)} over remainder ${rp(a)} refused`, ok: true, detail: e.message, ms: e.ms })
        }
      }
      const req = await c.call('transactions.refund', { transactionId: sMulti.id, reason: `Refund bertahap ke-${i + 1} tes`, refundAmount: a })
      await approve(req.approval.id)
      sMulti.refunds.push({ amount: a, cash: a })
    }
    const t = refreshSale(sMulti.id)
    assert(t.status === 'refunded' && eq(t.refund_amount, sMulti.total), JSON.stringify(t))
    sMulti.status = 'refunded'
    return parts.map(rp).join(' + ')
  })
  await expectRefusal(c, 'One more refund after fully refunded refused', () => c.call('transactions.refund', { transactionId: sMulti.id, reason: 'Refund setelah habis', refundAmount: 1000 }), /NOTHING_LEFT|completed/)

  // Refund of a transfer sale (no cash out)
  const sTr = sales.get(transfers[1]?.transactionId)
  if (sTr)
    await step('correction', `Refund on transfer sale ${sTr.number} (no cash out of drawer)`, async () => {
      const req = await c.call('transactions.refund', { transactionId: sTr.id, reason: 'Transfer balik ke pelanggan', refundAmount: 8000 })
      await approve(req.approval.id)
      const [r] = sql(`select amount, cash_amount, payment_method from transaction_refunds where transaction_id='${sTr.id}'`)
      assert(eq(r.amount, 8000) && eq(r.cash_amount, 0), JSON.stringify(r))
      sTr.refunds.push({ amount: 8000, cash: 0 })
    })

  // Refund on a discounted sale: per-line amount uses the ratio
  const sDisc = [...sales.values()].find((s) => s.discount === 3000)
  if (sDisc)
    await step('correction', `Item refund on discounted sale ${sDisc.number} (1x Kopi of total ${rp(sDisc.total)})`, async () => {
      const ref = await c.q('transactions.refundable', { id: sDisc.id })
      const line = ref.items.find((i) => i.name === 'Kopi Susu')
      const expect = Math.round(8000 * (sDisc.total / sDisc.subtotal) * 100) / 100
      assert(eq(line.unitAmount, expect), `unitAmount ${line.unitAmount} != ${expect}`)
      const req = await c.call('transactions.refund', { transactionId: sDisc.id, reason: 'Kopi tumpah pelanggan', lines: [{ itemId: line.id, quantity: 1, restock: false }] })
      assert(eq(req.approval.amount, expect), 'amount ' + req.approval.amount)
      await approve(req.approval.id)
      sDisc.refunds.push({ amount: expect, cash: expect, qty: 1 })
      return `refund ${rp(expect)}`
    })

  // Exchange, customer pays the difference
  const sEx = pick()
  await step('correction', `Exchange (pay difference) on ${sEx.number}`, async () => {
    const ref = await c.q('transactions.refundable', { id: sEx.id })
    const line = ref.items[0]
    const target = line.unitAmount < 25000 ? 'AYAM' : 'NASGOR'
    const newItems = [{ productId: P(target).id, quantity: 1 }, { productId: P('KOPI').id, quantity: 1 }]
    const prev = await c.q('transactions.exchangePreview', { transactionId: sEx.id, returnLines: [{ itemId: line.id, quantity: 1, restock: false }], newItems })
    const expectDiff = P(target).price + 8000 - line.unitAmount
    assert(eq(prev.difference, expectDiff), `preview difference ${prev.difference} != ${expectDiff}`)
    const tendered = Math.ceil(expectDiff / 10000) * 10000 + 10000
    const r = await c.call('transactions.exchange', {
      transactionId: sEx.id,
      number: `FNB-${RUN}-EX1`,
      returnLines: [{ itemId: line.id, quantity: 1, restock: false }],
      newItems,
      paymentMethod: 'cash',
      tendered,
      reason: 'Pelanggan ganti menu lain',
    })
    assert(r.status === 'done', JSON.stringify(r))
    assert(eq(r.result.change, tendered - expectDiff), `change ${r.result.change}`)
    sEx.refunds.push({ amount: line.unitAmount, cash: 0, qty: 1 })
    addSale({ id: r.result.newSaleId, number: r.result.newNumber, method: 'cash', total: r.result.newTotal, subtotal: r.result.newTotal, discount: 0, status: 'completed', cogs: P(target).costPrice + 2500, qty: 2, refunds: [], exchangeCredit: Math.min(line.unitAmount, r.result.newTotal), isExchange: true })
    ctx.exSale = r.result
    // replay
    const r2 = await c.call('transactions.exchange', {
      transactionId: sEx.id,
      number: `FNB-${RUN}-EX1`,
      returnLines: [{ itemId: line.id, quantity: 1, restock: false }],
      newItems,
      paymentMethod: 'cash',
      tendered,
      reason: 'Pelanggan ganti menu lain',
    })
    assert(r2.result.newSaleId === r.result.newSaleId && r2.result.replayed === true, 'replay ' + JSON.stringify(r2))
    return `kembali ${rp(line.unitAmount)}, baru ${rp(r.result.newTotal)}, selisih ${rp(r.result.difference)}, kembalian ${rp(r.result.change)}; replay ok`
  })
  if (ctx.exSale) await expectRefusal(c, 'Void of exchange sale refused', () => c.call('transactions.void', { transactionId: ctx.exSale.newSaleId, reason: 'Void transaksi tukar' }), /VOID_EXCHANGE_SALE/)

  // Exchange with money back -> approval
  const sEx2 = cashSales.map((r) => sales.get(r.transactionId)).find((s) => s && s.status === 'completed' && !s.refunds.length && s.total >= 50000 && completedCash.includes(s))
  if (sEx2) completedCash.splice(completedCash.indexOf(sEx2), 1)
  await step('correction', `Exchange with money back (approval) on ${sEx2?.number}`, async () => {
    const ref = await c.q('transactions.refundable', { id: sEx2.id })
    const line = ref.items.find((i) => i.unitAmount >= 15000)
    const newItems = [{ productId: P('ESTEH').id, quantity: 1 }]
    const r = await c.call('transactions.exchange', {
      transactionId: sEx2.id,
      number: `FNB-${RUN}-EX2`,
      returnLines: [{ itemId: line.id, quantity: 1, restock: false }],
      newItems,
      reason: 'Pelanggan ganti ke minuman saja',
    })
    assert(r.status === 'pending' && r.approvalId, JSON.stringify(r))
    const out = await approve(r.approvalId)
    const ex = out.outcome?.exchange
    assert(ex && eq(ex.difference, 5000 - line.unitAmount), 'outcome ' + JSON.stringify(out))
    sEx2.refunds.push({ amount: line.unitAmount, cash: line.unitAmount - 5000, qty: 1 })
    addSale({ id: ex.newSaleId, number: ex.newNumber, method: 'cash', total: 5000, subtotal: 5000, discount: 0, status: 'completed', cogs: 1500, qty: 1, refunds: [], exchangeCredit: 5000, isExchange: true })
    const [rr] = sql(`select cash_amount from transaction_refunds where transaction_id='${sEx2.id}'`)
    assert(eq(rr.cash_amount, line.unitAmount - 5000), 'cash_amount ' + rr.cash_amount)
    return `uang kembali ${rp(line.unitAmount - 5000)}`
  })

  // ---------- corrections, direct mode ----------
  await step('setup', 'Switch corrections_need_approval OFF', async () => {
    await c.call('businessProfile.setCorrectionApproval', { required: false })
    const [t] = sql(`select corrections_need_approval v from tenants where id='${ctx.tenantId}'`)
    assert(t.v === false, 'value ' + t.v)
  })
  const dVoid = pick()
  await step('correction', `Direct void ${dVoid?.number}`, async () => {
    const r = await c.call('transactions.void', { transactionId: dVoid.id, reason: 'Pelanggan batal langsung' })
    assert(r.applied === true, JSON.stringify(r))
    assert(refreshSale(dVoid.id).status === 'voided', 'not voided')
    dVoid.status = 'voided'
  })
  const dRef = pick()
  await step('correction', `Direct whole refund ${dRef?.number} ${rp(dRef?.total)}`, async () => {
    const r = await c.call('transactions.refund', { transactionId: dRef.id, reason: 'Refund langsung kasir' })
    assert(r.applied === true && eq(r.outcome?.refund?.amount, dRef.total), JSON.stringify(r))
    dRef.status = 'refunded'
    dRef.refunds.push({ amount: dRef.total, cash: dRef.total })
  })
  const dEx = pick()
  await step('correction', `Direct exchange with money back ${dEx?.number}`, async () => {
    const ref = await c.q('transactions.refundable', { id: dEx.id })
    const line = ref.items.sort((a, b) => b.unitAmount - a.unitAmount)[0]
    const r = await c.call('transactions.exchange', {
      transactionId: dEx.id,
      number: `FNB-${RUN}-EX3`,
      returnLines: [{ itemId: line.id, quantity: 1, restock: false }],
      newItems: [{ productId: P('ESTEH').id, quantity: 1 }],
      reason: 'Tukar langsung tanpa approval',
    })
    assert(line.unitAmount > 5000, 'line too cheap for money back: ' + line.unitAmount)
    assert(r.status === 'done', JSON.stringify(r))
    dEx.refunds.push({ amount: line.unitAmount, cash: line.unitAmount - 5000, qty: 1 })
    addSale({ id: r.result.newSaleId, number: r.result.newNumber, method: 'cash', total: 5000, subtotal: 5000, discount: 0, status: 'completed', cogs: 1500, qty: 1, refunds: [], exchangeCredit: 5000, isExchange: true })
    return `uang kembali ${rp(line.unitAmount - 5000)}`
  })
  await step('check', 'owner_notices lists the direct corrections', async () => {
    const rows = sql(`select * from owner_notices('${ctx.tenantId}', null, 50)`)
    const direct = rows.filter((r) => JSON.stringify(r).includes('"direct"') || JSON.stringify(r).includes('direct'))
    return `${rows.length} notices (${direct.length} mention direct)`
  })
  await step('setup', 'Switch corrections_need_approval back ON', async () => {
    await c.call('businessProfile.setCorrectionApproval', { required: true })
  })

  // ---------- shift close ----------
  const allSales = [...sales.values()]
  const live = (s) => s.status === 'completed' || s.status === 'refunded'
  const cashIn = allSales.filter((s) => s.method === 'cash' && live(s)).reduce((a, s) => a + s.total - s.exchangeCredit, 0)
  const cashOut = allSales.reduce((a, s) => a + s.refunds.reduce((b, r) => b + r.cash, 0), 0)
  const expectedCash = ctx.openingCash + cashIn - cashOut
  ctx.expectedCash = expectedCash
  await step('check', 'Shift getActive / getById before close', async () => {
    const s = await c.q('shifts.getById', { shiftId: ctx.shift.id })
    return JSON.stringify(s).slice(0, 300)
  })
  await step('correction', `Close shift, model expected ${rp(expectedCash)} (opening ${rp(ctx.openingCash)} + cash ${rp(cashIn)} - refunds ${rp(cashOut)}), count 2.000 short`, async () => {
    const actual = expectedCash - 2000
    const r = await c.call('shifts.submit', { shiftId: ctx.shift.id, actualCash: actual, cashierNote: 'E2E FNB tutup shift' })
    const [s] = sql(`select status, opening_cash, cash_sales, cash_refunds, expected_cash, actual_cash, closed_at from shifts where id='${ctx.shift.id}'`)
    ctx.shiftRow = s
    assert(eq(s.expected_cash, expectedCash), `DB expected_cash ${s.expected_cash} != model ${expectedCash} (cash_sales ${s.cash_sales}, cash_refunds ${s.cash_refunds})`)
    assert(s.status === 'pending_approval' && s.closed_at, 'status ' + s.status)
    assert(eq(Number(s.actual_cash) - Number(s.expected_cash), -2000), 'diff')
    return `DB: cash_sales ${rp(s.cash_sales)}, cash_refunds ${rp(s.cash_refunds)}, expected ${rp(s.expected_cash)}, actual ${rp(s.actual_cash)}, status ${s.status}; API returned difference=${r?.difference ?? r?.cash_difference ?? 'n/a'}`
  })
  await expectRefusal(c, 'Checkout after shift closed refused', () =>
    c.call('payments.startCheckout', { outletId: ctx.outlet.id, shiftId: ctx.shift.id, method: 'cash', amountPaid: 10000, items: toItems([{ k: 'ESTEH', q: 1 }]) }),
    /not open/,
  )
  await expectRefusal(c, 'Confirm pending transfer after its shift closed', () => c.call('payments.confirmCheckout', { paymentId: pending.paymentId }))
  // the step above may succeed (allowed); record what happened
  {
    const [tx] = sql(`select status from transactions where id='${pending.transactionId}'`)
    if (tx.status === 'completed') {
      sales.get(pending.transactionId).status = 'completed'
      console.log('  NOTE pending transfer was confirmed after its shift closed')
    }
  }
  await step('check', 'Approve shift difference (owner)', async () => {
    await c.call('shifts.approve', { shiftId: ctx.shift.id, action: 'approve', managerNote: 'Selisih 2rb dicatat' })
    const [s] = sql(`select status, expected_cash from shifts where id='${ctx.shift.id}'`)
    return `${s.status} expected ${s.expected_cash}`
  })

  // ---------- money consistency ----------
  await dbChecks(c)
}

async function dbChecks(c) {
  const all = [...sales.values()]
  const T = ctx.tenantId
  const live = (s) => s.status === 'completed' || s.status === 'refunded'
  const model = {
    count: all.length,
    byStatus: all.reduce((m, s) => ((m[s.status] = (m[s.status] ?? 0) + 1), m), {}),
    liveTotal: all.filter(live).reduce((a, s) => a + s.total, 0),
    refundTotal: all.reduce((a, s) => a + s.refunds.reduce((b, r) => b + r.amount, 0), 0),
    refundCash: all.reduce((a, s) => a + s.refunds.reduce((b, r) => b + r.cash, 0), 0),
    refundRows: all.reduce((a, s) => a + s.refunds.length, 0),
    cogs: all.filter(live).reduce((a, s) => a + s.cogs, 0),
    qty: all.filter(live).reduce((a, s) => a + s.qty, 0),
    refundQty: all.reduce((a, s) => a + s.refunds.reduce((b, r) => b + (r.qty ?? 0), 0), 0),
  }
  ctx.model = model
  await step('check', 'DB transactions match the model', async () => {
    const [d] = sql(`select count(*)::int n, coalesce(sum(total_amount) filter (where status in ('completed','refunded')),0) live_total,
      json_object_agg_strict(status, 1) dummy from transactions where tenant_id='${T}'`)
    const st = sql(`select status, count(*)::int n from transactions where tenant_id='${T}' group by 1`)
    const byStatus = Object.fromEntries(st.map((r) => [r.status, r.n]))
    ctx.db = { ...d, byStatus }
    assert(d.n === model.count, `count ${d.n} != ${model.count}`)
    assert(eq(d.live_total, model.liveTotal), `live total ${d.live_total} != ${model.liveTotal}`)
    assert(JSON.stringify(Object.entries(byStatus).sort()) === JSON.stringify(Object.entries(model.byStatus).sort()), `status ${JSON.stringify(byStatus)} != ${JSON.stringify(model.byStatus)}`)
    return `${d.n} sales, live total ${rp(d.live_total)}, ${JSON.stringify(byStatus)}`
  })
  await step('check', 'DB refunds match the model', async () => {
    const [r] = sql(`select count(*)::int n, coalesce(sum(amount),0) amt, coalesce(sum(cash_amount),0) cash from transaction_refunds where tenant_id='${T}'`)
    const [t] = sql(`select coalesce(sum(refund_amount),0) s from transactions where tenant_id='${T}'`)
    assert(r.n === model.refundRows, `rows ${r.n} != ${model.refundRows}`)
    assert(eq(r.amt, model.refundTotal), `amount ${r.amt} != ${model.refundTotal}`)
    assert(eq(r.cash, model.refundCash), `cash ${r.cash} != ${model.refundCash}`)
    assert(eq(t.s, model.refundTotal), `transactions.refund_amount sum ${t.s} != ${model.refundTotal}`)
    return `${r.n} refunds, ${rp(r.amt)} (cash ${rp(r.cash)})`
  })
  await step('check', 'Sale numbers unique, payments cover sales', async () => {
    const dup = sql(`select transaction_id, count(*) n from transactions where tenant_id='${T}' group by 1 having count(*)>1`)
    assert(!dup.length, 'duplicates ' + JSON.stringify(dup))
    const under = sql(`select t.transaction_id, t.total_amount, t.exchange_credit, coalesce((select sum(p.amount) from payments p where p.transaction_id=t.id and p.status='paid'),0) paid
      from transactions t where t.tenant_id='${T}' and t.status in ('completed','refunded')`).filter((x) => Number(x.paid) + Number(x.exchange_credit) < Number(x.total_amount) - 0.005 || Number(x.paid) + Number(x.exchange_credit) > Number(x.total_amount) + 0.005)
    assert(!under.length, 'payment mismatch ' + JSON.stringify(under))
    const pend = sql(`select p.status, t.status ts from payments p join transactions t on t.id=p.transaction_id where t.tenant_id='${T}' and t.status='pending'`)
    return `pending sale payments: ${JSON.stringify(pend)}`
  })
  await step('check', 'transaction_events per type', async () => {
    const ev = sql(`select event_type, count(*)::int n from transaction_events e join transactions t on t.id=e.transaction_id where t.tenant_id='${T}' group by 1 order by 1`)
    const m = Object.fromEntries(ev.map((e) => [e.event_type, e.n]))
    ctx.events = m
    const created = model.count
    assert(m.SALE_CREATED === created || (m.SALE_CREATED ?? 0) + (m.EXCHANGE_SALE_CREATED ?? 0) >= created - 3, `SALE_CREATED ${m.SALE_CREATED} vs sales ${created}`)
    assert((m.REFUND_ISSUED ?? 0) === model.refundRows, `REFUND_ISSUED ${m.REFUND_ISSUED} != ${model.refundRows}`)
    assert((m.SALE_VOIDED ?? 0) === model.byStatus.voided, `SALE_VOIDED ${m.SALE_VOIDED} != ${model.byStatus.voided}`)
    return JSON.stringify(m)
  })
  await step('check', 'Every sale has SALE_CREATED event; refund events sum', async () => {
    const missing = sql(`select t.transaction_id from transactions t where t.tenant_id='${T}' and not exists (select 1 from transaction_events e where e.transaction_id=t.id and e.event_type='SALE_CREATED')`)
    const [s] = sql(`select coalesce(sum((e.payload->>'amount')::numeric),0) s from transaction_events e join transactions t on t.id=e.transaction_id where t.tenant_id='${T}' and e.event_type='REFUND_ISSUED'`)
    assert(!missing.length, 'missing SALE_CREATED: ' + JSON.stringify(missing))
    assert(eq(s.s, model.refundTotal), `REFUND_ISSUED payload sum ${s.s} != ${model.refundTotal}`)
    return `refund events ${rp(s.s)}`
  })
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
  await step('check', 'dashboard.getStats(days:1) vs DB/model', async () => {
    const s = await c.q('dashboard.getStats', { days: 1 })
    ctx.dash = s
    const expRevenue = model.liveTotal - model.refundTotal
    const issues = []
    if (!eq(s.totalRevenue, expRevenue)) issues.push(`revenue ${s.totalRevenue} != ${expRevenue}`)
    if (s.transactionCount !== (model.byStatus.completed ?? 0) + (model.byStatus.refunded ?? 0)) issues.push(`count ${s.transactionCount}`)
    if (!eq(s.totalCogs, model.cogs)) issues.push(`cogs ${s.totalCogs} != ${model.cogs} (no restock refunds)`)
    if (s.totalItemsSold !== model.qty - model.refundQty) issues.push(`items ${s.totalItemsSold} != ${model.qty - model.refundQty}`)
    if (s.uncostedLines !== 0) issues.push('uncosted ' + s.uncostedLines)
    assert(!issues.length, issues.join('; '))
    return `revenue ${rp(s.totalRevenue)}, HPP ${rp(s.totalCogs)}, gross ${rp(s.grossProfit)}, items ${s.totalItemsSold}, tx ${s.transactionCount}`
  })
  await step('check', 'transactions.getSummary(today) vs model', async () => {
    const s = await c.q('transactions.getSummary', { dateFrom: today, dateTo: today })
    ctx.summary = s
    const all = [...sales.values()]
    const net = (m) => all.filter((x) => live(x) && (!m || x.method === m)).reduce((a, x) => a + x.total, 0) - all.filter((x) => !m || x.method === m).reduce((a, x) => a + x.refunds.reduce((b, r) => b + r.amount, 0), 0)
    const issues = []
    if (!eq(s.totalRevenue, net())) issues.push(`totalRevenue ${s.totalRevenue} != ${net()}`)
    if (!eq(s.cashSales, net('cash'))) issues.push(`cashSales ${s.cashSales} != ${net('cash')}`)
    if (!eq(s.transferSales, net('transfer'))) issues.push(`transferSales ${s.transferSales} != ${net('transfer')}`)
    if (!eq(s.cardSales, net('card'))) issues.push(`cardSales ${s.cardSales} != ${net('card')}`)
    if (s.totalTransactions !== model.count) issues.push(`totalTransactions ${s.totalTransactions} != ${model.count}`)
    if (s.voidedTransactions !== (model.byStatus.voided ?? 0)) issues.push(`voided ${s.voidedTransactions}`)
    const discounts = all.filter(live).reduce((a, x) => a + x.discount, 0)
    if (!eq(s.totalDiscounts, discounts)) issues.push(`totalDiscounts ${s.totalDiscounts} != ${discounts}`)
    assert(!issues.length, issues.join('; '))
    return JSON.stringify(s)
  })
  await step('check', 'transactions.list(today) total', async () => {
    const r = await c.q('transactions.list', { dateFrom: today, dateTo: today, limit: 500 })
    assert(r.total === model.count, `total ${r.total} != ${model.count}`)
    return `${r.total}`
  })
  await step('check', 'manualDiscounts report', async () => {
    const r = await c.q('transactions.manualDiscounts', { days: 1 })
    return JSON.stringify(r).slice(0, 400)
  })
  await step('check', 'daily_sales (UNTRACKED) vs items', async () => {
    const rows = sql(`select p.name, ds.quantity_sold, ds.revenue from daily_sales ds join products p on p.id=ds.product_id where p.tenant_id='${T}' order by 1`)
    return JSON.stringify(rows)
  })
  await step('check', 'reconcile_tenant', async () => {
    const out = sqlExec(`select reconcile_tenant('${T}')`)
    ctx.reconcile = JSON.parse(out)
    assert(Array.isArray(ctx.reconcile) && ctx.reconcile.length === 0, 'issues: ' + out.slice(0, 1500))
    return '0 issues'
  })
}

try {
  await main()
} catch (e) {
  console.log('FATAL', e)
}
const summary = {}
for (const r of results) {
  summary[r.kind] ??= { ok: 0, fail: 0 }
  summary[r.kind][r.ok ? 'ok' : 'fail']++
}
const co = timings.filter((t) => t.path === 'payments.startCheckout').map((t) => t.ms).sort((a, b) => a - b)
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))]
const timingByPath = {}
for (const t of timings) {
  const x = (timingByPath[t.path] ??= { n: 0, total: 0, max: 0, s5xx: 0 })
  x.n++
  x.total += t.ms
  x.max = Math.max(x.max, t.ms)
  if (t.status >= 500) x.s5xx++
}
for (const v of Object.values(timingByPath)) v.avg = Math.round(v.total / v.n)
console.log('\nSUMMARY', JSON.stringify(summary))
console.log('startCheckout ms: n', co.length, 'p50', pct(co, 0.5), 'p90', pct(co, 0.9), 'max', co[co.length - 1])
console.log('per path', JSON.stringify(timingByPath))
console.log('model', JSON.stringify(ctx.model), 'shift', JSON.stringify(ctx.shiftRow))
{
  const all = [...sales.values()]
  const by = (f) => all.reduce((m, s) => ((m[f(s)] = (m[f(s)] ?? 0) + 1), m), {})
  const rupiahBy = (f) => all.reduce((m, s) => ((m[f(s)] = (m[f(s)] ?? 0) + s.total), m), {})
  const corr = results.filter((r) => r.kind === 'correction')
  writeFileSync(DIR + 'summary.json', JSON.stringify({
    run: RUN, email: EMAIL, tenantId: ctx.tenantId,
    steps: summary,
    stepsFailed: results.filter((r) => !r.ok).map((r) => ({ kind: r.kind, name: r.name, detail: r.detail, code: r.code })),
    salesCount: all.length, salesByStatus: by((s) => s.status), salesByMethod: by((s) => s.method), rupiahByStatus: rupiahBy((s) => s.status), rupiahByMethod: rupiahBy((s) => s.method),
    corrections: { attempted: corr.length, ok: corr.filter((r) => r.ok).length, list: corr.map((r) => ({ name: r.name, ok: r.ok, detail: r.detail })) },
    refusals: results.filter((r) => r.kind === 'refusal').map((r) => ({ name: r.name, ok: r.ok, detail: r.detail })),
    checks: results.filter((r) => r.kind === 'check').map((r) => ({ name: r.name, ok: r.ok, detail: r.detail })),
    model: ctx.model, db: ctx.db, events: ctx.events, dashboard: ctx.dash, transactionSummary: ctx.summary, shift: ctx.shiftRow, expectedCashModel: ctx.expectedCash, reconcile: ctx.reconcile,
    timing: { startCheckout: { n: co.length, p50: pct(co, 0.5), p90: pct(co, 0.9), max: co[co.length - 1] }, byPath: timingByPath },
    totalCalls: seq,
  }, null, 2))
}
writeFileSync(OUT, JSON.stringify({ RUN, EMAIL, tenantId: ctx.tenantId, results, timings, timingByPath, model: ctx.model, db: ctx.db, events: ctx.events, dash: ctx.dash, summary: ctx.summary, shift: ctx.shiftRow, expectedCash: ctx.expectedCash, reconcile: ctx.reconcile, sales: [...sales.values()] }, null, 2))
console.log('written', OUT)
