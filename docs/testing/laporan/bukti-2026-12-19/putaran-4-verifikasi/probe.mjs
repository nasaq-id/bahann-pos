// Checks migration 083 + the server changes against the local database (retail sim tenant, run d51522).
import { execFileSync } from 'node:child_process'
const BASE = 'http://localhost:3123', DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const RUN = 'd51522'
const sql = (q) => JSON.parse(execFileSync('psql', [DB, '-At', '-X', '-q', '-c', `select coalesce(json_agg(_r),'[]'::json) from (${q}) _r`], { encoding: 'utf8' }).trim())
const exec = (q) => execFileSync('psql', [DB, '-At', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim()
const T = sql(`select tenant_id from users where email='ci+sim-retail-${RUN}@lakupos.test'`)[0].tenant_id
const outlet = sql(`select id from outlets where tenant_id='${T}'`)[0].id
const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail ?? ''}`) }
async function call(ck, path, input) {
  const res = await fetch(`${BASE}/api/trpc/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: ck.c }, body: JSON.stringify({ json: input }) })
  for (const c of res.headers.getSetCookie?.() ?? []) ck.c = (ck.c ? ck.c + '; ' : '') + c.split(';')[0]
  const b = await res.json()
  return { data: b.result?.data?.json, err: b.error?.json?.message ?? null, http: res.status }
}
const stock = (p) => Number(sql(`select stock from current_stock_levels('${T}') where product_id='${p}' and outlet_id='${outlet}'`)[0]?.stock ?? 0)
const ck = { c: '' }
const l = await call(ck, 'auth.login', { email: `ci+sim-retail-${RUN}-kasir2@lakupos.test`, password: 'KasirSim!' + RUN })
if (l.err) throw new Error('login ' + l.err)
const sh = await call(ck, 'shifts.open', { outletId: outlet, openingCash: 100000 })
const shift = sh.data?.id ?? sql(`select s.id from shifts s join users u on u.id=s.cashier_user_id where u.email='ci+sim-retail-${RUN}-kasir2@lakupos.test' and s.status='open'`)[0].id
const tag = Date.now().toString(36).toUpperCase()
let n = 0
const num = () => `TRX-V83${tag}-${++n}`
const checkout = (method, items, extra = {}) => call(ck, 'payments.startCheckout', { transactionId: num(), outletId: outlet, shiftId: shift, method, items, ...extra })

// pick a tracked product with modest stock
const P = sql(`select p.id, p.name, p.price, l.stock from products p join current_stock_levels('${T}') l on l.product_id=p.id
  where p.tenant_id='${T}' and coalesce(p.stock_behavior,'TRACKED')='TRACKED' and l.stock between 5 and 80 order by l.stock limit 1`)[0]
console.log('product', P.name, 'stock', P.stock)

// 1. QRIS pending holds stock
const S0 = stock(P.id)
const q = await checkout('qris', [{ productId: P.id, quantity: 2 }])
check('QRIS checkout accepted', !q.err, q.err)
check('pending QRIS holds stock at once', stock(P.id) === S0 - 2, `${S0} -> ${stock(P.id)}`)
const cashRest = await checkout('cash', [{ productId: P.id, quantity: S0 - 2 }], { amountPaid: Number(P.price) * (S0 - 2) })
check('cash sale of the rest accepted', !cashRest.err, cashRest.err)
const oneMore = await checkout('cash', [{ productId: P.id, quantity: 1 }], { amountPaid: Number(P.price) })
check('selling past held stock refused', /Insufficient stock/.test(oneMore.err ?? ''), oneMore.err)
const ref = 'V83' + tag
const conf = await call(ck, 'payments.confirmCheckout', { paymentId: q.data.paymentId, reference: ref })
check('QRIS confirmed', !conf.err, conf.err)
check('confirm does not take stock again (no negative)', stock(P.id) === 0, `stock ${stock(P.id)}`)
const ds = sql(`select count(*)::int c from stock_movements where reference_id='${q.data.transactionId}'`)[0].c
check('one stock movement for the QRIS sale', ds === 1, `movements ${ds}`)
const conf2 = await call(ck, 'payments.confirmCheckout', { paymentId: q.data.paymentId, reference: 'OTHER' + tag })
check('second confirm with another reference refused', /QRIS_ALREADY_CONFIRMED/.test(conf2.err ?? ''), conf2.err)
const conf3 = await call(ck, 'payments.confirmCheckout', { paymentId: q.data.paymentId, reference: ref.toLowerCase() })
check('second confirm with the same reference is a harmless retry', !conf3.err, conf3.err)

// 2. cancel a pending transfer gives stock back
const P2 = sql(`select p.id, p.price from products p join current_stock_levels('${T}') l on l.product_id=p.id
  where p.tenant_id='${T}' and coalesce(p.stock_behavior,'TRACKED')='TRACKED' and l.stock > 20 order by p.name limit 1`)[0]
const s1 = stock(P2.id)
const tr = await checkout('bank_transfer', [{ productId: P2.id, quantity: 3 }])
check('transfer checkout holds stock', !tr.err && stock(P2.id) === s1 - 3, tr.err ?? `${s1} -> ${stock(P2.id)}`)
const c1 = await call(ck, 'payments.cancelCheckout', { paymentId: tr.data.paymentId, reason: 'Pelanggan batal' })
check('cancelCheckout cancels', c1.data?.cancelled === true, JSON.stringify(c1.data ?? c1.err))
check('cancel gives stock back', stock(P2.id) === s1, `${stock(P2.id)} vs ${s1}`)
const st = sql(`select t.status ts, p.status ps from transactions t join payments p on p.transaction_id=t.id where t.id='${tr.data.transactionId}'`)[0]
check('sale voided and payment cancelled', st.ts === 'voided' && st.ps === 'cancelled', JSON.stringify(st))
const c2 = await call(ck, 'payments.cancelCheckout', { paymentId: tr.data.paymentId })
check('cancel again is harmless', c2.data?.cancelled === false && !c2.err && stock(P2.id) === s1, JSON.stringify(c2.data ?? c2.err))
const cc = await call(ck, 'payments.confirmCheckout', { paymentId: tr.data.paymentId })
check('confirming a cancelled checkout refused', cc.err === 'PAYMENT_CANCELLED', cc.err)
const c3 = await call(ck, 'payments.cancelCheckout', { paymentId: q.data.paymentId })
check('cancel of a paid QRIS says alreadyPaid', c3.data?.alreadyPaid === true && c3.data?.cancelled === false, JSON.stringify(c3.data ?? c3.err))

// 3. expiry gives stock back
const tr2 = await checkout('bank_transfer', [{ productId: P2.id, quantity: 2 }])
exec(`update payments set expired_at = now() - interval '1 minute' where id='${tr2.data.paymentId}'`)
const ex = sql(`select public.pos_expire_checkouts('${T}') n`)[0].n
check('expired checkout ended', ex >= 1 && stock(P2.id) === s1, `ended ${ex}, stock ${stock(P2.id)} vs ${s1}`)

// 4. five QRIS of the same amount at the same moment get five different amounts
const P3 = P2
const qs = await Promise.all([0, 1, 2, 3, 4].map(() => checkout('qris', [{ productId: P3.id, quantity: 1 }])))
const amounts = qs.map((x) => x.data?.qrisAmount)
check('concurrent QRIS amounts all different', new Set(amounts).size === 5 && !qs.some((x) => x.err), amounts.join(','))
for (const x of qs) if (x.data) await call(ck, 'payments.cancelCheckout', { paymentId: x.data.paymentId })
check('stock back after cancelling them', stock(P2.id) === s1, `${stock(P2.id)} vs ${s1}`)

// 5. item refund on a discounted sale in whole rupiah (read-only plan)
const disc = sql(`select t.id, i.id item from transactions t join transaction_items i on i.transaction_id=t.id
  where t.status='completed' and t.subtotal > t.total_amount and t.total_amount > 0 and mod(t.total_amount * 1000 / t.subtotal, 1) <> 0 limit 1`)[0]
if (disc) {
  const plan = sql(`select public.pos_refund_plan('${disc.id}', '[{"itemId":"${disc.item}","quantity":1}]'::jsonb, null) p`)[0].p
  check('item refund on a discounted sale is whole rupiah', Number.isInteger(Number(plan.amount)), `amount ${plan.amount}`)
} else check('item refund on a discounted sale is whole rupiah', false, 'no discounted sale found')

// 6. cash refund with no open shift refused (inside a rolled-back transaction)
const cashSale = sql(`select t.id, t.cashier_id from transactions t where t.tenant_id='${T}' and t.status='completed' and t.payment_method='cash'
  and t.cashier_id not in (select cashier_user_id from shifts where status='open') limit 1`)[0]
let msg = ''
try {
  exec(`begin; select public.pos_refund_sale('${T}','${cashSale.id}', null, 1000, 'uji refund tanpa shift', '${cashSale.cashier_id}', '${cashSale.cashier_id}', null); rollback;`)
} catch (e) { msg = String(e.stderr ?? e.message) }
check('cash refund without an open shift refused', /REFUND_NEEDS_OPEN_SHIFT/.test(msg), msg.split('\n')[0])

// 7. reconcile reports negative stock and nothing about this run
const rec = sql(`select public.reconcile_tenant('${T}') r`)[0].r
check('reconcile flags stock below zero', rec.some((x) => x.check === 'negative_stock'), JSON.stringify(rec.map((x) => x.check)))
check('reconcile: no QRIS amount waiting twice', !rec.some((x) => x.check === 'qris_amount_twice'))

await call(ck, 'shifts.submit', { shiftId: shift, actualCash: Number(sql(`select public.compute_expected_cash('${shift}') e`)[0].e) })
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
