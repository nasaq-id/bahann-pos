// Load test of the RETAIL checkout through the tRPC API, against the LOCAL throwaway stack only.
import { execFileSync } from 'node:child_process'
import { writeFileSync, appendFileSync } from 'node:fs'

const BASE = 'http://localhost:3123'
const DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
if (!/localhost|127\.0\.0\.1/.test(BASE)) throw new Error('local only')
const RUN = process.env.RUN || Date.now().toString(36)
const PASSN = process.env.PASSN || '1'
const EMAIL = `ci+e2e-retail-${RUN}@lakupos.test`
const PASSWORD = 'E2eTest!' + RUN
const PIN = '4321'
const OUT = '/private/tmp/claude-503/s/551668064825/scratchpad/agent-retail'

function sql(q) {
  const out = execFileSync('psql', [DB, '-At', '-X', '-q', '-c', `select coalesce(json_agg(_r),'[]'::json) from (${q}) _r`], {
    encoding: 'utf8',
  })
  return JSON.parse(out.trim())
}

const calls = [] // {path, ms, ok, status, code, msg}
let SEQ = 0
let STEP = 'setup'
const TXLOG = `${OUT}/transactions.jsonl`
const ERRLOG = `${OUT}/errors.jsonl`
writeFileSync(TXLOG, '')
writeFileSync(ERRLOG, '')
const EXPECTED_REFUSAL = /^E-|^B2-|second void|over-refund|wrong PIN/
const rpf = (n) => (n == null ? '' : 'Rp' + Number(n).toLocaleString('id-ID'))
function brief(path, input) {
  if (!input || typeof input !== 'object') return input
  if (path === 'auth.login' || path === 'auth.register' || path === 'users.setPin') return { email: input.email, redacted: true }
  if (path === 'auth.verifyEmail') return { token: '<redacted>' }
  if (path === 'payments.startCheckout')
    return { method: input.method, amountPaid: input.amountPaid, transactionId: input.transactionId, items: input.items.map((i) => `${i.productId.slice(0, 8)}x${i.quantity}${i.unitPrice != null ? '@' + i.unitPrice : ''}`) }
  if (path === 'transactionApprovals.approve') return { approvalId: input.approvalId, pin: '<redacted>' }
  return input
}
function logCall(path, input, ms, http, body, label) {
  const seq = ++SEQ
  const d = body?.result?.data?.json
  const err = body?.error?.json
  const e = {
    seq,
    time: new Date().toISOString(),
    step: label ? `${STEP}:${label}` : STEP,
    call: path,
    input: brief(path, input),
    ok: !err,
    httpStatus: http,
    ms,
    transactionNumber: d?.transactionNumber ?? null,
    transactionId: d?.transactionId ?? null,
    amount: d?.amount != null ? Number(d.amount) : null,
    status: d?.status ?? d?.outcome?.status ?? null,
    change: input?.amountPaid != null && d?.amount != null ? input.amountPaid - Number(d.amount) : null,
    errorCode: err?.data?.code ?? null,
    errorMessage: err?.message ?? null,
  }
  appendFileSync(TXLOG, JSON.stringify(e) + '\n')
  const unexpected = !!err && (http >= 500 || !EXPECTED_REFUSAL.test(label || STEP))
  if (unexpected) appendFileSync(ERRLOG, JSON.stringify({ ...e, input, response: body }) + '\n')
  if (/^payments\.|^transactions\.(void|refund)|^transactionApprovals|^shifts\./.test(path)) {
    const tag = String(seq).padStart(3, '0')
    const meth = input?.method ?? path.split('.').pop()
    const msStr = ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms'
    console.log(
      err
        ? `#${tag} ${unexpected ? 'ERR' : 'REF'} ${meth.padEnd(13)} ${label ?? ''} ${http} ${err?.data?.code} "${String(err.message).replace(/\s+/g, ' ').slice(0, 140)}"  ${msStr}`
        : `#${tag} OK  ${meth.padEnd(13)} ${label ?? ''} ${d?.transactionNumber ?? ''} ${rpf(d?.amount)}${e.change ? ' kembali ' + rpf(e.change) : ''} ${e.status ?? ''}  ${msStr}`,
    )
  }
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
  async call(path, input, kind = 'mutation', label) {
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
      body = { error: { json: { message: 'non-JSON response: ' + text.slice(0, 300) } } }
    }
    logCall(path, input, ms, res.status, body, label)
    const rec = { path, ms, http: res.status, ok: !body.error }
    calls.push(rec)
    if (body.error) {
      const e = new Error(body.error.json?.message ?? JSON.stringify(body.error))
      e.code = body.error.json?.data?.code
      e.http = res.status
      e.ms = ms
      rec.code = e.code
      rec.msg = e.message
      throw e
    }
    const data = body.result?.data?.json
    if (data && typeof data === 'object') Object.defineProperty(data, '__ms', { value: ms, enumerable: false })
    return data
  }
  q(path, input) {
    return this.call(path, input, 'query')
  }
}

const log = []
function say(...a) {
  const line = a.join(' ')
  console.log(line)
  log.push(line)
}
const checks = []
function check(name, cond, detail = '') {
  checks.push({ name, ok: !!cond, detail })
  say(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}

// deterministic RNG
let seed = 42
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
const pick = (arr) => arr[Math.floor(rnd() * arr.length)]

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date())
const c = new Client()
const ctx = {}
const sales = [] // every checkout attempt
const PRODUCTS = [
  { key: 'A', sku: `LT-AQUA-${RUN}-${PASSN}`, name: 'Air Mineral 600ml', price: 5000, costPrice: 3000, init: 100 },
  { key: 'B', sku: `LT-ROTI-${RUN}-${PASSN}`, name: 'Roti Coklat', price: 8000, costPrice: 5000, init: 100 },
  { key: 'C', sku: `LT-KOPI-${RUN}-${PASSN}`, name: 'Kopi Sachet', price: 2500, costPrice: 1700, init: 100 },
  { key: 'D', sku: `LT-MINYAK-${RUN}-${PASSN}`, name: 'Minyak Goreng 1L', price: 18500, costPrice: 15250, init: 10 },
]
const P = {}

async function checkout(label, items, method, amountPaid, extra = {}) {
  const total = items.reduce((s, it) => s + P[it.k].price * it.q, 0)
  const rec = { label, method, items: items.map((i) => `${i.k}x${i.q}`).join(' '), expectedTotal: total, amountPaid }
  const input = {
    outletId: ctx.outlet.id,
    shiftId: ctx.shift.id,
    method,
    items: items.map((it) => ({ productId: P[it.k].id, quantity: it.q, ...(it.unitPrice != null ? { unitPrice: it.unitPrice } : {}) })),
    ...(amountPaid != null ? { amountPaid } : {}),
    ...extra,
  }
  rec.input = input
  const t0 = performance.now()
  try {
    const r = await c.call('payments.startCheckout', input, 'mutation', label)
    rec.ms = Math.round(performance.now() - t0)
    rec.ok = true
    rec.status = r.status
    rec.amount = Number(r.amount)
    rec.transactionId = r.transactionId
    rec.transactionNumber = r.transactionNumber
    rec.paymentId = r.paymentId
    rec.raw = r
    if (method === 'bank_transfer' && r.status === 'pending' && !extra.noConfirm) {
      const t1 = performance.now()
      try {
        await c.call('payments.confirmCheckout', { paymentId: r.paymentId }, 'mutation', label)
        rec.confirmed = true
        rec.confirmMs = Math.round(performance.now() - t1)
      } catch (e) {
        rec.confirmError = `${e.http} ${e.code} ${e.message}`
      }
    }
  } catch (e) {
    rec.ms = Math.round(performance.now() - t0)
    rec.ok = false
    rec.http = e.http
    rec.code = e.code
    rec.error = e.message
  }
  sales.push(rec)
  say(
    `  ${rec.ok ? 'OK ' : 'ERR'} [${label}] ${method} ${rec.items} exp=${total}` +
      (rec.ok ? ` got=${rec.amount} ${rec.status}${rec.confirmed ? '+confirmed' : ''} ${rec.transactionNumber}` : ` -> ${rec.http} ${rec.code}: ${rec.error}`) +
      ` ${rec.ms}ms` +
      (rec.confirmError ? ` CONFIRM-ERR ${rec.confirmError}` : ''),
  )
  return rec
}

async function main() {
  say(`RUN ${RUN} email ${EMAIL} date ${today} start ${new Date().toISOString()}`)
  const existing = sql(`select id from users where email='${EMAIL}'`)
  if (!existing.length) await c.call('auth.register', {
    email: EMAIL,
    password: PASSWORD,
    name: `LT Retail ${RUN}`,
    storeName: `LT Toko Retail ${RUN}`,
    whatsappNumber: '081234567890',
    businessType: 'RETAIL',
  })
  const [row] = sql(`select email_verify_token t, tenant_id from users where email='${EMAIL}'`)
  if (row.t) await c.call('auth.verifyEmail', { token: row.t })
  await c.call('auth.login', { email: EMAIL, password: PASSWORD })
  check('login sets auth_token', !!c.cookies.auth_token)
  ctx.tenantId = row.tenant_id
  say('tenant', ctx.tenantId)
  const prof = await c.q('businessProfile.getMyProfile')
  check('business type RETAIL', prof?.businessType === 'RETAIL', prof?.businessType)
  ctx.outlet = (await c.q('outlets.getAll')).outlets[0]
  say('outlet', ctx.outlet.id, ctx.outlet.name)

  for (const p of PRODUCTS) {
    const found = sql(`select id from products where sku='${p.sku}' and tenant_id='${ctx.tenantId}'`)
    const created = found.length
      ? found[0]
      : await c.call('products.create', {
          sku: p.sku,
          name: p.name,
          price: p.price,
          costPrice: p.costPrice,
          itemType: 'PRODUCT',
          stockBehavior: 'TRACKED',
          category: 'LT',
          pricingModel: 'FIXED',
        })
    P[p.key] = { ...p, id: created.id }
    const r = await c.call('stock.record', {
      productId: created.id,
      outletId: ctx.outlet.id,
      stockIn: p.init,
      stockOut: 0,
      kind: 'receive',
      reason: 'LT stok awal',
    })
    say('  stock.record ->', JSON.stringify(r))
    say(`product ${p.key} ${p.name} ${p.price} cost ${p.costPrice} stock ${p.init} id ${created.id}`)
  }
  await c.call('payments.updateBankTransfer', { bankName: 'BCA', accountNumber: '9' + Date.now(), accountHolder: 'LT Retail' })
  await c.call('users.setPin', { pin: PIN, currentPassword: PASSWORD })
  ctx.opening = 300000
  ctx.shift = await c.call('shifts.open', { outletId: ctx.outlet.id, openingCash: ctx.opening })
  check('shift open', ctx.shift?.status === 'open', ctx.shift?.id)

  // ---- Phase 1: 32 sequential checkouts (A/B/C only, D kept for the oversell burst) ----
  say('\n== Phase 1: sequential checkouts ==')
  STEP = 'phase1-sequential'
  for (let i = 1; i <= 32; i++) {
    const nLines = 1 + Math.floor(rnd() * 4)
    const keys = ['A', 'B', 'C'].sort(() => rnd() - 0.5)
    const items = []
    for (let j = 0; j < Math.min(nLines, 3); j++) items.push({ k: keys[j], q: 1 + Math.floor(rnd() * 3) })
    if (nLines === 4) items.push({ k: items[0].k, q: 1 }) // same product twice in one cart
    const total = items.reduce((s, it) => s + P[it.k].price * it.q, 0)
    const mode = i % 4
    if (mode === 0) await checkout(`S${i}`, items, 'bank_transfer')
    else if (mode === 1) await checkout(`S${i}`, items, 'cash', total) // exact
    else await checkout(`S${i}`, items, 'cash', Math.ceil((total + 1) / 50000) * 50000) // with change
  }

  // ---- Phase 2: edge refusals ----
  say('\n== Phase 2: edge cases ==')
  STEP = 'phase2-edge'
  await checkout('E-underpay', [{ k: 'A', q: 2 }], 'cash', 5000) // total 10000, paid 5000 -> should be refused
  await checkout('E-tamper-price', [{ k: 'B', q: 1, unitPrice: 1 }], 'cash', 8000) // server must price from catalogue
  await checkout('E-qty-fraction', [{ k: 'A', q: 1.5 }], 'cash', 10000)
  await checkout('E-qty-zero', [{ k: 'A', q: 0 }], 'cash', 10000)
  await checkout('E-oversell-A', [{ k: 'A', q: 1000 }], 'cash', 10000000)
  // idempotent retry: same client transaction number twice
  const idem = `LT-${RUN}-${PASSN}-IDEM1`
  const i1 = await checkout('E-idem-1', [{ k: 'C', q: 2 }], 'cash', 5000, { transactionId: idem })
  const i2 = await checkout('E-idem-2', [{ k: 'C', q: 2 }], 'cash', 5000, { transactionId: idem })
  check('idempotent retry returns same transaction', i1.ok && i2.ok && i1.transactionId === i2.transactionId, `${i1.transactionId} / ${i2.transactionId}`)
  // parallel duplicate of the same number
  const idem2 = `LT-${RUN}-${PASSN}-IDEM2`
  const dups = await Promise.all([1, 2, 3, 4].map((n) => checkout(`E-idem-par-${n}`, [{ k: 'C', q: 1 }], 'cash', 2500, { transactionId: idem2 })))
  const dupIds = new Set(dups.filter((d) => d.ok).map((d) => d.transactionId))
  check('parallel same-number retries collapse into one sale', dupIds.size <= 1, `${dups.filter((d) => d.ok).length} ok, ids ${[...dupIds].join(',')}; errors: ${dups.filter((d) => !d.ok).map((d) => d.http + ' ' + d.error).join(' | ')}`)

  // ---- Phase 3: concurrency bursts ----
  say('\n== Phase 3: burst 10x A qty1 cash ==')
  STEP = 'phase3-burst'
  await Promise.all(Array.from({ length: 10 }, (_, n) => checkout(`B1-${n}`, [{ k: 'A', q: 1 }], 'cash', 5000)))

  const [dl] = sql(`select stock from public.current_stock_levels('${ctx.tenantId}') where product_id='${P.D.id}'`)
  check('D stock is 10 before the oversell burst', dl?.stock === 10, `${dl?.stock}`)
  say('\n== Phase 3: burst 8x D qty2 (16 > stock 10) ==')
  const dBurst = await Promise.all(Array.from({ length: 8 }, (_, n) => checkout(`B2-${n}`, [{ k: 'D', q: 2 }], 'cash', 50000)))
  const dOk = dBurst.filter((r) => r.ok).length
  check('oversell burst: at most 5 of 8 accepted (stock 10, qty 2 each)', dOk <= 5, `${dOk} accepted`)
  check('oversell burst: refusals are 4xx, not 5xx', dBurst.filter((r) => !r.ok).every((r) => r.http < 500), dBurst.filter((r) => !r.ok).map((r) => `${r.http} ${r.error}`).join(' | '))

  say('\n== Phase 3: burst 6x mixed B+C, cash and transfer ==')
  await Promise.all(
    Array.from({ length: 6 }, (_, n) =>
      n % 2 ? checkout(`B3-${n}`, [{ k: 'B', q: 2 }, { k: 'C', q: 3 }], 'bank_transfer') : checkout(`B3-${n}`, [{ k: 'B', q: 1 }, { k: 'C', q: 1 }], 'cash', 20000),
    ),
  )
  say('\n== Phase 3: burst 6x transfer started, then 6 confirms in parallel (and a double confirm) ==')
  const pend = await Promise.all(Array.from({ length: 6 }, (_, n) => checkout(`B4-${n}`, [{ k: 'A', q: 1 }, { k: 'B', q: 1 }], 'bank_transfer', undefined, { noConfirm: true })))
  const confRes = await Promise.all(
    pend.filter((p) => p.ok).flatMap((p) => [
      c.call('payments.confirmCheckout', { paymentId: p.paymentId }, 'mutation', p.label).then(
        () => ({ p, ok: true }),
        (e) => ({ p, ok: false, e: `${e.http} ${e.message}` }),
      ),
      ...(p.label === 'B4-0'
        ? [c.call('payments.confirmCheckout', { paymentId: p.paymentId }, 'mutation', p.label + '-dup').then(() => ({ p, ok: true, dup: true }), (e) => ({ p, ok: false, dup: true, e: `${e.http} ${e.message}` }))]
        : []),
    ]),
  )
  for (const r of confRes) {
    if (!r.dup && r.ok) r.p.confirmed = true
    say(`  confirm ${r.p.label}${r.dup ? ' (duplicate)' : ''}: ${r.ok ? 'ok' : r.e}`)
  }
  check('parallel confirms (non-duplicate) all succeed', confRes.filter((r) => !r.dup).every((r) => r.ok))
  check('duplicate confirm does not 500', confRes.filter((r) => r.dup).every((r) => r.ok || !/^5/.test(r.e)), confRes.filter((r) => r.dup).map((r) => r.e || 'ok').join())

  // ---- Phase 4: corrections ----
  say('\n== Phase 4: corrections ==')
  STEP = 'phase4-corrections'
  const okCash = sales.filter((s) => s.ok && s.method === 'cash' && s.label.startsWith('S'))
  ctx.voided = okCash[0]
  ctx.refunded = okCash.find((s) => s !== ctx.voided && s.input.items.length >= 2)
  ctx.amountRefunded = okCash.find((s) => s !== ctx.voided && s !== ctx.refunded)
  try {
    const req = await c.call('transactions.void', { transactionId: ctx.voided.transactionId, reason: 'LT pelanggan batal beli' })
    const approvalId = req?.approvalId ?? req?.id ?? req?.approval?.id
    const ap = await c.call('transactionApprovals.approve', { approvalId, pin: PIN })
    say(`  void ${ctx.voided.transactionNumber} approval ${approvalId} -> ${JSON.stringify(ap).slice(0, 200)}`)
  } catch (e) {
    say(`  void ERROR ${e.http} ${e.message}`)
  }
  // a second void of the same sale must be refused cleanly
  try {
    await c.call('transactions.void', { transactionId: ctx.voided.transactionId, reason: 'LT void kedua kalinya' }, 'mutation', 'second void')
    check('second void of a voided sale refused', false, 'accepted')
  } catch (e) {
    check('second void of a voided sale refused', e.http < 500, `${e.http} ${e.message}`)
  }
  // partial refund by item with restock: 1 unit of the first line
  const items = sql(`select id, product_id, quantity, unit_price, line_total from transaction_items where transaction_id='${ctx.refunded.transactionId}' order by id`)
  ctx.refundLine = items[0]
  try {
    const req = await c.call('transactions.refund', {
      transactionId: ctx.refunded.transactionId,
      reason: 'LT barang rusak dikembalikan',
      lines: [{ itemId: items[0].id, quantity: 1, restock: true }],
    })
    const approvalId = req?.approvalId ?? req?.id ?? req?.approval?.id
    const ap = await c.call('transactionApprovals.approve', { approvalId, pin: PIN })
    say(`  item refund ${ctx.refunded.transactionNumber} line ${items[0].id} 1 unit restock -> ${JSON.stringify(ap).slice(0, 200)}`)
    ctx.itemRefundOk = true
  } catch (e) {
    say(`  item refund ERROR ${e.http} ${e.message}`)
  }
  // amount refund (no restock)
  try {
    const req = await c.call('transactions.refund', { transactionId: ctx.amountRefunded.transactionId, reason: 'LT kompensasi harga ke pelanggan', refundAmount: 1000 })
    const approvalId = req?.approvalId ?? req?.id ?? req?.approval?.id
    const ap = await c.call('transactionApprovals.approve', { approvalId, pin: PIN })
    say(`  amount refund 1000 on ${ctx.amountRefunded.transactionNumber} -> ${JSON.stringify(ap).slice(0, 200)}`)
    ctx.amountRefundOk = true
  } catch (e) {
    say(`  amount refund ERROR ${e.http} ${e.message}`)
  }
  // over-refund must be refused
  try {
    const req = await c.call('transactions.refund', { transactionId: ctx.amountRefunded.transactionId, reason: 'LT refund melebihi total', refundAmount: 10000000 }, 'mutation', 'over-refund')
    const approvalId = req?.approvalId ?? req?.id ?? req?.approval?.id
    await c.call('transactionApprovals.approve', { approvalId, pin: PIN }, 'mutation', 'over-refund')
    check('over-refund refused', false, 'accepted')
  } catch (e) {
    check('over-refund refused cleanly', e.http < 500, `${e.http} ${e.message}`)
  }
  // wrong PIN
  try {
    const req = await c.call('transactions.void', { transactionId: okCash[okCash.length - 1].transactionId, reason: 'LT uji PIN salah ya' })
    const approvalId = req?.approvalId ?? req?.id ?? req?.approval?.id
    ctx.wrongPinApproval = approvalId
    await c.call('transactionApprovals.approve', { approvalId, pin: '0000' }, 'mutation', 'wrong PIN')
    check('wrong PIN refused', false, 'accepted')
  } catch (e) {
    check('wrong PIN refused cleanly', e.http < 500, `${e.http} ${e.message}`)
  }
  if (ctx.wrongPinApproval) {
    try {
      await c.call('transactionApprovals.reject', { approvalId: ctx.wrongPinApproval, rejectionReason: 'LT batal uji PIN' })
      say('  rejected the wrong-PIN approval request')
    } catch (e) {
      say(`  reject ERROR ${e.http} ${e.message}`)
    }
  }

  // ---- Phase 5: expected cash & close ----
  say('\n== Phase 5: shift close ==')
  STEP = 'phase5-close'
  const okSales = sales.filter((s) => s.ok)
  const uniq = new Map()
  for (const s of okSales) uniq.set(s.transactionId, s)
  const cashSales = [...uniq.values()].filter((s) => s.method === 'cash' && s !== ctx.voided)
  const cashSum = cashSales.reduce((a, s) => a + s.amount, 0)
  const refundLineAmount = ctx.itemRefundOk ? Number(ctx.refundLine.unit_price) : 0
  const cashRefunds = refundLineAmount + (ctx.amountRefundOk ? 1000 : 0)
  ctx.expectedCash = ctx.opening + cashSum - cashRefunds
  const [dbExp] = sql(`select public.compute_expected_cash('${ctx.shift.id}') e`)
  check('compute_expected_cash = opening + cash sales - cash refunds', Number(dbExp.e) === ctx.expectedCash, `db ${dbExp.e} vs mine ${ctx.expectedCash} (opening ${ctx.opening} + cash ${cashSum} - refunds ${cashRefunds})`)
  await c.call('shifts.submit', { shiftId: ctx.shift.id, actualCash: ctx.expectedCash, cashierNote: 'LT tutup shift' })
  const [sh] = sql(`select status, expected_cash, actual_cash, cash_difference, closed_at from shifts where id='${ctx.shift.id}'`)
  say('  shift row', JSON.stringify(sh))
  check('shift closed with expected cash recorded', sh.status === 'closed' && Number(sh.expected_cash) === ctx.expectedCash, JSON.stringify(sh))

  // ---- Phase 6: DB consistency ----
  say('\n== Phase 6: DB checks ==')
  STEP = 'phase6-db'
  const T = ctx.tenantId
  const SH = ctx.shift.id
  const PIDS = Object.values(P).map((p) => `'${p.id}'`).join(',')
  // sale amounts vs catalogue
  for (const s of uniq.values()) {
    if (s.amount !== s.expectedTotal) check(`total of ${s.label} matches catalogue`, false, `got ${s.amount} expected ${s.expectedTotal}`)
  }
  check('every accepted sale total = catalogue price x qty', [...uniq.values()].every((s) => s.amount === s.expectedTotal))
  const dbTx = sql(`select id, transaction_id, status, total_amount, payment_method, amount_paid, change_amount from transactions where shift_id='${SH}'`)
  check('transactions count = accepted unique sales', dbTx.length === uniq.size, `db ${dbTx.length} vs mine ${uniq.size}`)
  const byId = new Map(dbTx.map((t) => [t.id, t]))
  let mism = []
  for (const s of uniq.values()) {
    const t = byId.get(s.transactionId)
    if (!t) {
      mism.push(`${s.label} missing`)
      continue
    }
    if (Number(t.total_amount) !== s.amount) mism.push(`${s.label} total ${t.total_amount} vs ${s.amount}`)
    const wantStatus = s === ctx.voided ? 'voided' : s.method === 'bank_transfer' && !s.confirmed ? 'pending' : 'completed'
    if (t.status !== wantStatus && !(t.status === 'refunded' || t.status === 'partially_refunded')) mism.push(`${s.label} status ${t.status} vs ${wantStatus}`)
    if (s.method === 'cash' && s.amountPaid != null && Number(t.change_amount) !== s.amountPaid - s.amount) mism.push(`${s.label} change ${t.change_amount} vs ${s.amountPaid - s.amount}`)
  }
  check('per-sale total/status/change match', mism.length === 0, mism.join('; '))
  const sumDb = dbTx.reduce((a, t) => a + Number(t.total_amount), 0)
  const sumMine = [...uniq.values()].reduce((a, s) => a + s.amount, 0)
  check('sum(total_amount) matches', sumDb === sumMine, `db ${sumDb} vs mine ${sumMine}`)
  // items sum = header
  const bad = sql(`select t.transaction_id, t.total_amount, sum(i.line_total) s, sum(i.quantity*i.unit_price) qp from transactions t join transaction_items i on i.transaction_id=t.id where t.shift_id='${SH}' group by t.id having sum(i.line_total)<>t.total_amount or sum(i.quantity*i.unit_price)<>t.total_amount`)
  check('transaction_items sum = header total', bad.length === 0, JSON.stringify(bad))
  const ucost = sql(`select count(*) n from transaction_items i join transactions t on t.id=i.transaction_id join products p on p.id=i.product_id where t.shift_id='${SH}' and i.unit_cost is distinct from p.cost_price`)
  check('unit_cost = product cost price on every line', Number(ucost[0].n) === 0, `${ucost[0].n} lines differ`)

  // stock expectations: initial - qty on non-voided sales (completed + pending) + refunded-restock
  const want = {}
  for (const p of PRODUCTS) want[p.key] = p.init
  const keyOf = Object.fromEntries(Object.values(P).map((p) => [p.id, p.key]))
  for (const s of uniq.values()) {
    if (s === ctx.voided) continue
    for (const it of s.input.items) want[keyOf[it.productId]] -= it.quantity
  }
  if (ctx.itemRefundOk) want[keyOf[ctx.refundLine.product_id]] += 1
  const lv = sql(`select product_id, stock, stock_date from public.current_stock_levels('${T}')`)
  const lvMap = Object.fromEntries(lv.map((r) => [keyOf[r.product_id], r.stock]))
  for (const p of PRODUCTS) check(`stock ${p.key} (${p.name}) = initial - sold + restocked`, lvMap[p.key] === want[p.key], `db ${lvMap[p.key]} vs expected ${want[p.key]}`)
  check('stock never negative', lv.every((r) => r.stock >= 0), JSON.stringify(lv))
  const ds = sql(`select p.sku, d.stock_date, d.stock_awal, d.stock_in, d.stock_out, d.stock_akhir from daily_stock d join products p on p.id=d.product_id where d.product_id in (${PIDS}) order by p.sku, d.stock_date`)
  say('  daily_stock', JSON.stringify(ds))
  // stock_movements chain
  const sm = sql(`select product_id, movement_type, quantity, previous_stock, new_stock, reference_type, created_at from stock_movements where product_id in (${PIDS}) order by product_id, created_at, id`)
  let chainBad = []
  const lastByP = {}
  for (const m of sm) {
    const k = keyOf[m.product_id]
    const delta = m.new_stock - m.previous_stock
    const signOk = ['OUT', 'DAMAGED'].includes(m.movement_type) ? delta === -m.quantity : ['IN', 'RETURN'].includes(m.movement_type) ? delta === m.quantity : true
    if (!signOk) chainBad.push(`${k} ${m.movement_type} q${m.quantity} ${m.previous_stock}->${m.new_stock}`)
    if (lastByP[k] != null && lastByP[k] !== m.previous_stock) chainBad.push(`${k} gap ${lastByP[k]} -> prev ${m.previous_stock} (${m.movement_type})`)
    lastByP[k] = m.new_stock
  }
  check('stock_movements form an unbroken chain', chainBad.length === 0, chainBad.slice(0, 10).join('; '))
  for (const p of PRODUCTS) check(`last stock_movement of ${p.key} = current level`, lastByP[p.key] === lvMap[p.key], `movement ${lastByP[p.key]} vs level ${lvMap[p.key]}`)
  const smSum = sql(`select reference_type, movement_type, count(*) n, sum(quantity) q from stock_movements where product_id in (${PIDS}) group by 1,2 order by 1,2`)
  say('  stock_movements by type', JSON.stringify(smSum))
  const ev = sql(`select event_type, count(*) n from transaction_events where transaction_id in (select id from transactions where shift_id='${SH}') group by 1 order by 1`)
  say('  transaction_events', JSON.stringify(ev))
  const evMap = Object.fromEntries(ev.map((e) => [e.event_type, Number(e.n)]))
  check('SALE_CREATED events = sales', evMap.SALE_CREATED === uniq.size, `${evMap.SALE_CREATED} vs ${uniq.size}`)
  const confirmedCount = [...uniq.values()].filter((s) => s.confirmed).length
  check('SALE_COMPLETED events = transfers confirmed later (cash sales are created completed)', evMap.SALE_COMPLETED === confirmedCount, `${evMap.SALE_COMPLETED} vs ${confirmedCount}`)
  const cashCreated = sql(`select count(*) n from transaction_events e join transactions t on t.id=e.transaction_id where t.shift_id='${SH}' and t.payment_method='cash' and e.event_type='SALE_CREATED' and e.snapshot->>'status'='completed'`)
  const cashCount = [...uniq.values()].filter((s) => s.method === 'cash').length
  check('every cash sale has SALE_CREATED with status completed', Number(cashCreated[0].n) === cashCount, `${cashCreated[0].n} vs ${cashCount}`)
  check('PAYMENT_RECORDED events = sales', evMap.PAYMENT_RECORDED === uniq.size, `${evMap.PAYMENT_RECORDED} vs ${uniq.size}`)
  check('PAYMENT_CONFIRMED events = confirmed transfers', evMap.PAYMENT_CONFIRMED === confirmedCount, `${evMap.PAYMENT_CONFIRMED} vs ${confirmedCount}`)
  check('REFUND_ISSUED events = 2', evMap.REFUND_ISSUED === 2, `${evMap.REFUND_ISSUED}`)
  check('SALE_VOIDED events = 1', evMap.SALE_VOIDED === 1, `${evMap.SALE_VOIDED}`)
  check('no STOCK_SHORTAGE events', !evMap.STOCK_SHORTAGE, `${evMap.STOCK_SHORTAGE ?? 0}`)
  const pay = sql(`select p.status, count(*) n, sum(p.amount) a from payments p join transactions t on t.id=p.transaction_id where t.shift_id='${SH}' group by 1`)
  say('  payments', JSON.stringify(pay))
  const rf = sql(`select r.amount, r.cash_amount, r.payment_method, r.shift_id from transaction_refunds r where r.shift_id='${SH}'`)
  say('  refunds', JSON.stringify(rf))
  const rec = sql(`select public.reconcile_tenant('${T}') r`)
  say('  reconcile_tenant', JSON.stringify(rec[0].r))
  ctx.reconcile = rec[0].r
  check('reconcile_tenant returns no differences', Array.isArray(rec[0].r) ? rec[0].r.length === 0 : JSON.stringify(rec[0].r) === '[]' || JSON.stringify(rec[0].r) === '{}', JSON.stringify(rec[0].r))
  ctx.db = { dbTx: dbTx.length, sumDb, levels: lvMap, want, events: evMap, movements: smSum, payments: pay, refunds: rf, shift: sh }
}

try {
  await main()
} catch (e) {
  say('FATAL', e.http ?? '', e.code ?? '', e.message, e.stack)
}

// summary
const attempts = sales.length
const succeeded = sales.filter((s) => s.ok).length
const refused = sales.filter((s) => !s.ok && s.http < 500)
const failed5 = sales.filter((s) => !s.ok && !(s.http < 500))
const ms = sales.map((s) => s.ms)
say(`\nSUMMARY attempts ${attempts} ok ${succeeded} refused(4xx) ${refused.length} 5xx/other ${failed5.length}`)
say(`checkout ms avg ${Math.round(ms.reduce((a, b) => a + b, 0) / (ms.length || 1))} max ${Math.max(...ms)} p50 ${ms.sort((a, b) => a - b)[Math.floor(ms.length / 2)]}`)
const conf = sales.filter((s) => s.confirmMs).map((s) => s.confirmMs)
if (conf.length) say(`confirm ms avg ${Math.round(conf.reduce((a, b) => a + b, 0) / conf.length)} max ${Math.max(...conf)}`)
for (const r of refused) say(`  refused ${r.label}: ${r.http} ${r.code} ${r.error}`)
for (const r of failed5) say(`  FAILED ${r.label}: ${r.http} ${r.code} ${r.error}`)
say(`checks ${checks.filter((x) => x.ok).length}/${checks.length} pass`)
for (const x of checks.filter((x) => !x.ok)) say(`  FAIL ${x.name} — ${x.detail}`)
say(`end ${new Date().toISOString()}`)
{
  const uniqOk = new Map()
  for (const x of sales.filter((x) => x.ok)) uniqOk.set(x.transactionId, x)
  const byStatus = {}, byMethod = {}
  for (const x of uniqOk.values()) {
    const st = x === ctx.voided ? 'voided' : x.method === 'bank_transfer' && !x.confirmed ? 'pending' : 'completed'
    byStatus[st] = (byStatus[st] || 0) + 1
    byMethod[x.method] = byMethod[x.method] || { count: 0, rupiah: 0 }
    byMethod[x.method].count++
    byMethod[x.method].rupiah += x.amount
  }
  const msAll = sales.map((x) => x.ms)
  writeFileSync(`${OUT}/summary.json`, JSON.stringify({
    run: RUN, pass: PASSN, tenantId: ctx.tenantId, shiftId: ctx.shift?.id,
    checkouts: { attempted: attempts, succeededCalls: succeeded, uniqueSales: uniqOk.size, refusedExpected: refused.filter((x) => EXPECTED_REFUSAL.test(x.label)).length, refusedUnexpected4xx: refused.filter((x) => !EXPECTED_REFUSAL.test(x.label)).length, failed5xx: failed5.length },
    responseMs: { avg: Math.round(msAll.reduce((a, b) => a + b, 0) / (msAll.length || 1)), max: Math.max(...msAll) },
    byStatus, byMethod,
    totalRupiahAllSales: [...uniqOk.values()].reduce((a, x) => a + x.amount, 0),
    totalRupiahNetOfVoid: [...uniqOk.values()].filter((x) => x !== ctx.voided).reduce((a, x) => a + x.amount, 0),
    unexpectedErrors: [...failed5, ...refused.filter((x) => !EXPECTED_REFUSAL.test(x.label))].map((x) => ({ label: x.label, http: x.http, code: x.code, error: x.error })),
    expectedCash: ctx.expectedCash,
    db: ctx.db, reconcile: ctx.reconcile,
    checks: { passed: checks.filter((x) => x.ok).length, total: checks.length, failed: checks.filter((x) => !x.ok) },
  }, null, 2))
}
writeFileSync(`${OUT}/result-${RUN}-${PASSN}.json`, JSON.stringify({ RUN, ctx, sales, checks, calls }, null, 2))
writeFileSync(`${OUT}/run-${RUN}-${PASSN}.log`, log.join('\n') + '\n')
