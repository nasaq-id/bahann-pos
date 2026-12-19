// End-of-day latency probe on the same tenant: same load shape as the morning (3 cashiers, sequential each).
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
const BASE = 'http://localhost:3123', DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const RUN = process.env.RUN
const sql = (q) => JSON.parse(execFileSync('psql', [DB, '-At', '-X', '-q', '-c', `select coalesce(json_agg(_r),'[]'::json) from (${q}) _r`], { encoding: 'utf8' }).trim())
const T = sql(`select tenant_id from users where email='ci+sim-retail-${RUN}@lakupos.test'`)[0].tenant_id
const prods = sql(`select p.id, p.price from products p join current_stock_levels('${T}') l on l.product_id=p.id where p.tenant_id='${T}' and l.stock > 100 order by p.name`)
const outlet = sql(`select id from outlets where tenant_id='${T}'`)[0].id
async function call(ck, path, input) {
  const t0 = performance.now()
  const res = await fetch(`${BASE}/api/trpc/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: ck.c }, body: JSON.stringify({ json: input }) })
  for (const c of res.headers.getSetCookie?.() ?? []) ck.c = (ck.c ? ck.c + '; ' : '') + c.split(';')[0]
  const b = await res.json()
  return { ms: Math.round(performance.now() - t0), b, http: res.status }
}
const out = []
const ks = await Promise.all([1, 2, 3].map(async (i) => {
  const ck = { c: '' }
  const l = await call(ck, 'auth.login', { email: `ci+sim-retail-${RUN}-kasir${i}@lakupos.test`, password: 'KasirSim!' + RUN })
  if (l.b.error) throw new Error('login ' + JSON.stringify(l.b.error))
  const s = await call(ck, 'shifts.open', { outletId: outlet, openingCash: 100000 })
  return { i, ck, shift: s.b.result.data.json.id }
}))
let n = 0
await Promise.all(ks.map(async (k) => {
  for (let j = 0; j < 30; j++) {
    const items = [0, 1, 2].map((x) => prods[(j * 3 + x + k.i * 5) % prods.length])
    const total = items.reduce((a, p) => a + Number(p.price), 0)
    const r = await call(k.ck, 'payments.startCheckout', { transactionId: `TRX-PROBE${RUN.toUpperCase()}-${k.i}-${j}`, outletId: outlet, shiftId: k.shift, method: 'cash', amountPaid: total, items: items.map((p) => ({ productId: p.id, quantity: 1 })) })
    const line = { seq: ++n, phase: 'probe-akhir-hari', cashier: 'kasir' + k.i, call: 'payments.startCheckout', ok: !r.b.error, httpStatus: r.http, ms: r.ms, transactionNumber: r.b.result?.data?.json?.transactionNumber, amount: Number(r.b.result?.data?.json?.amount ?? 0), method: 'cash', errorMessage: r.b.error?.json?.message ?? null }
    out.push(line)
    appendFileSync('probe.jsonl', JSON.stringify(line) + '\n')
    console.log(`#P${String(n).padStart(3, '0')} ${line.ok ? 'OK ' : 'ERR'} kasir${k.i} cash ${line.transactionNumber ?? ''} Rp${line.amount.toLocaleString('id-ID')} ${r.ms}ms ${line.errorMessage ?? ''}`)
  }
}))
for (const k of ks) {
  const e = sql(`select public.compute_expected_cash('${k.shift}') e`)[0].e
  const r = await call(k.ck, 'shifts.submit', { shiftId: k.shift, actualCash: Number(e) })
  console.log('close', k.i, e, r.b.result?.data?.json?.status, r.b.result?.data?.json?.cash_difference)
}
const ms = out.filter((x) => x.ok).map((x) => x.ms).sort((a, b) => a - b)
console.log('probe ok', ms.length, 'fail', out.length - ms.length, 'p50', ms[Math.floor(ms.length / 2)], 'p95', ms[Math.floor(ms.length * 0.95)], 'max', ms.at(-1))
console.log('reconcile', JSON.stringify(sql(`select public.reconcile_tenant('${T}') r`)[0].r))
console.log('neg stock', JSON.stringify(sql(`select product_id, stock from current_stock_levels('${T}') where stock<0`)))
