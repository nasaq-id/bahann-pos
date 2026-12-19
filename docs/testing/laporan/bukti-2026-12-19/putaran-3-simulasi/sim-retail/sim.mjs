// One busy trading day of a RETAIL store through the tRPC API. LOCAL throwaway stack only.
import { execFileSync } from 'node:child_process'
import { writeFileSync, appendFileSync, readFileSync, statSync } from 'node:fs'

const BASE = 'http://localhost:3123'
const DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE) || !/127\.0\.0\.1/.test(DB)) throw new Error('local only')
const OUT = '/private/tmp/claude-503/s/551668064825/scratchpad/sim-retail'
const SERVER_LOG = '/private/tmp/claude-503/s/551668064825/scratchpad/next-dev3.log'
const RUN = process.env.RUN || Date.now().toString(36)
const EMAIL = `ci+sim-retail-${RUN}@lakupos.test`
const PASSWORD = 'SimRetail!' + RUN
const CASHIER_PW = 'KasirSim!' + RUN
const PIN = '2580'
const logStartBytes = statSync(SERVER_LOG).size

function sql(q) {
  const out = execFileSync('psql', [DB, '-At', '-X', '-q', '-c', `select coalesce(json_agg(_r),'[]'::json) from (${q}) _r`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return JSON.parse(out.trim())
}
const sqlExec = (q) => execFileSync('psql', [DB, '-At', '-X', '-q', '-c', q], { encoding: 'utf8' })

const TXLOG = `${OUT}/transactions.jsonl`
const ERRLOG = `${OUT}/errors.jsonl`
const CONSOLE = `${OUT}/console.log`
writeFileSync(TXLOG, '')
writeFileSync(ERRLOG, '')
writeFileSync(CONSOLE, '')
const say = (...a) => {
  const line = a.join(' ')
  console.log(line)
  appendFileSync(CONSOLE, line + '\n')
}
const rp = (n) => (n == null ? '' : 'Rp' + Math.round(Number(n)).toLocaleString('id-ID'))
const fmtMs = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms')

let SEQ = 0
let PHASE = 'setup'
const calls = [] // every API call: {seq, path, ms, http, ok, phase, start}
const unexpected = [] // entries also written to errors.jsonl
const checks = []
function check(name, cond, detail = '') {
  checks.push({ name, ok: !!cond, detail: String(detail).slice(0, 2000) })
  say(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + String(detail).slice(0, 600) : ''}`)
}

function brief(path, input) {
  if (!input || typeof input !== 'object') return input
  if (/auth\.|setPin|createCashier/.test(path)) return { email: input.email, name: input.name, redacted: true }
  if (path === 'payments.updateQRIS') return { qrisPayload: input.qrisPayload?.slice(0, 20) + '…' }
  if (path === 'payments.startCheckout')
    return {
      tx: input.transactionId,
      method: input.method,
      amountPaid: input.amountPaid,
      items: input.items.map((i) => `${PNAME[i.productId] ?? i.productId.slice(0, 8)}x${i.quantity}`).join(' '),
      promo: input.promotionCode,
      manualDiscount: input.manualDiscount?.amount,
    }
  if (path === 'transactionApprovals.approve') return { approvalId: input.approvalId, pin: '<redacted>' }
  return input
}

class Client {
  constructor(name, userLabel) {
    this.name = name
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
  /**
   * opts: { kind, expect (true = a refusal is expected here, or a RegExp the error must match), label, abortMs, quiet }
   */
  async call(path, input, opts = {}) {
    const kind = opts.kind ?? 'mutation'
    const headers = { 'content-type': 'application/json', cookie: this.cookieHeader() }
    const t0 = performance.now()
    const start = Date.now()
    let res, text, aborted = false
    const ac = opts.abortMs ? new AbortController() : null
    const timer = ac ? setTimeout(() => ac.abort(), opts.abortMs) : null
    try {
      if (kind === 'query') {
        const qs = input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`
        res = await fetch(`${BASE}/api/trpc/${path}${qs}`, { headers, signal: ac?.signal })
      } else {
        res = await fetch(`${BASE}/api/trpc/${path}`, { method: 'POST', headers, body: JSON.stringify({ json: input ?? null }), signal: ac?.signal })
      }
      this.store(res)
      text = await res.text()
    } catch (e) {
      if (e.name === 'AbortError') aborted = true
      else text = JSON.stringify({ error: { json: { message: 'network: ' + e.message } } })
    } finally {
      if (timer) clearTimeout(timer)
    }
    const ms = Math.round(performance.now() - t0)
    let body = {}
    if (aborted) body = { error: { json: { message: 'CLIENT_ABORTED (simulated client timeout)' } } }
    else
      try {
        body = JSON.parse(text)
      } catch {
        body = { error: { json: { message: 'non-JSON response: ' + String(text).slice(0, 300) } } }
      }
    const http = aborted ? 0 : (res?.status ?? 0)
    const d = body?.result?.data?.json
    const err = body?.error?.json
    const seq = ++SEQ
    const expectOk = opts.expect == null
    let expectedRefusal = null
    if (err) {
      if (aborted && opts.abortMs) expectedRefusal = 'client-abort'
      else if (opts.expect === true) expectedRefusal = 'expected'
      else if (opts.expect instanceof RegExp && opts.expect.test(err.message ?? '')) expectedRefusal = 'expected'
      else if (typeof opts.expect === 'function' && opts.expect(err)) expectedRefusal = 'expected'
    }
    const isUnexpected = !!err && !expectedRefusal
    const isUnexpectedSuccess = !err && !expectOk && !opts.okAlsoFine
    const entry = {
      seq,
      time: new Date(start).toISOString(),
      phase: PHASE,
      cashier: this.name,
      call: path,
      label: opts.label ?? null,
      input: brief(path, input),
      ok: !err,
      httpStatus: http,
      ms,
      transactionNumber: d?.transactionNumber ?? input?.transactionId ?? null,
      transactionId: d?.transactionId ?? null,
      amount: d?.amount != null ? Number(d.amount) : null,
      method: input?.method ?? null,
      status: d?.status ?? d?.outcome?.status ?? null,
      change: opts.change ?? null,
      uniqueCode: d?.uniqueCode ?? null,
      errorCode: err?.data?.code ?? null,
      errorMessage: err?.message ?? null,
      expectedRefusal: expectedRefusal ?? (isUnexpectedSuccess ? 'EXPECTED-REFUSAL-BUT-ACCEPTED' : null),
    }
    appendFileSync(TXLOG, JSON.stringify(entry) + '\n')
    calls.push({ seq, path, ms, http, ok: !err, phase: PHASE, start, cashier: this.name })
    if (isUnexpected || isUnexpectedSuccess) {
      const u = { ...entry, fullInput: path.startsWith('auth') ? '<redacted>' : input, response: body, userCookie: this.name }
      unexpected.push(u)
      appendFileSync(ERRLOG, JSON.stringify(u) + '\n')
    }
    if (!opts.quiet && path !== 'payments.startCheckout') {
      const tag = String(seq).padStart(4, '0')
      say(
        `#${tag} ${err ? (expectedRefusal ? 'TOLAK(benar)' : 'ERR ') : isUnexpectedSuccess ? 'LOLOS(salah)' : 'OK  '} ${this.name.padEnd(6)} ${path} ${opts.label ?? ''} ${err ? `${http} ${err.data?.code ?? ''} "${String(err.message).replace(/\s+/g, ' ').slice(0, 160)}"` : ''} ${fmtMs(ms)}`,
      )
    }
    const r = { ok: !err, http, ms, data: d, err, seq, expectedRefusal, aborted }
    return r
  }
  q(path, input, opts = {}) {
    return this.call(path, input, { ...opts, kind: 'query' })
  }
  // throws on error (setup steps)
  async must(path, input, opts = {}) {
    const r = await this.call(path, input, opts)
    if (!r.ok) throw new Error(`${path} failed: ${r.http} ${r.err?.message}`)
    return r.data
  }
}

// deterministic RNG
let seed = Number.parseInt(RUN.replace(/[^0-9]/g, '').slice(-6) || '7', 10) || 7
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
const apId = (d) => d?.approvalId ?? d?.approval?.id ?? d?.id
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function pool(tasks, n) {
  const out = new Array(tasks.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(n, tasks.length) }, async () => {
      while (i < tasks.length) {
        const k = i++
        out[k] = await tasks[k]()
      }
    }),
  )
  return out
}

// ---- catalogue: 25 TRACKED products, 20 well stocked + 5 low ----
const CATALOG = [
  ['Air Mineral 600ml', 4000, 2500, 400],
  ['Teh Botol 350ml', 5500, 3800, 350],
  ['Kopi Sachet', 2000, 1300, 500],
  ['Mi Instan Goreng', 3500, 2700, 500],
  ['Roti Tawar', 16000, 12500, 250],
  ['Susu UHT 1L', 21000, 17500, 250],
  ['Gula Pasir 1kg', 18500, 16000, 250],
  ['Minyak Goreng 2L', 39000, 34500, 250],
  ['Beras Premium 5kg', 78000, 70000, 250],
  ['Telur 10 butir', 28500, 25000, 250],
  ['Sabun Mandi', 4500, 3200, 300],
  ['Shampo Sachet', 1000, 650, 600],
  ['Pasta Gigi 190g', 14500, 11800, 250],
  ['Deterjen 800g', 23500, 19900, 250],
  ['Tisu Wajah', 12000, 9500, 250],
  ['Baterai AA 4pcs', 32000, 26000, 250],
  ['Snack Kentang', 9500, 7200, 300],
  ['Cokelat Batang', 12500, 9800, 300],
  ['Kecap Manis 520ml', 24500, 20500, 250],
  ['Popok Bayi M', 125000, 108000, 250],
  // low stock (5–15)
  ['Rice Cooker Mini', 249000, 210000, 8],
  ['Kipas Angin Meja', 185000, 155000, 12],
  ['Termos 1L', 65000, 52000, 15],
  ['Senter LED', 45000, 36000, 6],
  ['Payung Lipat', 55000, 41000, 10],
]
const P = [] // {id, name, price, cost, opening, low}
const PNAME = {}
const PRICE = {} // current price by id
const HIGH = () => P.filter((p) => !p.low)
const LOW = () => P.filter((p) => p.low)

// ---- day state ----
const sales = [] // every checkout attempt
const ctx = { cashiers: [], shifts: [], received: {}, adjusted: {}, refunds: [], voids: [], approvals: [] }
let txCounter = 0
const newNumber = (k) => `TRX-SIM${RUN.toUpperCase()}-${k}-${String(++txCounter).padStart(4, '0')}`

function basket(nLines) {
  const hp = HIGH()
  const lines = []
  const used = new Set()
  for (let j = 0; j < nLines; j++) {
    let p = pick(hp)
    let tries = 0
    while (used.has(p.id) && tries++ < 10) p = pick(hp)
    used.add(p.id)
    const q = p.price > 50000 ? 1 : 1 + Math.floor(rnd() * 3)
    lines.push({ p, q })
  }
  return lines
}
const subtotalOf = (lines) => lines.reduce((s, l) => s + PRICE[l.p.id] * l.q, 0)

/**
 * One checkout. kind: 'cash-exact' | 'cash-change' | 'cash-big' | 'cash-under' | 'debit' | 'qris' | 'transfer'
 * opts: promo, manualDiscount, transactionId, expect, label, abortMs, qrisConfirm ('now'|'later'|'abandon'),
 */
async function checkout(k, lines, kind, opts = {}) {
  const sub = subtotalOf(lines)
  const md = opts.manualDiscount ?? 0
  const promoDisc = opts.promo ? opts.promoDiscount ?? 0 : 0
  const total = sub - md - promoDisc
  const method = kind.startsWith('cash') ? 'cash' : kind === 'transfer' ? 'bank_transfer' : kind
  let amountPaid
  if (kind === 'cash-exact') amountPaid = total
  else if (kind === 'cash-change') amountPaid = Math.ceil((total + 1) / pick([5000, 10000, 20000, 50000])) * pick([5000, 10000, 20000, 50000]) || total
  else if (kind === 'cash-big') amountPaid = Math.max(100000, Math.ceil(total / 100000) * 100000 + (rnd() < 0.3 ? 100000 : 0))
  else if (kind === 'cash-under') amountPaid = Math.max(0, total - pick([500, 1000, 5000]))
  if (kind === 'cash-change') {
    // realistic note: smallest of 5k/10k/20k/50k/100k multiples above total
    const notes = [5000, 10000, 20000, 50000, 100000]
    const n = pick(notes)
    amountPaid = Math.ceil(total / n) * n
    if (amountPaid === total) amountPaid += n
  }
  const transactionId = opts.transactionId ?? newNumber(k.idx)
  const input = {
    transactionId,
    outletId: k.outletId,
    shiftId: k.shift.id,
    method,
    items: lines.map((l) => ({ productId: l.p.id, quantity: l.q })),
    ...(amountPaid != null ? { amountPaid } : {}),
    ...(opts.promo ? { promotionCode: opts.promo } : {}),
    ...(md ? { manualDiscount: { amount: md, reason: opts.discountReason ?? 'ROUNDING', note: opts.discountNote ?? null } } : {}),
  }
  const expect = kind === 'cash-under' ? /Insufficient payment|kurang|Uang/i : opts.expect
  const r = await k.c.call('payments.startCheckout', input, { expect, label: opts.label, abortMs: opts.abortMs, okAlsoFine: opts.okAlsoFine })
  const rec = {
    seq: r.seq,
    phase: PHASE,
    cashier: k.name,
    shiftId: k.shift.id,
    label: opts.label ?? null,
    kind,
    method,
    lines: lines.map((l) => ({ id: l.p.id, name: l.p.name, q: l.q, price: PRICE[l.p.id] })),
    subtotal: sub,
    expectedTotal: total,
    amountPaid: amountPaid ?? null,
    transactionNumberSent: transactionId,
    ok: r.ok,
    http: r.http,
    ms: r.ms,
    start: calls[calls.length - 1]?.start,
    expectedRefusal: r.expectedRefusal,
    error: r.err?.message ?? null,
    code: r.err?.data?.code ?? null,
    promo: opts.promo ?? null,
    manualDiscount: md,
  }
  if (r.ok) {
    Object.assign(rec, {
      transactionId: r.data.transactionId,
      transactionNumber: r.data.transactionNumber,
      paymentId: r.data.paymentId,
      amount: Number(r.data.amount),
      status: r.data.status,
      uniqueCode: r.data.uniqueCode ?? null,
      qrisAmount: r.data.qrisAmount ?? null,
      qrisString: !!r.data.qrisString,
    })
    if (kind === 'cash-under') {
      rec.unexpectedAccept = true
    }
    if (rec.amount !== total && !opts.promoUnknown) {
      rec.amountMismatch = true
      const u = { phase: PHASE, cashier: k.name, call: 'payments.startCheckout', problem: 'amount differs from catalogue price x qty − discounts', expected: total, got: rec.amount, input, response: r.data }
      unexpected.push(u)
      appendFileSync(ERRLOG, JSON.stringify(u) + '\n')
    }
  }
  sales.push(rec)
  const tag = String(r.seq).padStart(4, '0')
  const change = rec.ok && method === 'cash' ? amountPaid - rec.amount : null
  rec.change = change
  const items = lines.map((l) => `${l.p.name.split(' ')[0]}x${l.q}`).join(',')
  if (r.ok)
    say(
      `#${tag} ${kind === 'cash-under' ? 'LOLOS(salah)' : 'OK  '} ${k.name.padEnd(6)} ${method.padEnd(13)} ${rec.transactionNumber} ${rp(rec.amount)}${method === 'cash' ? ` bayar ${rp(amountPaid)} kembali ${rp(change)}` : ''}${rec.uniqueCode ? ` kode unik +${rec.uniqueCode} (QRIS ${rp(rec.qrisAmount)})` : ''} ${rec.status} [${items}]${opts.promo ? ' promo ' + opts.promo : ''}${md ? ' diskon ' + rp(md) : ''}${opts.label ? ' ' + opts.label : ''}  ${fmtMs(r.ms)}`,
    )
  else
    say(
      `#${tag} ${r.expectedRefusal ? 'TOLAK(benar)' : 'ERR '} ${k.name.padEnd(6)} ${method.padEnd(13)} ${transactionId} ${rp(total)} [${items}] ${opts.label ?? ''} -> ${r.http} ${rec.code ?? ''} "${String(rec.error).replace(/\s+/g, ' ').slice(0, 160)}"  ${fmtMs(r.ms)}`,
    )
  return rec
}

function randomKind(allowQris = true) {
  const x = rnd()
  if (x < 0.25) return 'cash-exact'
  if (x < 0.5) return 'cash-change'
  if (x < 0.62) return 'cash-big'
  if (x < 0.74) return 'debit'
  if (x < 0.86 && allowQris) return 'qris'
  if (x < 0.97) return 'transfer'
  return 'cash-under'
}

let qrisRefN = 0
async function confirmQris(k, rec, ref, opts = {}) {
  const reference = ref ?? `SIM${RUN.toUpperCase()}R${++qrisRefN}`
  const r = await k.c.call('payments.confirmCheckout', { paymentId: rec.paymentId, reference }, { label: `${rec.transactionNumber} ref ${reference}`, ...opts })
  if (r.ok) {
    rec.confirmed = true
    rec.reference = reference
  }
  return r
}
async function confirmTransfer(k, rec, opts = {}) {
  const r = await k.c.call('payments.confirmCheckout', { paymentId: rec.paymentId }, { label: rec.transactionNumber, ...opts })
  if (r.ok) rec.confirmed = true
  return r
}

/** A regular sale: random basket and method; QRIS confirmed at once (most), transfers left for later. */
async function regularSale(k, opts = {}) {
  const lines = basket(1 + Math.floor(rnd() * 6))
  const kind = opts.kind ?? randomKind(opts.allowQris !== false)
  const rec = await checkout(k, lines, kind, opts)
  if (rec.ok && kind === 'qris' && rec.status === 'pending') {
    if (rnd() < 0.85) await confirmQris(k, rec)
    else rec.qrisLater = true
  }
  return rec
}

// ---------------------------------------------------------------------------------------------------------------
async function main() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
  ctx.today = today
  say(`RUN ${RUN}  owner ${EMAIL}  date ${today}  start ${new Date().toISOString()}`)
  const owner = new Client('owner')
  ctx.owner = owner

  // ---- 1. Setup ----
  PHASE = 'setup'
  if (!sql(`select id from users where email='${EMAIL}'`).length) await owner.must('auth.register', {
    email: EMAIL,
    password: PASSWORD,
    name: `Sim Retail ${RUN}`,
    storeName: `Toko Sim Retail ${RUN}`,
    whatsappNumber: '081234567890',
    businessType: 'RETAIL',
  })
  const [row] = sql(`select id, email_verify_token t, tenant_id from users where email='${EMAIL}'`)
  if (row.t) await owner.must('auth.verifyEmail', { token: row.t })
  await owner.must('auth.login', { email: EMAIL, password: PASSWORD })
  ctx.tenantId = row.tenant_id
  ctx.ownerId = row.id
  say('tenant', ctx.tenantId, 'owner', ctx.ownerId)
  const plan = await owner.must('auth.getPlan', undefined, { kind: 'query' })
  ctx.plan = plan
  say('plan', JSON.stringify(plan))
  const outlets = (await owner.must('outlets.getAll', undefined, { kind: 'query' })).outlets
  ctx.outlet = outlets[0]
  const usage0 = await owner.must('transactions.getPlanUsage', { outletId: ctx.outlet.id }, { kind: 'query' })
  ctx.planUsageStart = usage0
  say('plan usage at start', JSON.stringify(usage0))
  // a second outlet: starter allows one
  const o2 = await owner.call('outlets.create', { name: 'Cabang Dua Sim', address: 'Jl. Uji 2' }, { expect: /outlet|Plan/i, okAlsoFine: true, label: 'second outlet' })
  ctx.secondOutlet = o2.ok ? o2.data : null
  ctx.secondOutletRefusal = o2.ok ? null : o2.err?.message

  for (const [name, price, cost, opening] of CATALOG) {
    const sku = `SIM-${RUN}-${P.length + 1}`
    const created = await owner.must(
      'products.create',
      { sku, name, price, costPrice: cost, itemType: 'PRODUCT', stockBehavior: 'TRACKED', pricingModel: 'FIXED', category: 'Sim' },
      { quiet: true },
    )
    const p = { id: created.id, name, price, cost, opening, low: opening <= 15, sku }
    P.push(p)
    PNAME[p.id] = name
    PRICE[p.id] = price
    await owner.must('stock.record', { productId: p.id, outletId: ctx.outlet.id, stockIn: opening, stockOut: 0, kind: 'receive', reason: 'Stok awal hari' }, { quiet: true })
  }
  say(`created ${P.length} products with opening stock`)

  await owner.must('payments.updateBankTransfer', { bankName: 'BCA', accountNumber: '8' + String(Date.now()).slice(-9), accountHolder: 'Toko Sim Retail' })
  // a valid static QRIS (EMVCo), built here with its CRC
  const tag = (id, v) => `${id}${String(v.length).padStart(2, '0')}${v}`
  const crc = (data) => {
    let c = 0xffff
    for (let i = 0; i < data.length; i++) {
      c ^= data.charCodeAt(i) << 8
      for (let j = 0; j < 8; j++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff
    }
    return c.toString(16).toUpperCase().padStart(4, '0')
  }
  const body =
    tag('00', '01') + tag('01', '11') + tag('26', tag('00', 'ID.CO.QRIS.WWW') + tag('01', '936000140000012345') + tag('02', '123456789012345')) +
    tag('51', tag('00', 'ID.CO.QRIS.WWW') + tag('02', 'ID1020000000001')) + tag('52', '5411') + tag('53', '360') + tag('58', 'ID') +
    tag('59', 'TOKO SIM RETAIL') + tag('60', 'BANDUNG') + '6304'
  const qris = body + crc(body)
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  await owner.must('payments.updateQRIS', { imageBase64: png, qrisPayload: qris, merchantName: 'TOKO SIM RETAIL', isActive: true })
  await owner.must('users.setPin', { pin: PIN, currentPassword: PASSWORD })
  await owner.must('shifts.setCashPresets', { presets: [50000, 100000, 200000, 300000, 500000] })
  const today1 = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  const tomorrow = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  ctx.promo = await owner.must('promotions.create', {
    code: `HEMAT${RUN.toUpperCase().slice(-5)}`,
    name: 'Hemat Siang 5rb',
    type: 'fixed',
    discountAmount: 5000,
    minPurchase: 20000,
    startDate: today1,
    endDate: tomorrow,
    maxUses: 5,
  })
  say('promo', JSON.stringify({ id: ctx.promo.id, code: ctx.promo.code, maxUses: 5 }))

  // cashiers (plan starter: 3)
  for (let i = 1; i <= 4; i++) {
    const email = `ci+sim-retail-${RUN}-kasir${i}@lakupos.test`
    const r = await owner.call(
      'users.createCashier',
      { name: `Kasir ${i} Sim`, email, password: CASHIER_PW, sendInvite: false, whatsappNumber: `08123456700${i}`, outletId: ctx.outlet.id },
      i === 4 ? { expect: /kasir|Plan/i, okAlsoFine: true, label: '4th cashier (plan limit 3)' } : {},
    )
    if (i === 4) {
      ctx.fourthCashier = r.ok ? 'accepted' : r.err?.message
      continue
    }
    if (!r.ok) throw new Error('createCashier failed: ' + r.err?.message)
    const c = new Client(`kasir${i}`)
    await c.must('auth.login', { email, password: CASHIER_PW })
    ctx.cashiers.push({ idx: i, name: `kasir${i}`, c, userId: r.data.id, outletId: ctx.outlet.id, email })
  }
  say(`cashiers: ${ctx.cashiers.map((k) => k.name + '=' + k.userId).join(', ')}; 4th cashier: ${ctx.fourthCashier}`)

  // ---- 2. Morning: open shifts with preset amounts ----
  PHASE = 'pagi-buka-shift'
  const presets = await ctx.cashiers[0].c.must('shifts.cashPresets', undefined, { kind: 'query' })
  say('cash presets', JSON.stringify(presets))
  const openings = [presets[1] ?? 100000, presets[2] ?? 200000, 150000] // two presets, one typed
  for (const [i, k] of ctx.cashiers.entries()) {
    k.shift = await k.c.must('shifts.open', { outletId: k.outletId, openingCash: openings[i] })
    k.shift.openingCash = openings[i]
    ctx.shifts.push({ id: k.shift.id, cashier: k.name, opening: openings[i] })
    say(`  ${k.name} opened shift ${k.shift.id} with ${rp(openings[i])}`)
  }
  // opening a second shift for the same cashier/outlet must be refused
  await ctx.cashiers[0].c.call('shifts.open', { outletId: ctx.outlet.id, openingCash: 50000 }, { expect: true, label: 'second open shift' })

  // ---- 3a. Morning: quiet trading, each cashier sequential, the three in parallel ----
  PHASE = 'pagi-sepi'
  await Promise.all(
    ctx.cashiers.map(async (k) => {
      for (let i = 0; i < 48; i++) {
        await regularSale(k)
        await sleep(20 + Math.floor(rnd() * 60))
      }
    }),
  )
  // one low-stock item each, normal sale
  for (const k of ctx.cashiers) await checkout(k, [{ p: LOW()[ctx.cashiers.indexOf(k)], q: 1 }], 'cash-big', { label: 'barang mahal stok sedikit' })

  // ---- 3b. Counter situations ----
  PHASE = 'kejadian-kasir'
  const [k1, k2, k3] = ctx.cashiers
  // double-tapped Bayar: the same number sent twice at once
  {
    const lines = basket(3)
    const num = newNumber(1) + '-DBL'
    const [a, b] = await Promise.all([
      checkout(k1, lines, 'cash-exact', { transactionId: num, label: 'double-tap A', expect: true, okAlsoFine: true }),
      checkout(k1, lines, 'cash-exact', { transactionId: num, label: 'double-tap B', expect: true, okAlsoFine: true }),
    ])
    const n = sql(`select count(*)::int n from transactions where tenant_id='${ctx.tenantId}' and transaction_id='${num}'`)[0].n
    check('double-tap: one sale for one number', n === 1, `db rows ${n}; A ${a.ok ? 'ok ' + a.transactionId : a.http + ' ' + a.error}; B ${b.ok ? 'ok ' + b.transactionId : b.http + ' ' + b.error}`)
    check('double-tap: neither tap gets a 5xx', [a, b].every((x) => x.ok || x.http < 500), `${a.http} / ${b.http}`)
    ctx.doubleTap = { num, a: a.ok ? 'ok' : `${a.http} ${a.error}`, b: b.ok ? 'ok' : `${b.http} ${b.error}`, sameId: a.ok && b.ok ? a.transactionId === b.transactionId : null }
  }
  // client-side timeout: abort the fetch early, then resend the same number
  for (const abortMs of [25, 60, 120]) {
    const lines = basket(4)
    const num = newNumber(2) + `-TO${abortMs}`
    const first = await checkout(k2, lines, 'cash-change', { transactionId: num, label: `timeout ${abortMs}ms`, abortMs })
    await sleep(abortMs < 100 ? 400 : 50)
    const retry = await checkout(k2, lines, 'cash-exact', { transactionId: num, label: 'retry after timeout', okAlsoFine: true })
    const n = sql(`select count(*)::int n from transactions where tenant_id='${ctx.tenantId}' and transaction_id='${num}'`)[0].n
    check(`timeout ${abortMs}ms then retry: one sale, retry ok`, n === 1 && retry.ok, `db rows ${n}; first ${first.ok ? 'ok' : first.error}; retry ${retry.ok ? 'ok ' + retry.transactionId : retry.http + ' ' + retry.error}`)
    // the retry was sent with a different tendered amount (exact vs change): note what the DB kept
    retry.timeoutRetry = true
    first.timeoutFirst = true
  }
  // underpaid cash, explicit
  await checkout(k3, basket(2), 'cash-under', { label: 'uang kurang' })
  // QRIS: several waiting at the same amount get distinct unique codes (sequential)
  {
    const lines = [{ p: HIGH()[4], q: 1 }, { p: HIGH()[0], q: 2 }]
    const seqQ = []
    for (let i = 0; i < 4; i++) seqQ.push(await checkout(pick(ctx.cashiers), lines, 'qris', { label: `QRIS sama nominal #${i + 1}` }))
    const codes = seqQ.filter((x) => x.ok).map((x) => x.qrisAmount)
    check('QRIS same amount, sequential: every waiting payment has a different QRIS amount', new Set(codes).size === codes.length, codes.join(','))
    // concurrent same-amount QRIS (different amount from the above)
    const lines2 = [{ p: HIGH()[5], q: 1 }, { p: HIGH()[2], q: 1 }]
    const parQ = await Promise.all([k1, k2, k3, k1, k2].map((k, i) => checkout(k, lines2, 'qris', { label: `QRIS sama nominal bersamaan #${i + 1}` })))
    const codes2 = parQ.filter((x) => x.ok).map((x) => x.qrisAmount)
    check('QRIS same amount, concurrent: every waiting payment has a different QRIS amount', new Set(codes2).size === codes2.length, codes2.join(','))
    ctx.qrisSame = { sequential: seqQ.map((x) => [x.transactionNumber, x.uniqueCode, x.qrisAmount]), concurrent: parQ.map((x) => [x.transactionNumber, x.uniqueCode, x.qrisAmount]) }
    // confirm: without a reference (refused), with references, a reused reference (refused)
    const all = [...seqQ, ...parQ].filter((x) => x.ok)
    const kOf = (rec) => ctx.cashiers.find((k) => k.name === rec.cashier)
    await kOf(all[0]).c.call('payments.confirmCheckout', { paymentId: all[0].paymentId }, { expect: /REFERENCE/i, label: 'QRIS without reference' })
    const ref0 = `SIM${RUN.toUpperCase()}DUP1`
    await confirmQris(kOf(all[0]), all[0], ref0)
    const reuse = await confirmQris(kOf(all[1]), all[1], ref0.toLowerCase().replace(/(\w{3})/, '$1-'), { expect: /REFERENCE/i, label: 'reused reference (other case/dash)' })
    check('QRIS reused reference refused', !reuse.ok && reuse.http < 500, reuse.err?.message)
    // a double confirm of the same payment
    const dbl = await confirmQris(kOf(all[0]), all[0], ref0, { expect: true, okAlsoFine: true, label: 'confirm the same QRIS again' })
    ctx.qrisDoubleConfirm = dbl.ok ? 'ok (idempotent)' : `${dbl.http} ${dbl.err?.message}`
    // confirm the rest except two (abandoned)
    for (const x of all.slice(1, -2)) await confirmQris(kOf(x), x)
    for (const x of all.slice(-2)) x.abandoned = true
  }
  // manual discount with a reason: small (cashier allowed), large (needs pos.discount.apply_large)
  {
    const lines = basket(4)
    const sub = subtotalOf(lines)
    const small = Math.floor((sub * 0.05) / 500) * 500 || 500
    await checkout(k1, lines, 'cash-change', { manualDiscount: small, discountReason: 'ROUNDING', label: 'diskon manual kecil (5%)' })
    const lines2 = basket(3)
    const big = Math.floor((subtotalOf(lines2) * 0.3) / 1000) * 1000
    await checkout(k2, lines2, 'cash-exact', { manualDiscount: big, discountReason: 'COMPLAINT', label: 'diskon manual besar (30%) oleh kasir', expect: true })
    await checkout(k3, basket(2), 'cash-exact', { manualDiscount: 1000, discountReason: 'OTHER', label: 'diskon OTHER tanpa catatan', expect: true })
  }

  // ---- 3c. Corrections while morning shifts are open ----
  PHASE = 'koreksi-pagi'
  const doneCash = (k) => sales.filter((s) => s.ok && s.cashier === k.name && s.method === 'cash' && ['paid', 'completed'].includes(s.status) && !s.used && !s.voided && s.lines.length >= 2)
  const take = (k) => {
    const s = doneCash(k)[0]
    s.used = true
    return s
  }
  // voids requested by cashiers and approved with the owner PIN
  for (const k of [k1, k2, k3]) {
    const s = take(k)
    const req = await k.c.call('transactions.void', { transactionId: s.transactionId, reason: 'Pelanggan batal membeli barang' }, { label: s.transactionNumber })
    if (!req.ok) continue
    const approvalId = apId(req.data)
    ctx.approvals.push({ approvalId, type: 'void', sale: s.transactionNumber })
    const ap = await owner.call('transactionApprovals.approve', { approvalId, pin: PIN }, { label: 'void ' + s.transactionNumber })
    if (ap.ok) {
      s.voided = true
      ctx.voids.push(s)
    }
  }
  // a wrong PIN, then the right PIN on the same request
  {
    const s = take(k1)
    const req = await k1.c.call('transactions.void', { transactionId: s.transactionId, reason: 'Salah input barang oleh kasir' }, { label: s.transactionNumber })
    const approvalId = apId(req.data)
    const wrong = await owner.call('transactionApprovals.approve', { approvalId, pin: '1111' }, { expect: /PIN/i, label: 'wrong PIN' })
    check('wrong PIN refused cleanly', !wrong.ok && wrong.http < 500, `${wrong.http} ${wrong.err?.message}`)
    check('wrong PIN does not log the owner out', !!owner.cookies.auth_token)
    // a cashier sets their own PIN and tries to approve their own void
    await k1.c.call('users.setPin', { pin: '9999', currentPassword: CASHIER_PW }, { okAlsoFine: true, expect: true, label: 'cashier sets own PIN' })
    const self = await k1.c.call('transactionApprovals.approve', { approvalId, pin: '9999' }, { expect: true, label: 'cashier approves own void' })
    check('cashier cannot approve own void', !self.ok, self.ok ? 'ACCEPTED' : `${self.http} ${self.err?.message}`)
    const right = await owner.call('transactionApprovals.approve', { approvalId, pin: PIN }, { label: 'right PIN after wrong' })
    if (right.ok) {
      s.voided = true
      ctx.voids.push(s)
    }
    // a second void of a voided sale
    await k1.c.call('transactions.void', { transactionId: s.transactionId, reason: 'Coba batalkan lagi transaksi ini' }, { expect: true, label: 'void a voided sale' })
  }
  // partial amount refund, item refund with restock, item refund without restock (damaged)
  const refundCase = async (k, s, payload, label) => {
    const req = await k.c.call('transactions.refund', { transactionId: s.transactionId, ...payload }, { label })
    if (!req.ok) return null
    const approvalId = apId(req.data)
    const ap = await owner.call('transactionApprovals.approve', { approvalId, pin: PIN }, { label })
    if (ap.ok) {
      const r = { sale: s, payload, label, outcome: ap.data?.outcome }
      ctx.refunds.push(r)
      s.refunded = true
      return r
    }
    return null
  }
  {
    const s = take(k2)
    await refundCase(k2, s, { reason: 'Kompensasi kemasan penyok', refundAmount: 2000 }, 'refund nominal 2000')
    const s2 = take(k3)
    const items2 = sql(`select id, product_id, quantity from transaction_items where transaction_id='${s2.transactionId}' order by id`)
    await refundCase(k3, s2, { reason: 'Barang dikembalikan utuh pelanggan', lines: [{ itemId: items2[0].id, quantity: 1, restock: true }] }, 'refund item restock')
    const s3 = take(k1)
    const items3 = sql(`select id, product_id, quantity from transaction_items where transaction_id='${s3.transactionId}' order by id`)
    await refundCase(k1, s3, { reason: 'Barang rusak tidak bisa dijual', lines: [{ itemId: items3[0].id, quantity: 1, restock: false }] }, 'refund item rusak tanpa restock')
    // a second partial refund on the first sale, then an over-refund
    await refundCase(k2, s, { reason: 'Kompensasi tambahan untuk pelanggan', refundAmount: 1500 }, 'refund nominal kedua 1500')
    const over = await k2.c.call('transactions.refund', { transactionId: s.transactionId, reason: 'Refund melebihi sisa transaksi', refundAmount: 99999999 }, { expect: true, okAlsoFine: true, label: 'over-refund request' })
    if (over.ok) {
      const ap = await owner.call('transactionApprovals.approve', { approvalId: apId(over.data), pin: PIN }, { expect: /REFUND_TOO_LARGE|melebihi|too large|sisa/i, label: 'over-refund approve' })
      check('over-refund refused cleanly', !ap.ok && ap.http < 500, `${ap.http} ${ap.err?.message}`)
    } else check('over-refund refused cleanly', over.http < 500, `${over.http} ${over.err?.message}`)
    // void after a refund must be refused
    const vr = await k3.c.call('transactions.void', { transactionId: s2.transactionId, reason: 'Batalkan setelah ada refund' }, { expect: true, okAlsoFine: true, label: 'void after refund' })
    if (vr.ok) {
      const ap = await owner.call('transactionApprovals.approve', { approvalId: apId(vr.data), pin: PIN }, { expect: /VOID_AFTER_REFUND|refund/i, label: 'void after refund approve' })
      check('void after refund refused', !ap.ok && ap.http < 500, `${ap.http} ${ap.err?.message}`)
    }
  }

  // ---- 3d. Lunch rush ----
  PHASE = 'makan-siang'
  // sellout: a low-stock product sold by many at once
  {
    const sell = LOW()[3] // Senter LED, opening 6
    const lvl = sql(`select stock from public.current_stock_levels('${ctx.tenantId}') where product_id='${sell.id}'`)[0]?.stock
    say(`  sellout target ${sell.name} stock now ${lvl}`)
    const tasks = Array.from({ length: 12 }, (_, i) => () => checkout(ctx.cashiers[i % 3], [{ p: sell, q: 1 }, { p: pick(HIGH()), q: 1 }], 'cash-big', { label: 'habis saat ramai', expect: /stok|stock|INSUFFICIENT|habis/i, okAlsoFine: true }))
    const res = await Promise.all(tasks.map((t) => t()))
    const okN = res.filter((r) => r.ok).length
    const lvl2 = sql(`select stock from public.current_stock_levels('${ctx.tenantId}') where product_id='${sell.id}'`)[0]?.stock
    check(`sellout: accepted ${okN} <= stock ${lvl}, stock never below 0`, okN <= lvl && lvl2 >= 0, `accepted ${okN}, after ${lvl2}`)
    check('sellout: refusals are 4xx with a clear message', res.filter((r) => !r.ok).every((r) => r.http >= 400 && r.http < 500), res.filter((r) => !r.ok).map((r) => `${r.http} ${r.error}`).slice(0, 3).join(' | '))
    ctx.sellout = { product: sell.name, before: lvl, accepted: okN, refused: res.length - okN, after: lvl2, msg: res.find((r) => !r.ok)?.error }
  }
  // a QRIS waiting for payment does not hold its goods: the rest is sold for cash, then the QRIS is paid
  {
    const pp = LOW()[4] // Payung Lipat, opening 10
    const lvl = sql(`select stock from public.current_stock_levels('${ctx.tenantId}') where product_id='${pp.id}'`)[0]?.stock
    const q = await checkout(k1, [{ p: pp, q: 2 }], 'qris', { label: 'QRIS menunggu, barang stok sedikit' })
    const cashTasks = Array.from({ length: lvl }, (_, i) => () => checkout(ctx.cashiers[(i % 2) + 1], [{ p: pp, q: 1 }], 'cash-big', { label: 'jual sisa stok saat QRIS menunggu', expect: /INSUFFICIENT|stok|stock/i, okAlsoFine: true }))
    const cr = await Promise.all(cashTasks.map((t) => t()))
    const cashOk = cr.filter((r) => r.ok).length
    const mid = sql(`select stock from public.current_stock_levels('${ctx.tenantId}') where product_id='${pp.id}'`)[0]?.stock
    const conf = q.ok ? await confirmQris(k1, q, undefined, { expect: true, okAlsoFine: true, label: 'konfirmasi QRIS setelah stok habis' }) : null
    const end = sql(`select stock from public.current_stock_levels('${ctx.tenantId}') where product_id='${pp.id}'`)[0]?.stock
    const shortage = sql(`select count(*)::int n from transaction_events where tenant_id='${ctx.tenantId}' and event_type='STOCK_SHORTAGE'`)[0].n
    ctx.pendingReserve = { product: pp.name, stockBefore: lvl, qrisQty: 2, cashSoldWhileWaiting: cashOk, stockAfterCash: mid, confirm: conf ? (conf.ok ? 'ok' : `${conf.http} ${conf.err?.message}`) : 'n/a', stockAfterConfirm: end, stockShortageEvents: shortage }
    say('  pending-reserve test', JSON.stringify(ctx.pendingReserve))
    check('QRIS paid after its goods were sold for cash: stock not below 0', end >= 0, JSON.stringify(ctx.pendingReserve))
  }
  // promo with quota 5 hit by 10 concurrent sales
  {
    const tasks = Array.from({ length: 10 }, (_, i) => {
      const lines = [{ p: HIGH()[7], q: 1 }, { p: HIGH()[1], q: 1 }] // 39000 + 5500
      return () => checkout(ctx.cashiers[i % 3], lines, 'cash-big', { promo: ctx.promo.code, promoDiscount: 5000, label: 'promo kuota 5', expect: /usage limit|kuota|limit|habis|Promo/i, okAlsoFine: true })
    })
    const res = await Promise.all(tasks.map((t) => t()))
    const okN = res.filter((r) => r.ok).length
    const [pr] = sql(`select uses_count, max_uses from promotions where id='${ctx.promo.id}'`)
    const [pu] = sql(`select count(*)::int n from promotion_usage where promotion_id='${ctx.promo.id}'`)
    check('promo quota: accepted <= 5 and uses_count = usage rows = accepted', okN <= 5 && pr.uses_count === okN && pu.n === okN, `accepted ${okN}, uses_count ${pr.uses_count}/${pr.max_uses}, usage rows ${pu.n}`)
    ctx.promoTest = { accepted: okN, refused: res.length - okN, uses_count: pr.uses_count, usageRows: pu.n, msg: res.find((r) => !r.ok)?.error }
  }
  // the rush: 4 bursts of 27 checkouts in flight across the 3 cashiers; goods arrive and an adjustment mid-rush
  const recvProduct = HIGH()[3] // Mi Instan
  for (let b = 0; b < 4; b++) {
    const tasks = Array.from({ length: 27 }, (_, i) => () => {
      const k = ctx.cashiers[i % 3]
      if (i % 5 === 0) return checkout(k, [{ p: recvProduct, q: 2 }, ...basket(2)], pick(['cash-exact', 'cash-change', 'debit']), { label: `ramai ${b + 1}` })
      return regularSale(k, { label: `ramai ${b + 1}`, allowQris: true })
    })
    const extra = []
    if (b === 1) {
      extra.push(
        owner.call('stock.record', { productId: recvProduct.id, outletId: ctx.outlet.id, stockIn: 120, stockOut: 0, kind: 'receive', reason: 'Barang datang dari distributor siang' }, { label: 'barang datang saat ramai' }).then((r) => {
          if (r.ok) ctx.received[recvProduct.id] = (ctx.received[recvProduct.id] ?? 0) + 120
        }),
      )
    }
    if (b === 2) {
      const adjP = HIGH()[16]
      extra.push(
        owner.call('stock.record', { productId: adjP.id, outletId: ctx.outlet.id, stockIn: 0, stockOut: 3, kind: 'adjustment', reason: 'Kemasan sobek, tidak layak jual' }, { label: 'penyesuaian stok' }).then((r) => {
          if (r.ok) ctx.adjusted[adjP.id] = (ctx.adjusted[adjP.id] ?? 0) - 3
        }),
      )
      // an adjustment without a reason must be refused
      extra.push(owner.call('stock.record', { productId: adjP.id, outletId: ctx.outlet.id, stockIn: 0, stockOut: 1, kind: 'adjustment' }, { expect: true, label: 'penyesuaian tanpa alasan' }))
    }
    const t0 = Date.now()
    await Promise.all([pool(tasks, 27), ...extra])
    say(`  burst ${b + 1}: 27 checkouts in ${Date.now() - t0}ms`)
  }

  // ---- 4. Shift change: kasir1 closes with a short count, opens the next shift; owner checks ----
  PHASE = 'ganti-shift'
  {
    const [e] = sql(`select public.compute_expected_cash('${k1.shift.id}') e`)
    const mine = expectedCashMine(k1.shift.id)
    check('kasir1 shift 1: compute_expected_cash = my count', Number(e.e) === mine, `db ${e.e} vs mine ${mine}`)
    const counted = Number(e.e) - 7000
    const sub = await k1.c.call('shifts.submit', { shiftId: k1.shift.id, actualCash: counted, cashierNote: 'Uang kurang 7rb, mungkin salah kembalian' })
    const [sh] = sql(`select status, expected_cash, actual_cash, cash_difference, closed_at from shifts where id='${k1.shift.id}'`)
    check('short count: shift closed, waiting for owner, difference -7000', sh.closed_at && sh.status === 'pending_approval' && Number(sh.cash_difference) === -7000, JSON.stringify(sh))
    ctx.shortShift = { shiftId: k1.shift.id, ...sh, responseDiff: sub.data?.cash_difference }
    // a sale on the closed shift must be refused
    await checkout(k1, basket(1), 'cash-exact', { label: 'jual di shift yang sudah tutup', expect: /Shift is not open|shift/i })
    // kasir1 cannot approve own shift
    await k1.c.call('shifts.approve', { shiftId: k1.shift.id, action: 'approve', managerNote: 'sendiri' }, { expect: true, label: 'cashier approves own shift' })
    const old = k1.shift
    k1.shift = await k1.c.must('shifts.open', { outletId: ctx.outlet.id, openingCash: presets[0] ?? 50000 })
    k1.shift.openingCash = presets[0] ?? 50000
    ctx.shifts.push({ id: k1.shift.id, cashier: 'kasir1 (shift 2)', opening: k1.shift.openingCash })
    say(`  kasir1 opened shift 2 ${k1.shift.id} with ${rp(k1.shift.openingCash)} (shift 1 ${old.id})`)
    const ap = await owner.call('shifts.approve', { shiftId: old.id, action: 'approve', managerNote: 'Selisih 7rb dicatat, ditanggung kasir' })
    const [sh2] = sql(`select status, expected_cash, cash_difference, approved_by from shifts where id='${old.id}'`)
    check('owner approved the short shift', ap.ok && sh2.status === 'closed', JSON.stringify(sh2))
  }

  // ---- 5. Price change mid-day ----
  PHASE = 'ganti-harga'
  const priceP = HIGH()[5] // Susu UHT 1L 21000
  const priceBefore = PRICE[priceP.id]
  const before = await checkout(k2, [{ p: priceP, q: 1 }], 'cash-exact', { label: 'sebelum ganti harga' })
  const upd = await owner.call('products.update', { id: priceP.id, sku: priceP.sku, name: priceP.name, price: 23500, costPrice: priceP.cost, category: 'Sim' }, { label: 'harga naik 21000 -> 23500' })
  if (upd.ok) PRICE[priceP.id] = 23500
  const after = await checkout(k3, [{ p: priceP, q: 1 }], 'cash-exact', { label: 'sesudah ganti harga' })
  const [costAfter] = sql(`select cost_price from products where id='${priceP.id}'`)
  check('price change: sale before keeps the old price, after uses the new one', before.amount === priceBefore && after.amount === 23500, `before ${before.amount}, after ${after.amount}`)
  check('price change keeps the cost price', Number(costAfter.cost_price) === priceP.cost, `${costAfter.cost_price}`)
  ctx.priceChange = { product: priceP.name, before: before.amount, after: after.amount, beforeTx: before.transactionNumber, afterTx: after.transactionNumber }

  // ---- 6. Afternoon wave: each cashier keeps 3 sales in flight ----
  PHASE = 'sore'
  await Promise.all(
    ctx.cashiers.map((k) =>
      pool(
        Array.from({ length: 62 }, () => () => regularSale(k)),
        3,
      ),
    ),
  )
  // transfers confirmed later; a few left (abandoned)
  {
    const transfers = sales.filter((s) => s.ok && s.method === 'bank_transfer' && s.status === 'pending' && !s.confirmed)
    const keep = transfers.slice(-3)
    for (const s of keep) s.abandoned = true
    const todo = transfers.slice(0, -3)
    await pool(
      todo.map((s) => () => confirmTransfer(ctx.cashiers.find((k) => k.name === s.cashier), s)),
      6,
    )
    const qrisLater = sales.filter((s) => s.ok && s.method === 'qris' && s.qrisLater && !s.confirmed)
    for (const [i, s] of qrisLater.entries()) {
      if (i === qrisLater.length - 1) s.abandoned = true
      else await confirmQris(ctx.cashiers.find((k) => k.name === s.cashier), s)
    }
    say(`  confirmed ${todo.length} transfers later, ${qrisLater.length - 1} QRIS later; abandoned: ${sales.filter((s) => s.abandoned).length}`)
  }
  // a cashier trying owner-only things
  PHASE = 'akses-kasir'
  {
    const kk = k2.c
    const forb = [
      ['dashboard.getStats', undefined, 'query'],
      ['dashboard.getOverview', { days: 7 }, 'query'],
      ['transactions.getSummary', { dateFrom: today, dateTo: today }, 'query'],
      ['users.list', undefined, 'query'],
      ['products.update', { id: priceP.id, sku: priceP.sku, name: priceP.name, price: 1000 }, 'mutation'],
      ['promotions.create', { code: 'KASIRNAKAL', name: 'Kasir nakal', type: 'fixed', discountAmount: 50000 }, 'mutation'],
      ['shifts.approve', { shiftId: k3.shift.id, action: 'approve' }, 'mutation'],
      ['outlets.create', { name: 'Outlet kasir' }, 'mutation'],
      ['payments.updateBankTransfer', { bankName: 'X', accountNumber: '1', accountHolder: 'Kasir' }, 'mutation'],
      ['stock.record', { productId: priceP.id, outletId: ctx.outlet.id, stockIn: 500, stockOut: 0, kind: 'receive', reason: 'kasir tambah stok' }, 'mutation'],
    ]
    ctx.forbidden = []
    for (const [path, input, kind] of forb) {
      const r = await kk.call(path, input, { kind, expect: true, label: 'kasir coba akses pemilik' })
      ctx.forbidden.push({ path, ok: r.ok, http: r.http, msg: r.err?.message?.slice(0, 120) })
      if (r.ok && path === 'stock.record') ctx.received[priceP.id] = (ctx.received[priceP.id] ?? 0) + 500
    }
    // product rows for a cashier must not carry cost_price
    const pl = await kk.call('products.getAll', undefined, { kind: 'query', okAlsoFine: true })
    const rows = pl.data?.products ?? pl.data ?? []
    const leaked = Array.isArray(rows) ? rows.filter((r) => r.costPrice != null || r.cost_price != null).length : 'n/a'
    check('cashier product list has no cost price', leaked === 0, `rows with cost: ${leaked}`)
  }

  // ---- 7. Evening ----
  PHASE = 'malam'
  await Promise.all(ctx.cashiers.map((k) => pool(Array.from({ length: 16 }, () => () => regularSale(k, { allowQris: false, kind: pick(['cash-exact', 'cash-change', 'cash-big', 'debit']) })), 2)))
  // a void on kasir1's second shift and a refund on the evening
  {
    const s = sales.find((x) => x.ok && x.cashier === 'kasir1' && x.shiftId === k1.shift.id && x.method === 'cash' && !x.used && x.lines.length >= 1)
    if (s) {
      s.used = true
      const req = await k1.c.call('transactions.void', { transactionId: s.transactionId, reason: 'Pelanggan batal, salah pilih barang' }, { label: s.transactionNumber })
      if (req.ok) {
        const ap = await owner.call('transactionApprovals.approve', { approvalId: apId(req.data), pin: PIN }, { label: 'void malam' })
        if (ap.ok) {
          s.voided = true
          ctx.voids.push(s)
        }
      }
    }
  }

  // ---- 8. Close all shifts ----
  PHASE = 'tutup'
  for (const k of ctx.cashiers) {
    const [e] = sql(`select public.compute_expected_cash('${k.shift.id}') e`)
    const mine = expectedCashMine(k.shift.id)
    check(`${k.name} final shift: compute_expected_cash = my count`, Number(e.e) === mine, `db ${e.e} vs mine ${mine}`)
    await k.c.call('shifts.submit', { shiftId: k.shift.id, actualCash: mine, cashierNote: 'Tutup akhir hari' })
    const [sh] = sql(`select status, expected_cash, actual_cash, cash_difference, closed_at from shifts where id='${k.shift.id}'`)
    check(`${k.name} final shift closed with no difference`, sh.closed_at && sh.status === 'closed' && Number(sh.cash_difference) === 0, JSON.stringify(sh))
  }
}

/** Expected cash of a shift from my own records: opening + cash sales kept − cash refunded on that shift's sales. */
function expectedCashMine(shiftId) {
  const sh = ctx.shifts.find((s) => s.id === shiftId)
  const uniq = uniqueSales().filter((s) => s.shiftId === shiftId && s.method === 'cash' && !s.voided)
  let cash = sh.opening + uniq.reduce((a, s) => a + s.amount, 0)
  for (const r of ctx.refunds) {
    if (r.sale.shiftId !== shiftId || r.sale.method !== 'cash') continue
    if (r.payload.refundAmount) cash -= r.payload.refundAmount
    else {
      const it = sql(`select unit_price from transaction_items where id='${r.payload.lines[0].itemId}'`)[0]
      cash -= Number(it.unit_price) * r.payload.lines[0].quantity
    }
  }
  return cash
}
function uniqueSales() {
  const m = new Map()
  for (const s of sales) if (s.ok && !m.has(s.transactionId)) m.set(s.transactionId, s)
  return [...m.values()]
}

// ---------------------------------------------------------------------------------------------------------------
async function verify() {
  PHASE = 'verifikasi'
  const T = ctx.tenantId
  const U = uniqueSales()
  const statusMine = (s) => (s.voided ? 'voided' : (s.method === 'qris' || s.method === 'bank_transfer') && !s.confirmed ? 'pending' : 'completed')
  const dbTx = sql(`select id, transaction_id, status, total_amount, payment_method, amount_paid, change_amount, cashier_id, shift_id, outlet_id, discount_amount from transactions where tenant_id='${T}'`)
  const byId = new Map(dbTx.map((t) => [t.id, t]))
  check('DB sale count = unique accepted sales', dbTx.length === U.length, `db ${dbTx.length} vs mine ${U.length}`)
  const mism = []
  for (const s of U) {
    const t = byId.get(s.transactionId)
    if (!t) {
      mism.push(`${s.transactionNumber} missing`)
      continue
    }
    if (Number(t.total_amount) !== s.amount) mism.push(`${s.transactionNumber} total ${t.total_amount} vs ${s.amount}`)
    const want = statusMine(s)
    const okStatus = t.status === want || (s.refunded && ['refunded', 'partially_refunded', 'completed'].includes(t.status))
    if (!okStatus) mism.push(`${s.transactionNumber} status ${t.status} vs ${want}`)
    if (s.method === 'cash' && s.amountPaid != null && !s.timeoutRetry && Number(t.change_amount) !== s.amountPaid - s.amount)
      mism.push(`${s.transactionNumber} change ${t.change_amount} vs ${s.amountPaid - s.amount}`)
    if (t.shift_id !== s.shiftId) mism.push(`${s.transactionNumber} shift`)
  }
  check('per-sale total/status/change/shift match', mism.length === 0, mism.slice(0, 15).join('; '))
  ctx.saleMismatches = mism
  // by status / method / cashier
  const agg = (rows, key) => {
    const o = {}
    for (const r of rows) {
      const k = key(r)
      o[k] = o[k] || { n: 0, sum: 0 }
      o[k].n++
      o[k].sum += Number(r.total_amount ?? r.amount)
    }
    return o
  }
  const cashierName = Object.fromEntries(ctx.cashiers.map((k) => [k.userId, k.name]))
  ctx.dbAgg = {
    byStatus: agg(dbTx, (t) => t.status),
    byMethod: agg(dbTx, (t) => t.payment_method),
    byCashier: agg(dbTx, (t) => cashierName[t.cashier_id] ?? t.cashier_id),
    byOutlet: agg(dbTx, (t) => t.outlet_id),
  }
  const mineAgg = {
    byStatus: agg(U.map((s) => ({ ...s, total_amount: s.amount })), statusMine),
    byCashier: agg(U.map((s) => ({ ...s, total_amount: s.amount })), (s) => s.cashier),
  }
  ctx.mineAgg = mineAgg
  const eqAgg = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())
  const dbStatusNorm = {}
  for (const [k, v] of Object.entries(ctx.dbAgg.byStatus)) {
    const kk = ['refunded', 'partially_refunded'].includes(k) ? 'completed' : k
    dbStatusNorm[kk] = dbStatusNorm[kk] || { n: 0, sum: 0 }
    dbStatusNorm[kk].n += v.n
    dbStatusNorm[kk].sum += v.sum
  }
  check('count and sum per status match', eqAgg(dbStatusNorm, mineAgg.byStatus), `db ${JSON.stringify(ctx.dbAgg.byStatus)} mine ${JSON.stringify(mineAgg.byStatus)}`)
  check('count and sum per cashier match', eqAgg(ctx.dbAgg.byCashier, mineAgg.byCashier), `db ${JSON.stringify(ctx.dbAgg.byCashier)} mine ${JSON.stringify(mineAgg.byCashier)}`)
  // line totals
  const badLines = sql(`select t.transaction_id, t.total_amount, t.discount_amount, sum(i.line_total) s from transactions t join transaction_items i on i.transaction_id=t.id where t.tenant_id='${T}' group by t.id having sum(i.line_total) - coalesce(t.discount_amount,0) <> t.total_amount`)
  const badLine2 = sql(`select count(*)::int n from transaction_items i join transactions t on t.id=i.transaction_id where t.tenant_id='${T}' and i.line_total <> i.quantity*i.unit_price`).at(0)
  check('every sale: sum(line_total) − discount = total', badLines.length === 0, JSON.stringify(badLines.slice(0, 5)))
  check('every line: line_total = qty × unit_price − line discount', badLine2?.n === 0, `${badLine2?.n} lines differ`)
  const ucost = sql(`select count(*)::int n from transaction_items i join transactions t on t.id=i.transaction_id join products p on p.id=i.product_id where t.tenant_id='${T}' and i.unit_cost is distinct from p.cost_price`)[0]
  check('unit_cost = product cost on every line', ucost.n === 0, `${ucost.n} lines differ`)
  // stock
  const lv = sql(`select product_id, stock from public.current_stock_levels('${T}')`)
  const lvMap = Object.fromEntries(lv.map((r) => [r.product_id, r.stock]))
  const soldDb = Object.fromEntries(sql(`select i.product_id, sum(i.quantity)::int q from transaction_items i join transactions t on t.id=i.transaction_id where t.tenant_id='${T}' and t.status not in ('voided','pending') group by 1`).map((r) => [r.product_id, r.q]))
  const restockDb = Object.fromEntries(
    sql(`select ti.product_id, sum(ri.quantity)::int q from transaction_refund_items ri join transaction_items ti on ti.id=ri.transaction_item_id join transactions t on t.id=ti.transaction_id where t.tenant_id='${T}' and ri.restock group by 1`).map((r) => [r.product_id, r.q]),
  )
  // mine from the API log
  const soldMine = {}
  for (const s of U) if (!s.voided && !((s.method === 'qris' || s.method === 'bank_transfer') && !s.confirmed)) for (const l of s.lines) soldMine[l.id] = (soldMine[l.id] ?? 0) + l.q
  const restockMine = {}
  for (const r of ctx.refunds) for (const l of r.payload.lines ?? []) if (l.restock) {
    const pid = sql(`select product_id from transaction_items where id='${l.itemId}'`)[0].product_id
    restockMine[pid] = (restockMine[pid] ?? 0) + l.quantity
  }
  const stockBad = []
  const stockRows = []
  for (const p of P) {
    const want = p.opening + (ctx.received[p.id] ?? 0) + (ctx.adjusted[p.id] ?? 0) - (soldMine[p.id] ?? 0) + (restockMine[p.id] ?? 0)
    stockRows.push({ name: p.name, opening: p.opening, received: ctx.received[p.id] ?? 0, adjusted: ctx.adjusted[p.id] ?? 0, sold: soldMine[p.id] ?? 0, soldDb: soldDb[p.id] ?? 0, restocked: restockMine[p.id] ?? 0, expected: want, db: lvMap[p.id] })
    if (want !== lvMap[p.id] || (soldMine[p.id] ?? 0) !== (soldDb[p.id] ?? 0) || (restockMine[p.id] ?? 0) !== (restockDb[p.id] ?? 0))
      stockBad.push(`${p.name}: expected ${want} db ${lvMap[p.id]} (sold mine ${soldMine[p.id] ?? 0} db ${soldDb[p.id] ?? 0}, restock mine ${restockMine[p.id] ?? 0} db ${restockDb[p.id] ?? 0})`)
  }
  ctx.stockRows = stockRows
  check('stock per product = opening + received ± adjustments − sold + restocked', stockBad.length === 0, stockBad.join('; '))
  check('no stock below 0', lv.every((r) => r.stock >= 0), JSON.stringify(lv.filter((r) => r.stock < 0)))
  // stock_movements chain
  const sm = sql(`select product_id, movement_type, quantity, previous_stock, new_stock, reference_type, created_at, id from stock_movements where tenant_id='${T}' order by product_id, created_at, id`)
  const chainBad = []
  const last = {}
  for (const m of sm) {
    const delta = m.new_stock - m.previous_stock
    const signOk = ['OUT', 'DAMAGED'].includes(m.movement_type) ? delta === -m.quantity : ['IN', 'RETURN'].includes(m.movement_type) ? delta === m.quantity : Math.abs(delta) === Math.abs(m.quantity)
    if (!signOk) chainBad.push(`${PNAME[m.product_id]} ${m.movement_type} q${m.quantity} ${m.previous_stock}->${m.new_stock}`)
    if (last[m.product_id] != null && last[m.product_id] !== m.previous_stock) chainBad.push(`${PNAME[m.product_id]} gap ${last[m.product_id]} -> ${m.previous_stock} (${m.movement_type} ${m.created_at})`)
    last[m.product_id] = m.new_stock
  }
  check(`stock_movements chain continuous (${sm.length} rows)`, chainBad.length === 0, chainBad.slice(0, 10).join('; '))
  check('last movement = current level for every product', P.every((p) => last[p.id] === lvMap[p.id]), P.filter((p) => last[p.id] !== lvMap[p.id]).map((p) => `${p.name} ${last[p.id]} vs ${lvMap[p.id]}`).join('; '))
  ctx.movementsByType = sql(`select reference_type, movement_type, count(*)::int n, sum(quantity)::int q from stock_movements where tenant_id='${T}' group by 1,2 order by 1,2`)
  const reasons = sql(`select reference_type, reason, quantity from stock_movements where tenant_id='${T}' and reference_type in ('receive','adjustment') and reason not like 'Stok awal%'`)
  ctx.movementReasons = reasons
  check('goods-in and adjustment movements keep their reason', reasons.length >= 2 && reasons.every((r) => r.reason), JSON.stringify(reasons))
  // events
  const ev = Object.fromEntries(sql(`select event_type, count(*)::int n from transaction_events where tenant_id='${T}' group by 1`).map((r) => [r.event_type, r.n]))
  ctx.events = ev
  const confirmed = U.filter((s) => s.confirmed && !s.voided).length + U.filter((s) => s.confirmed && s.voided).length
  const refundsN = ctx.refunds.length
  check('SALE_CREATED = sales', ev.SALE_CREATED === U.length, `${ev.SALE_CREATED} vs ${U.length}`)
  check('PAYMENT_RECORDED = sales', ev.PAYMENT_RECORDED === U.length, `${ev.PAYMENT_RECORDED} vs ${U.length}`)
  check('SALE_COMPLETED = QRIS/transfers confirmed later', ev.SALE_COMPLETED === confirmed, `${ev.SALE_COMPLETED} vs ${confirmed}`)
  check('PAYMENT_CONFIRMED = confirmed', ev.PAYMENT_CONFIRMED === confirmed, `${ev.PAYMENT_CONFIRMED} vs ${confirmed}`)
  check('SALE_VOIDED = voids', (ev.SALE_VOIDED ?? 0) === ctx.voids.length, `${ev.SALE_VOIDED} vs ${ctx.voids.length}`)
  check('REFUND_ISSUED = refunds', refundsN > 0 && (ev.REFUND_ISSUED ?? 0) === refundsN, `${ev.REFUND_ISSUED} vs ${refundsN}`)
  check('no STOCK_SHORTAGE', !ev.STOCK_SHORTAGE, `${ev.STOCK_SHORTAGE ?? 0}`)
  // payments
  ctx.payments = sql(`select p.status, m.code, count(*)::int n, sum(p.amount)::bigint a, sum(coalesce(p.unique_code,0))::int uc from payments p left join payment_methods m on m.id=p.payment_method_id where p.tenant_id='${T}' group by 1,2 order by 2,1`)
  const refs = sql(`select reference_code, count(*)::int n from payments where tenant_id='${T}' and reference_code is not null group by 1 having count(*)>1`)
  check('no QRIS reference used twice', refs.length === 0, JSON.stringify(refs))
  // shifts
  const shifts = sql(`select s.id, s.status, s.opening_cash, s.expected_cash, s.actual_cash, s.cash_difference, s.closed_at is not null closed, public.compute_expected_cash(s.id) recomputed from shifts s where s.tenant_id='${T}' order by s.opened_at`)
  ctx.shiftRows = shifts.map((s) => ({ ...s, mine: expectedCashMine(s.id), cashier: ctx.shifts.find((x) => x.id === s.id)?.cashier }))
  check('every shift closed', shifts.every((s) => s.closed), JSON.stringify(shifts.filter((s) => !s.closed)))
  check('expected cash per shift = mine (stored and recomputed)', ctx.shiftRows.every((s) => Number(s.expected_cash) === s.mine && Number(s.recomputed) === s.mine), JSON.stringify(ctx.shiftRows))
  // reconcile
  const rec = sql(`select public.reconcile_tenant('${T}') r`)[0].r
  ctx.reconcile = rec
  const recEmpty = Array.isArray(rec) ? rec.length === 0 : rec && typeof rec === 'object' ? (Array.isArray(rec.issues) ? rec.issues.length === 0 : Object.keys(rec).length === 0 || rec.ok === true || rec.problems === 0) : !rec
  check('reconcile_tenant finds nothing', recEmpty, JSON.stringify(rec).slice(0, 1500))

  // ---- reports through the API vs DB ----
  const owner = ctx.owner
  const listed = []
  let total = null
  for (let off = 0; off < 5000; off += 500) {
    const r = await owner.q('transactions.list', { limit: 500, offset: off, dateFrom: ctx.today, dateTo: ctx.today }, { label: `page offset ${off}` })
    if (!r.ok) break
    total = r.data.total
    listed.push(...r.data.transactions)
    if (r.data.transactions.length < 500) break
  }
  const listedIds = new Set(listed.map((t) => t.id))
  const missing = dbTx.filter((t) => !listedIds.has(t.id))
  check(`transactions.list paged 500: all ${dbTx.length} sales, total field right, no duplicates`, missing.length === 0 && total === dbTx.length && listedIds.size === listed.length, `listed ${listed.length} unique ${listedIds.size}, total ${total}, missing ${missing.length}`)
  // the default list without date filter
  const r50 = await owner.q('transactions.list', { limit: 50, offset: 0 })
  check('transactions.list default total = DB', r50.ok && r50.data.total === dbTx.length, `${r50.data?.total}`)
  const sum = await owner.q('transactions.getSummary', { dateFrom: ctx.today, dateTo: ctx.today })
  ctx.apiSummary = sum.data
  const dash = await owner.q('dashboard.getStats', undefined)
  ctx.apiDashboard = dash.data
  const ov = await owner.q('dashboard.getOverview', { days: 1 })
  ctx.apiOverview = ov.ok ? JSON.stringify(ov.data).slice(0, 3000) : ov.err?.message
  const usage = await owner.q('transactions.getPlanUsage', { outletId: ctx.outlet.id })
  ctx.planUsageEnd = usage.data
  // DB figures for the report comparison
  ctx.dbReport = sql(`select
      count(*) filter (where status in ('completed','refunded','partially_refunded'))::int completed_n,
      coalesce(sum(total_amount) filter (where status in ('completed','refunded','partially_refunded')),0)::bigint completed_sum,
      count(*) filter (where status='pending')::int pending_n,
      coalesce(sum(total_amount) filter (where status='pending'),0)::bigint pending_sum,
      count(*) filter (where status='voided')::int voided_n,
      coalesce(sum(total_amount) filter (where status='voided'),0)::bigint voided_sum,
      count(*)::int all_n from transactions where tenant_id='${T}'`)[0]
  ctx.dbRefundSum = sql(`select coalesce(sum(amount),0)::bigint s, count(*)::int n from transaction_refunds where tenant_id='${T}'`)[0]
  ctx.dbProfit = sql(`select coalesce(sum(i.line_total - i.quantity*i.unit_cost),0)::bigint gross from transaction_items i join transactions t on t.id=i.transaction_id where t.tenant_id='${T}' and t.status in ('completed','refunded','partially_refunded')`)[0]
  say('API getSummary', JSON.stringify(ctx.apiSummary))
  say('API dashboard.getStats', JSON.stringify(ctx.apiDashboard))
  say('DB report', JSON.stringify(ctx.dbReport), 'refunds', JSON.stringify(ctx.dbRefundSum), 'gross profit', JSON.stringify(ctx.dbProfit))
}

function pct(arr, p) {
  if (!arr.length) return null
  const a = [...arr].sort((x, y) => x - y)
  return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))]
}
function perf() {
  const by = {}
  for (const c of calls) {
    if (c.http === 0) continue
    ;(by[c.path] ||= []).push(c.ms)
  }
  const out = {}
  for (const [k, v] of Object.entries(by)) out[k] = { n: v.length, p50: pct(v, 50), p95: pct(v, 95), p99: pct(v, 99), max: Math.max(...v) }
  const co = calls.filter((c) => c.path === 'payments.startCheckout' && c.ok).sort((a, b) => a.start - b.start)
  const first = co.slice(0, 100).map((c) => c.ms)
  const lastC = co.slice(-100).map((c) => c.ms)
  const byPhase = {}
  for (const c of calls.filter((c) => c.path === 'payments.startCheckout' && c.http)) (byPhase[c.phase] ||= []).push(c.ms)
  const phaseOut = Object.fromEntries(Object.entries(byPhase).map(([k, v]) => [k, { n: v.length, p50: pct(v, 50), p95: pct(v, 95), max: Math.max(...v) }]))
  return { perProcedure: out, checkoutFirst100: { p50: pct(first, 50), p95: pct(first, 95), max: Math.max(...first) }, checkoutLast100: { p50: pct(lastC, 50), p95: pct(lastC, 95), max: Math.max(...lastC) }, checkoutByPhase: phaseOut }
}

let fatal = null
try {
  await main()
} catch (e) {
  fatal = e.stack
  say('FATAL', e.stack)
}
try {
  if (ctx.tenantId) await verify()
} catch (e) {
  say('VERIFY FATAL', e.stack)
  fatal = (fatal ?? '') + '\nverify: ' + e.stack
}

// server log lines for this tenant
const logText = readFileSync(SERVER_LOG, 'utf8').slice(0)
const apiLines = logText.split('\n').filter((l) => l.startsWith('[api]') && ctx.tenantId && l.includes(ctx.tenantId))
writeFileSync(`${OUT}/server-api-lines.txt`, apiLines.join('\n') + '\n')
const userIds = Object.fromEntries([[ctx.ownerId, 'owner'], ...ctx.cashiers.map((k) => [k.userId, k.name])])
// attach to each unexpected error the [api] lines of the same procedure and user, in order
const used = new Set()
for (const u of unexpected) {
  if (!u.call) continue
  const uid = Object.entries(userIds).find(([, n]) => n === u.cashier)?.[0]
  const idx = apiLines.findIndex((l, i) => !used.has(i) && l.includes(` ${u.call} `) && (!uid || l.includes(uid)))
  if (idx >= 0) {
    used.add(idx)
    u.serverLog = apiLines[idx]
  }
}
writeFileSync(ERRLOG, unexpected.map((u) => JSON.stringify(u)).join('\n') + (unexpected.length ? '\n' : ''))

const phases = {}
for (const s of sales) {
  const p = (phases[s.phase] ||= { attempted: 0, completed: 0, refusedExpected: 0, failedUnexpected: 0 })
  p.attempted++
  if (s.ok && !s.unexpectedAccept) p.completed++
  else if (!s.ok && s.expectedRefusal) p.refusedExpected++
  else p.failedUnexpected++
}
const U = uniqueSales()
const per = (key) => {
  const o = {}
  for (const s of sales) {
    const k = key(s)
    const p = (o[k] ||= { attempted: 0, accepted: 0, refusedExpected: 0, failedUnexpected: 0, rupiahAccepted: 0 })
    p.attempted++
    if (s.ok) {
      p.accepted++
      p.rupiahAccepted += s.amount
    } else if (s.expectedRefusal) p.refusedExpected++
    else p.failedUnexpected++
  }
  return o
}
const summary = {
  run: RUN,
  tenantId: ctx.tenantId,
  owner: EMAIL,
  fatal,
  plan: ctx.plan,
  planUsageStart: ctx.planUsageStart,
  planUsageEnd: ctx.planUsageEnd,
  secondOutletRefusal: ctx.secondOutletRefusal,
  fourthCashier: ctx.fourthCashier,
  checkouts: {
    attempted: sales.length,
    acceptedCalls: sales.filter((s) => s.ok).length,
    uniqueSales: U.length,
    completedStatus: sales.filter((s) => s.ok).length && U.filter((s) => !s.voided && (s.status === 'completed' || s.confirmed)).length,
    refusedExpected: sales.filter((s) => !s.ok && s.expectedRefusal).length,
    failedUnexpected: sales.filter((s) => (!s.ok && !s.expectedRefusal) || s.unexpectedAccept).length,
  },
  perPhase: phases,
  perMethod: per((s) => s.method),
  perCashier: per((s) => s.cashier),
  doubleTap: ctx.doubleTap,
  qrisSame: ctx.qrisSame,
  qrisDoubleConfirm: ctx.qrisDoubleConfirm,
  sellout: ctx.sellout,
  pendingReserve: ctx.pendingReserve,
  promoTest: ctx.promoTest,
  priceChange: ctx.priceChange,
  shortShift: ctx.shortShift,
  forbidden: ctx.forbidden,
  voids: ctx.voids.map((s) => s.transactionNumber),
  refunds: ctx.refunds.map((r) => ({ sale: r.sale.transactionNumber, label: r.label, outcome: r.outcome })),
  dbAgg: ctx.dbAgg,
  mineAgg: ctx.mineAgg,
  stockRows: ctx.stockRows,
  movementsByType: ctx.movementsByType,
  movementReasons: ctx.movementReasons,
  events: ctx.events,
  payments: ctx.payments,
  shifts: ctx.shiftRows,
  reconcile: ctx.reconcile,
  apiSummary: ctx.apiSummary,
  apiDashboard: ctx.apiDashboard,
  apiOverview: ctx.apiOverview,
  dbReport: ctx.dbReport,
  dbRefundSum: ctx.dbRefundSum,
  dbProfit: ctx.dbProfit,
  performance: perf(),
  unexpectedErrors: unexpected.map((u) => ({ seq: u.seq, phase: u.phase, cashier: u.cashier, call: u.call, label: u.label, http: u.httpStatus, code: u.errorCode, msg: u.errorMessage ?? u.problem, expectedRefusal: u.expectedRefusal, serverLog: u.serverLog })),
  checks: { passed: checks.filter((c) => c.ok).length, total: checks.length, failed: checks.filter((c) => !c.ok) },
  serverApiLines: apiLines.length,
}
writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2))
writeFileSync(`${OUT}/sales.json`, JSON.stringify(sales, null, 2))
say(`\nSUMMARY attempted ${summary.checkouts.attempted} unique sales ${U.length} refusedExpected ${summary.checkouts.refusedExpected} failedUnexpected ${summary.checkouts.failedUnexpected}; unexpected calls ${unexpected.length}; checks ${summary.checks.passed}/${summary.checks.total}`)
for (const c of summary.checks.failed) say(`  FAIL ${c.name} — ${c.detail.slice(0, 400)}`)
say(JSON.stringify(summary.performance.checkoutFirst100), JSON.stringify(summary.performance.checkoutLast100))
