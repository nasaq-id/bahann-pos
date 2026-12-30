# Workshop module: browser E2E suite

Playwright tests for the bengkel flows, run against the workshop test tenant
(`<E2E_EMAIL local>+bengkel-uji@<domain>`, seeded by `scripts/workshop-test-tenant.mjs`).
Every run is also written up in `docs/testing/WORKSHOP_E2E_LOG.md`.

```bash
E2E_EMAIL=you@gmail.com WORKSHOP_TEST_PASSWORD=… pnpm test:e2e:workshop
```

| Variable | Meaning |
|---|---|
| `E2E_EMAIL`, `WORKSHOP_TEST_PASSWORD` | Base email and password of the test account (the password is not in the repo). Without the password the setup renews the session the last run saved in `e2e/.auth/workshop.json` (refresh token valid 30 days) |
| `WORKSHOP_E2E_BASE_URL` | Deployment to test; default `http://localhost:3123`, which starts `next dev` if it is not running (database from `.env.local`) |
| `PLAYWRIGHT_CHROMIUM_PATH` | Optional system Chromium, e.g. `/usr/bin/chromium`, when Playwright's own browser is not installed |
| `WORKSHOP_CASHIER_PASSWORD` | Password of the tenant's test cashier `<local>+bengkel-kasir@<domain>`, which spec 15 creates through the owner on its first run; without it spec 15 is skipped |
| `WORKSHOP_MANAGER_PASSWORD` | Password of the tenant's test store manager `<local>+bengkel-kepala@<domain>`, which spec 17 creates through the owner on its first run; without it spec 17 is skipped |

In CI (job "E2E (workshop)" in `.github/workflows/ci.yml`) the suite runs on a throwaway database instead: the
local Supabase stack (`supabase start`, `supabase/config.toml`), filled by `scripts/ci-db.sh` with production's
schema as of migration 082 (`supabase/ci/schema.sql`, no rows), the reference rows (`supabase/ci/reference-data.sql`)
and every later migration; `scripts/ci-e2e.sh` then starts `next dev` on it, creates the test tenant with
`scripts/workshop-test-tenant.mjs` (`SUPABASE_PROJECT_REF=local`) and runs the suite with passwords made up for the
run. The same on a laptop: a checkout without `.env.local` (the script refuses to run next to it), then
`supabase start && scripts/ci-db.sh && scripts/ci-e2e.sh` (`supabase db reset --local` before a rerun).

The global setup logs in once (login is rate-limited), refuses any account that is not a
`+bengkel-uji@` one, checks the workshop module is on, and opens a cashier shift if none is open.

| Spec | Flow |
|---|---|
| `01-walk-in` | New plate, walk-in customer, agreed labour price, spark plugs ×2, Rp150.000 cash for Rp110.000; receipt dialog shows paid amount and change; paid total, agreed price and stock deduction checked through the API |
| `02-open-note-guard` | A plate with an unpaid note cannot get a second one; jump to it and cancel it with a reason |
| `03-member-stamps` | Member plate `B1234UJI`: a paid visit adds a stamp; a full card issues a voucher |
| `04-voucher` | A manually issued free-service voucher removes the labour from the bill and is used up |
| `05-labels` | Select products, print A4 labels (print call intercepted), custom sheet with decimal commas and the "does not fit" guard |
| `06-bulk-barcodes` | "Buat barcode kosong" gives a temporary part a barcode and leaves a temporary service without one; both are deleted afterwards |
| `07-offline` | Internet off: open a note, add items, cash payment and receipt on the station; back online it syncs (paid total, receipt number = transaction number, stock) |
| `08-offline-push` | API: a replayed push batch changes nothing twice; a refused operation stays refused |
| `09-offline-reload` | Service worker on: reload while offline (note and list) keeps the unsent note; it syncs afterwards |
| `10-pos-offline` | Quick cashier: an offline sale is kept in IndexedDB and reaches the server when back online |
| `11-catalog-import` | Shop-style Excel (title rows, own column names, 940 rows + 4 broken): preview, import with initial stock, re-import to skip and to update; products deleted afterwards |
| `12-manual-discount` | Service note: a lowered part price and Rp5.000 off the note need reasons ("Other" needs a note), the receipt shows the normal price, the sale and the Laporan "Diskon Manual" section record both. Quick cashier: lowered price and 10% off with reasons, server refuses a missing note or a too-large discount, then void: the reason is required from the requester, the approval takes only the PIN (set to the tenant's documented PIN), stock comes back |
| `13-quick-member` | Quick cashier: a member picked for a sale is kept on it, and a labour line earns the stamp |
| `14-sidebar-links` | Owner: every sidebar link and every tab of the pages it opens (Stok, Laporan Penjualan) answers HTTP 200 with no not-found page, script error or refused tRPC call; removed menus are gone; old addresses (`/payments`, `/pos/history`, `/pos/revenue`, `/warehouse/reports`) land on their new pages |
| `15-cashier-access` | Cashier in their own browser: the sidebar and top bar offer only counter pages, each opens without a refused call; the dashboard, reports, promotions, outlets, settings and stock recording send them back to Kasir; the server refuses the store's figures (stats, overview, trend, export, summary), reorder settings and plan payments, hides cost prices, caps best sellers at 10, and returns only their own shifts and their outlets' stock |
| `16-shift-modal` | Test cashier: `/eod` opens the Shift modal on Kasir; no button to change the store's amounts; open with the 50rb amount (Rp50.000), blind count (no expected amount shown), close with Rp45.000 → difference -Rp5.000 shown after closing, shift ended; the owner sees it waiting to be checked, the cashier can open the next shift at once (076/077), and the owner marks it checked |
| `17-manager-access` | Store manager in their own browser: sidebar has the dashboard, reports, products, promotions, transactions and audit log but no store settings or outlets (those send them back to the dashboard, no settings gear); the server lets them read reports and cost prices, request and approve voids and refunds, create, update and delete a product, mark a cashier's short shift count checked, and add an opening amount from the shift modal (75rb, then the old amounts are put back); it refuses users, the setup guide, outlets and payment settings |
| `18-service-reminders` | A new customer with a WhatsApp number and a motor whose paid note is moved 70 days back (Supabase CLI, test tenant only) shows on Member → Pengingat Servis 10 days late, with its last work and a wa.me link carrying the filled message; the top-bar count includes it; sending marks it and it leaves the list; the customer's page turns reminders off and on |
| `19-receipt-whatsapp` | Quick cashier sale to a new member without a number: the receipt shows Kirim WA next to Print; the send dialog asks for the number and offers to keep it (checked); Buka WhatsApp opens wa.me/62… with the receipt (a stand-in page, WhatsApp is not opened); the receipt stays open; the number is saved on the customer as 08… |
| `20-product-barcode-scan` | Owner: Tambah produk, cursor in the name field, a scan typed at scanner speed + Enter: the code lands in the barcode field, the name keeps its text, the form stays open ("Terisi dari scanner"); typed by hand in the barcode field, Enter stays there; saved with that barcode (product deleted afterwards) |
| `24-counter-stock-fill` | A product never counted is refused at checkout until filled in; `stock.fillAtCounter` gives 0 → 2, is refused once there is stock and for 1000 units, an offline fill sent twice counts once, and both fills show in the stock history (`counter_fill`) and the owner's notices. Quick cashier: an empty product still listed opens "Isi stok dulu" online (filled 4) and offline (filled 2, sold 1, synced: stock 1). A service without a price is refused, then sold at Rp35.000 once priced. Service note: an empty part filled in online (3, note takes 1 → 2) and offline (outbox fill sent before the payment → 2). Products made here stay (`E2E-FILL-…`) |
| `25-price-history` | A selling price or cost already set is refused without a reason (`PRICE_REASON_REQUIRED`), saved unchanged without one, and with one lands in `product_price_history` and the owner's notices (old → new, reason); a service's first price needs none. An Excel import that changes one of two prices is one notice ("Import Excel", 1 product). Product form: the reason field shows only once the price changes, an empty one is asked for under the field, and the notice shows once on Tembusan Kasir. Products made here stay (`E2E-PRICE-…`) |
| `26-stock-opname` | API: one open count per outlet (`OPNAME_ALREADY_OPEN`), an empty one cannot be posted; counted 10 → 8, a product sold after it was counted stays sold (4 counted, 1 sold, ends at 3), a never-counted product gets 6, a product counted then taken out of the count keeps 5; posted once (`OPNAME_NOT_OPEN` for a second post, a later count or a cancel); the change shows in the stock history as `opname`. Screen: the store manager starts a count, a scanned code + Enter focuses that product's field, 2 → 5 shows +3, Selesai posts it; a cashier is refused by the API and sent to the counter from the page. Not taken twice (migration 090): a part on an open service note (10 on the books, 1 on the note, 9 counted) posts 10 and ends at 9 once the note is paid; an offline sale made before the count and sent after it ends at 9, not 8. A note waiting for its transfer has taken its stock (10 → 9), the count adds nothing back (migration 091) and it stays 9 once the transfer is confirmed; a transfer cancelled after the count gives its unit back (10 posted, still owed by the note) and the note paid in cash ends at 9. The test store gets a transfer account for these. Products made here stay (`E2E-OPNAME-…`) |

The tests change real data on that tenant: each run adds paid notes, one or two new plates
(`E2E…`), stamps and stock movements. Parts run down over time (about 5 spark plugs and 2 oil per
run); when a test stops with "top it up", record new stock for the test tenant.
