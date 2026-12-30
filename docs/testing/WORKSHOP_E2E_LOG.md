# Workshop module: end-to-end test log

Every end-to-end run of the workshop (bengkel) module is recorded here: environment, steps, expected and
actual results, evidence, and the bugs it found. Newest run first. Design: [../BENGKEL_MODULE.md](../BENGKEL_MODULE.md).

## Environments

| Name | What it is | Used for |
|---|---|---|
| **Prod copy (Postgres)** | Production restored into a throwaway `postgres:17` container with `deployment/backup/` | Migrations and SQL functions, before applying them to production |
| **Prod copy (PostgREST)** | The same, plus `public.ecr.aws/supabase/postgrest:v14.18`, a `/rest/v1` path proxy and a service-role JWT | `SupabaseWorkshopRepository.integration.test.ts` (opt-in, `WORKSHOP_IT=1`, localhost only) |
| **Local app → production DB** | `next dev -p 3123` on the laptop, `.env.local` pointing at the production Supabase project | UI and payment flows in Chrome |

Test tenant on production: `agdscid+bengkel-uji@gmail.com`, store "Uji Bengkel (test)", HYBRID, plan `custom`,
workshop module on. Seeded and re-seedable with `scripts/workshop-test-tenant.mjs`. The password is not stored in
the repo. Approval PIN for voids on this tenant: `4321`. It has a dummy bank-transfer method ("BANK UJI").

Known dev-environment gotcha: the PWA service worker (`public/sw.js`, cache-first on `/_next/static/`) serves
stale CSS and JS under `next dev`. Unregister it and clear caches in the test browser before testing UI changes.

---

## 2026-12-31 · Stock opname and a note waiting for its transfer (migration 091), local

**Found by** the same agent's re-check (code reading): a note paid by QRIS / transfer / e-wallet stays open until the
money is confirmed, but its checkout has taken the stock already (083, `stock_reserved`); 090 added every unit on open
notes back. New API test in `26-stock-opname.spec.ts`, before the fix: 10 on the books, transfer checkout started (9),
shelf counted 9: the count screen said 1 on notes (test failed there), and posting the leftover count by hand gave
**10**.

**Fix**: `opname_owed_by_notes(tenant, outlet, product?)` = open notes' units less the units of their checkouts waiting
with the stock taken; the count's trigger stamps it and `stockOpname.get` shows it. After: on notes 0, posted 9,
transfer confirmed 9. Spec 26: 4/4; specs 01, 08, 24: passed; Jest 473 passed.

**Also seen**: `21-offline-stock` fails locally (the spark plug tile does not read "Habis" after the two offline
sales), also on 2446cef without this change; it passed on CI's fresh database in the last two runs.

**Follow-up, same day.** Production checked read-only: `091` in `_migrations`, `opname_owed_by_notes` executable by the
service role only, the count trigger calls it, and the REST call the count screen makes answers 200. Added the case
the re-check named but no test covered: transfer started (9), shelf counted 9, transfer cancelled before posting
(back to 10), posted 10 (the note still owes it), note paid in cash: 9. Spec 26: 5/5.

`21-offline-stock` locally: not a bug. The cashier grid lists sold-out products last, 60 a page; the local test store
has 181 products, so once the two spark plugs are sold the tile moves to the last page and the test cannot see it (CI's
store has fewer than 60). The spec now searches for the spark plug first, and again after its reload: 3/3 locally,
with specs 10, 24, 26: 12/12.

## 2026-12-30 · Cashier audit leftovers: quick cash, scan beep, shift left open, local

From the same audit, each checked in the code first; all three were real.

- **Quick cash** stopped at 200rb (`CashPaymentDisplay`, fixed 20rb/50rb/100rb/200rb, greyed out below the total), so a
  workshop bill of Rp325.000 only had "Uang Pas". Now `cashSuggestions` (`src/lib/payment/cashSuggestions.ts`) offers the
  total rounded up to the notes (325rb → 330rb, 340rb, 350rb, 400rb), at most five times the bill. Unit tests; specs 01,
  10, 12, 13, 19 (cash payments) passed, 7/7.
- **Scan sound**: none anywhere. `scanFeedback` (`src/lib/scanFeedback.ts`, Web Audio, no file) beeps once for a known
  code and twice low for an unknown one, with a short vibration on phones: quick cashier, service note, stock opname.
- **Shift left open**: nothing warned. `shiftOpenDays` (`src/domain/shift/staleShift.ts`, store days in WIB) puts a
  warning in the shift modal and an amber "!" with the label "belum ditutup sejak n hari lalu" on the top-bar button.
  Checked on the local test owner, whose shift opened 24 Dec: "Shift ini dibuka sejak 24 Des, 20.42 (6 hari lalu)…".
  The local dev service worker kept serving an old chunk until it was unregistered.
- **CI run 52783062243** (commit 2231460): every job green but E2E, where `24-counter-stock-fill` "quick cashier: an
  empty product…" timed out on a blank spinner. The trace shows the test cut the connection 1.8 s after `page.reload()`,
  before `businessProfile.getMyProfile` answered, and the layout waits for that profile. A race in the test, not in the
  change: it now waits for the counter's search field before going offline (the other offline specs already wait for the
  page). Locally afterwards 8 of 9 runs passed; the one failure came in the first batch right after a cold dev-server
  start, on a `toContainText`, and its report was overwritten before it was read.

## 2026-12-30 · Stock opname takes nothing twice (migration 090), local

**Found by** an audit by another agent (code reading, not run): goods that left the shelf before it was counted were
taken off twice. Checked here before fixing, with a new API test in `26-stock-opname.spec.ts` on the local database:

| Case | Expected | Before (089) |
|---|---|---|
| 10 on the books, 1 part on an open service note, shelf counted 9, posted, note paid | 9 | posted 9, paid **8** |
| 10 on the books, 1 sold offline a minute before the count, sale sent after counting 9, posted | 9 | **8** |

**Fix** (`090_opname_pending_stock.sql`): the line keeps `reserved_at_count` (open-note units of the product at the
outlet, stamped with the count) and posting sets `counted + reserved_at_count + moved since`; a sale movement after the
count whose sale was made at or before it is left out, unless the part was on that sale's note at the count. The count
screen shows "+n di nota servis terbuka" under the app's stock and counts it in the difference, and warns when a device
at the outlet still holds unsent offline work. A sale still on a device when the count is posted cannot be seen: the
warning asks to send it first.

**After**: both cases end at 9 (the note part posts 10, then 9 once paid). Specs 26, 01, 08, 24: 10/10 passed. Jest 466
passed. Screen checked with a note holding 2 spark plugs (app 2, counted 0, difference 0) and the warning for 2 devices.

## 2026-12-30 · Stock opname (migration 089), local

**Environment.** Local Supabase stack (production's schema + migrations to 089), `next dev` on :3123 pointed at it,
the workshop test tenant (`ci+bengkel-uji@lakupos.test`, store manager `ci+bengkel-kepala@…`, cashier
`ci+bengkel-kasir@…`). Chrome over CDP for the screen, then Playwright.

**SQL, in a rolled-back transaction.** P1 10 in stock counted 8, then 2 went out after the count → posted 6 (the later
sale stays); P2 5 counted 5 → no movement; P3 never counted, counted 4 → first row 0 → 4. A second open count at the
outlet: unique index `stock_opnames_one_open`. Second post, editing a posted line, deleting a posted count: `OPNAME_NOT_OPEN`.

**Screen, as the store manager.** Stok → Stock Opname; started with a note; 65 products listed with the app's stock.
Typing a code (`BUSI-NGK-C7`) + Enter focused that product's field (scanner flow); counted Busi 2 → 5, E2E-FILL-API-
MY63BOXC 3 → 3, E2E-FILL-API-MY63GFLZ 3 → 1, E2E-PRICE-MY64FCS3 never counted → 7. Then a cash sale of 1 MY63BOXC
(`E2E-OPNAME-1798629416285`). Selesai: "4 barang dihitung, 3 disesuaikan", +10 / −2; MY63BOXC ended at 2 with
"1 terjual/keluar setelah dihitung". Stock history shows three `opname` movements ("Stock opname: Uji lokal akhir
bulan"); `reconcile_tenant` reports only an older negative stock of another product (26 Dec). Excel export:
`stock-opname-2026-12-30.xlsx`. Through the API: second post / later count / cancel → `OPNAME_NOT_OPEN`, a second
open count → `OPNAME_ALREADY_OPEN`, posting an empty count → `OPNAME_EMPTY`. The cashier: `stockOpname.*` refused
(`inventory.opname`), the page sends them to `/pos/sales`.

**Found and fixed before commit.** The count field is drawn twice (table and phone card) with the same id, so on a
phone the scanned code would focus the hidden one: the field now carries `data-count-for` and the visible one takes
the focus. Counted times are stamped by the database clock (the one stock movements use), not the app server's.

**Spec 26** (`26-stock-opname`): 2/2 passed. Specs 15, 17, 24: 7/7. Jest 460 passed; typecheck, lint, format clean.

**CI after the push (run 52740068355, commit 663542e): E2E (workshop) failed** on spec 26's screen test, the other 34
passed. The trace showed the count field found but never focused ("inactive"): on the CI runner the code was typed
and Enter pressed before the count screen's product list had loaded, so the scan matched nothing and was dropped. The
same can happen at the counter (a scan right after the screen opens). Fixed: Enter waits for the product list (the
request already in flight) and then focuses the field, retrying a few frames until its row is drawn. The spec now
holds the product list back 2 s so the scan always comes first: with the old page it fails as in CI, with the fix it
passes (3 runs).

## 2026-12-30 · Every payment method on production, through the cashier screen

**Environment.** Production (https://lakupos.vercel.app), Chrome driven over CDP (chrome-devtools MCP, visible tab),
a new throwaway store "Uji Pembayaran Produksi (test)" registered through the app (`ci+bayar-prod-…@lakupos.test`,
RETAIL, plan free, email verified with its own link). Set up through the API: one tracked item "Barang Uji Bayar"
Rp12.000 with 50 in stock, bank "BANK UJI", e-wallet 081200000000, a made-up static QRIS (tag 26 `ID.UJI.LAKUPOS`,
valid CRC), all six methods switched on, a shift opened with Rp100.000. The database was only read.

| # | Flow (Kasir → Bayar) | Expected | Result |
|---|---|---|---|
| P1 | Tunai, 20rb handed over | receipt TUNAI, change 8.000, stock −1 | ✅ TRX-MY9Y3U9E-8B5X6, 50 → 49, shift cash +12.000 |
| P2 | Kartu Debit, approval code 123456 | receipt KARTU DEBIT, stock −1 | ✅ TRX-MY9Y4YA4-OZM2L, 1,8 s |
| P3 | Kartu Kredit, no code | receipt KARTU KREDIT, stock −1 | ✅ TRX-MY9Y53JN-ZURZB, 1,8 s |
| P4 | Transfer: account shown, "Dana masuk, konfirmasi" | stock held while waiting, then paid | ✅ TRX-MY9Y57FM-AXSJB, BANK UJI shown, held 47 → 46 before confirming |
| P5 | E-Wallet: number shown, confirm | the store's number, stock held, paid | ⚠️ TRX-MY9Y5E0I-YLCAY paid and stock right, **but the first screen showed the support WhatsApp number** (see below) |
| P6 | QRIS: QR with the amount, confirm locked until a reference is typed | paid with the reference | ✅ TRX-MY9Y5IWQ-6P9A6, reference UJIY5K44, unique code 0 |
| P7 | QRIS opened then Batal | stock back, sale not counted, cart kept | ✅ TRX-MY9Y5NYZ-QZSEY voided, 44 → 43 → 44, cart still 1 item |
| P8 | E-Wallet opened again then Batal | the store's number; stock back | ✅ TRX-MY9Y5PFL-H07QM, 081200000000 shown, stock back |
| P9 | Production DB after the run | 6 completed + 2 voided, every payment with its own method, stock chain unbroken | ✅ payments: cash, debit_card, credit_card, bank_transfer, ewallet_manual, qris_static paid; 2 cancelled; 11 movements 50 → 44; daily sales 6 / Rp72.000 |

Found and fixed (this commit):
- `EWalletDisplay` showed `settings?.ewallet.phone || NEXT_PUBLIC_SUPPORT_WA`: until `payments.getSettings` had loaded
  (first e-wallet payment after the page opens) the screen told the customer to send money to Laku POS's support
  number, and kept it if the query failed. Now the number comes with the checkout's answer
  (`displayDetails.phone`, as the bank account does), the settings are only a second source, and without a store
  number the screen says so and the confirm button stays off; the support number is never shown
  (`src/components/payment/__tests__/EWalletDisplay.test.tsx`).
- A QRIS sale is stored with `transactions.payment_method = 'ewallet'` (and a debit or credit card as `card`), so
  Transaksi listed QRIS as "E-wallet" and the dashboard's payment methods merged QRIS into e-wallet and both cards
  into "Kartu". `saleMethod` (`src/domain/sales/saleMethod.ts`) names the method from the sale's payment row
  (`qris_static` → qris, `debit_card` / `credit_card` → debit / credit, the paid payment first): the transactions list
  and its export and the reprinted receipt through `methodDetailBySale`, the dashboard through an embed
  `payments(status, method:payment_methods(code))` (one foreign key between the tables; checked read-only on
  production). Older sales show right too; nothing stored changes.
- A headless Playwright version of these flows (`e2e/payments-prod/`, not committed) failed on its own selectors
  (dialog name), not on the app; the run above replaced it.

---

## 2026-12-28 · Price history with reasons, an offline fill applied once, notices shown once

**Environment:** local Supabase (Docker) with migrations 087 and 088, `next dev -p 3123` in the E2E worktree,
`playwright.workshop.config.ts --workers=1`.

**What changed:** `product_price_history` (087) is written by a trigger on `products` in the same transaction as the
price or cost change (who, the real person behind an impersonation, why, from where, old and new; append-only).
The product form asks for a reason when an amount already set changes; an Excel import records each product under
one import id; the owner's notices list both. 088 keys an offline stock fill on its id (F12 in
`docs/ACID_AUDIT_REPORT.md`).

**Checks in SQL (local):** a price change through the helper columns wrote one row (`product_form`, reason, +1000)
and left the helper columns empty; a name-only update wrote none; an UPDATE of the history was refused
(`append-only`); `price_change_notices` gave one line per form change and one per import (3 products);
`stock_record_movement` with the same fill id twice returned `3 → 7` both times and kept one movement; a fill id on
a `receive` was refused (`INVALID_STOCK_CHANGE`).

**Spec 25** (`25-price-history`): 3/3 passed. Spec 23, 24 and 08 rerun: passed.

**Bugs found:**
- CI on 59522d8 (release of 086): spec 23 "counter" failed: the dialog showed `2106490`, the last 7 of 13 digits.
  `keyboard.type` waits for the page between keys; on a busy runner the wait passed the wedge's 50 ms gap. A real
  scanner's keys carry the time they were pressed, so the counter is not affected. The spec now sends a blurred
  scan as one burst of key events (1f1b051).
- Tembusan Kasir showed every notice twice: the older-page query without `before` shares the first page's cache key,
  so the first page was appended again (since 070). Fixed in 48df2dd; spec 25 checks the line shows once.
- The edit dialog's save button is "Simpan perubahan" (`products.form.update`), not `products.form.save`.

## 2026-12-26 · Offline sales: the offline flag alone no longer lifts the stock check

Why: found while checking the 24 Dec cashier fixes: `transactions.create` with `offline: true` skipped the stock
check, and that flag comes from the client, so an app that was online could sell past the stock.

Environment: local Supabase and `next dev -p 3123` in the e2e worktree, store "Uji Bengkel (test)", its open
shift; two items made for the run (UJI OFFLINE ABUSE with 1 in stock, UJI OFFLINE RACE with 5, of which the store
manager then took 4 out). Calls through `transactions.create` as the shift's cashier; throwaway spec, not committed.

- **Claimed offline, never had the stock:** 2 x ABUSE (1 in stock all along) refused, "Insufficient stock … 1
  available, 2 requested"; stock still 1.
- **Real offline race:** 3 x RACE (5 when seen, someone else took 4, 1 left) accepted: sale `UXO-race-…`,
  completed, stock -2 (the gap logged as before).
- **Past what the cashier could have seen:** another 3 x RACE by the same cashier refused ("-2 available, 3
  requested"); 5 seen less 3 they sold = 2.
- Existing offline specs `07-offline`, `08-offline-push`, `09-offline-reload`, `10-pos-offline`, `21-offline-stock`
  and `01-walk-in`: 6 passed.
- Checks: lint (0 errors), format, `tsc --noEmit`, jest 433 passed / 2 skipped (new: `offlineStock.test.ts`, five
  cases in `CreateTransactionUseCase.test.ts`), build: all passed.

## 2026-12-24 · Quick cashier: search by words, the stock limit on +, Kosongkan with undo, the side panel's cart and Bayar

Why: an audit of the cashier screen on lakupos.vercel.app (Windows 11, Chrome, 1440x900, USB scanner) found five
problems; branch `fix/kasir-ux`, one commit each.

Environment: local Supabase and `next dev -p 3123` in the e2e worktree, store "Uji Bengkel (test)" with 22 extra
tracked items for the run (long workshop names, AKI DRYPLUS 7S 7AH with stock 1 and 7V 7AH; removed afterwards);
Playwright chromium, one worker. Throwaway specs, not committed.

- **Search:** "kampas beat" finds KAMPAS REM BLK BEAT/VARIO KZL AHM, "7ah dryplus" finds both batteries, "kampas mio
  xyz" nothing (before: whole-text match only). Same function on the service note editor.
- **Stock limit:** AKI 7S (1 left, 1 in the cart): + in the side panel and in the cart drawer both keep it at 1 and
  show "Stok AKI DRYPLUS 7S 7AH tinggal 1, tidak bisa ditambah lagi." (in the drawer too); + on an item with stock
  goes up; - always works. Before: + took it to 2.
- **Server, over the stock:** a cart forced to 2 x AKI 7S through localStorage and paid in cash was refused by the
  server ("Stok "AKI DRYPLUS 7S 7AH" tidak cukup: sisa 1, diminta 2."); no sale written, stock still 1. Online sales are
  checked (`INSUFFICIENT_STOCK`); only a sale sent with `offline: true` may go below zero (by design, 066), and that
  flag comes from the client.
- **Kosongkan:** "Keranjang dikosongkan" with "Urungkan"; the undo put back the three lines exactly (the stored cart
  equal to the one before, including a price changed by hand with its reason and note); gone once the next item was
  added, and by itself after 8 s.
- **Side panel, Bayar on screen:** 1, 5, 10 and 20 lines at 1440x820, 1366x650, 1280x712 and 1024x768 (inner size):
  Bayar fully visible in 16 of 16 (before: 4 of 16). The two batteries now read in full.
- **Panel moving up after the payment dialog closes:** not reproduced locally before the fix (Esc, the dialog's
  first button, after picking Tunai; no element scrolled). The likely causes were closed off (see the commit).
- Checks: lint (0 errors), format, `tsc --noEmit`, jest 424 passed / 2 skipped, build: all passed.

## 2026-12-23 · Superadmin impersonation: by role (owner, store manager, cashier) and an expired session

Why: the platform operator helps a store without asking for its people's passwords, so the screen must be the
person's own, and an impersonation that runs out must never leave the store's screen over the operator's account.

Environment: local Supabase and `next dev -p 3123` in the e2e worktree (throwaway store "Uji Bengkel (test)" with
a store manager and a cashier created by its admin through `users.create`); Playwright chromium, one worker.

- **Before (bug, 23 Dec audit):** with `expires_at` forced into the past, the banner went, the sidebar still showed
  the store and its admin, and `/products` showed the operator's own empty store ("Belum ada produk"); writes would
  have gone to the operator's own account.
- **By role:** for each of the owner, the store manager and the cashier, a real sign-in and the impersonation were
  compared: landing page, sidebar links, `/settings/business` (where a manager and a cashier are sent away), and
  the server answer to `users.list`, `businessProfile.setupGuide`, `dashboard.getOverview`,
  `transactions.myActions`, `products.myActions`. All identical for all three (cashier: 403 on the first three;
  manager: 403 on `users.list` and the setup guide, 200 on the dashboard; owner: 200). `auth.revokeAllSessions` is
  refused while impersonating (403) for every role. The banner names the role ("sebagai Kasir · Kasir Uji").
- **Expired session:** after forcing `expires_at` into the past, `products.getAll` and
  `businessProfile.setDisplayName` both answered 412 `IMPERSONATION_ENDED`; the screen left the store by itself
  (30 s on an open page, under 1 s on the next page opened), restored the operator's own identity, and the tenant
  list showed "Sesi impersonate sudah berakhir"; the store's display name was unchanged; the platform panel worked.
- Unit tests: `src/server/lib/__tests__/impersonationScope.test.ts` (an admin session holds the store, a manager
  or cashier session only that person's grants and outlets) and
  `src/use-cases/platform/__tests__/StartImpersonationUseCase.test.ts`.

## 2026-12-21 · Barcodes put on items by scanning: Pasang Barcode, and the counter learns unknown codes

Why: the client's 1,408 items came in from the spreadsheet with no barcodes; the shop has a USB laser scanner.

- **Pasang Barcode** (`/products/barcodes`, from the products page): one item is ready, a scan puts its code on it
  (`products.assignBarcode`) and the next item without a code becomes ready; the last scan can be undone
  (`products.clearBarcode`, which needs the code expected); a code another item has is refused with that item's
  name; replacing or removing a code needs `product.manage`, giving an item without one does not. "Buat barcode
  kosong" moved here, behind a confirmation. Every change is an audit entry with the old and new code.
- **Counter**: on the quick cashier and the service note station, an unknown scan opens "Barcode belum dikenal"
  while online; the item picked gets the code and goes in the cart / on the note (the station's cached catalogue
  learns it too, so the next scan works offline).
- The scanner hook also ends a scan on Tab (some scanners ship set to Tab instead of Enter).

Local run (worktree, local Supabase): new spec `23-barcode-assign` (two tests: the page with undo and a refused
code; the counter dialog on the quick cashier and a service note, and a cashier refused a replacement) passed;
full workshop suite **25/25 passed** (5.2 min); Jest 402 passed; tsc, lint (0 errors) and format clean.
Spec 06 now makes the store codes from the Pasang Barcode page.

Also: the Bengkel Klien try-out store's logo set to the shop's mascot (square crop of the owner's logo) through
`businessProfile.uploadLogo` as the owner; shown on the klien.example login page. Revised the same day at the
owner's request: yellow background instead of black, and the login page no longer puts a white frame around a
store's logo (only this store had one).

## 2026-12-21 · Try-out store cleared of test data; a styled Excel writer; the activity log

- Bengkel Klien (Uji Coba) held 1,423 products while the shop expects about 900. Breakdown: 893 from the Inventory
  file (BRG codes), 515 from the BARANG BENGKEL file (the "Konfirmasi" sheet, all marked still sold by the shop) and
  15 sample items from the store's setup. A name check found the BARANG BENGKEL list overlaps the Inventory list
  under other spellings (5 identical once spacing and punctuation are ignored, 27 sharing 80% of their words); left
  for the shop to confirm.
- Removed in one transaction (backup of every row kept outside the repo): the 15 sample products with their 18
  stock rows and 13 movements, 15 test sales with their items, payments, confirmations and history, 1 shift, 3
  service notes, 2 sample customers, 4 motors, 2 mechanics, 10 daily-sales rows and 146 device reports. None of the
  shop's products had ever been sold in a test sale. After: 1,408 products, 691 stock rows totalling 2,839 (1,675 +
  1,164 from the two imports), `reconcile_tenant` empty. The owner's password was reset at the user's request.
- Excel exports: ExcelJS instead of SheetJS's free build, which cannot write styles or images. Every export gets
  the letterhead and the grid; the export call is recorded in the audit log.
- Activity log: every mutation by a signed-in user is recorded (see CLAUDE.md, Audit logging).

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Unit (Jest) | activity entries (secrets hidden, lists shortened, action names, own entry skips, refusals, heartbeats); exporter tests read the ExcelJS file back | as specified | ✅ 402 passed |
| S2 | Local E2E, full workshop suite | all flows with the middleware in place | pass | ✅ 22/23 on the second run, the 23rd (01) failed to launch Chrome in 180 s and passed alone; the first run was cut by the Mac sleeping |
| S3 | Local DB after specs 01, 11, 16 | activity entries for calls without their own entry | `shifts.open`, `shifts.submit`, `shifts.approve`, `stock.record`, `workshop.vehicles.save` present, input readable, no password stored | ✅ |
| S4 | Excel, the try-out store's 1,423 products (before the clean-up) | letterhead, logo, grid, headings clear of the filter buttons | as specified | ✅ after two fixes (headings covered by the filter button; a missing font fell back to serif, family 2 set) |

---

## 2026-12-21 · The rest of the client's catalogue imported into the try-out store

- The shop sent back "Lengkapi-Data-Barang-Mr-Bengkel" (the 2 Dec "Perlu Dilengkapi" 324 + "Konfirmasi" 524 sheets).
  Compared with the file we sent: prices, costs and stock filled in, 15 names corrected per sheet, all 524
  "Konfirmasi" items marked still sold by the shop (the column was empty when sent), 3 items marked no longer sold.
- Held back and asked over WhatsApp (14 rows): 4 still without a price (BEARING 6204 ASPIRA, KAMPAS REM BLK MIO 5MX
  DAYTONA, VBELT ONLY KZR JANGEBY, SHOCKBREKER LEXI YGP), 8 with cost above price, and BEARING 6001 YGP in both
  sheets with different prices.
- The other 831 rows went into the template columns (Jenis = Barang) and through the same `parseCatalog` and
  `importCatalog` the products page uses, run as the store owner with service credentials (no audit-log entry for
  this import), existing items skipped, opening stock at the store's outlet.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local parse of the built file | `parseCatalog` | 831 rows, no errors or warnings, no duplicate names | ✅ 831 / 0 / 0 |
| S2 | Production DB, try-out store (read) | SKUs and names against the 592 products already there | no clash | ✅ 0 SKU, 0 name |
| S3 | Production DB, try-out store | `importCatalog` in two batches (500 + 331) | 831 new, 0 failed, 338 stocked | ✅ 831 / 0 updated / 0 skipped / 0 failed / 338 stocked |
| S4 | Production DB | products, stock rows and movements against the file | 1,423 products; 338 stock rows and movements totalling 1,164; each row's name, SKU, category, price, cost and stock as in the file | ✅ 1,423; 338 / 1,164; 831 checked, 0 mismatches |

---

## 2026-12-20 · 200 sales on production, two bug hunts, fixes and migration 084

**Environment.** Production (https://lakupos.vercel.app) on a dedicated trial store, "Bengkel Uji Produksi (test 200)"
(tenant `64e5f363-8a7e-4199-8cbf-2bd9c9b0243b`, `trial_store = true`, plan custom, WhatsApp off, dummy phone
numbers, accounts `ci+bengkel-prod-p1220…@lakupos.test`). Writes only through the API and the screens; the database
was only read. Evidence (scripts, per-sale logs, screenshots) stays in the session scratchpad; the store keeps its
data as evidence and can be reset from the superadmin panel.

**200-sale run (06:46–07:11 UTC).** Two agents at once: 123 API sales (cashiers 1–2: service notes, counter sales,
two bursts of 10 at once, double tap, timeout + retry, abandoned QRIS, void with PIN, item refund, Aki shortage,
shift closes) and 81 screen sales in headless Chrome (cashier 3, 18 offline, reloads, dropped connection while
paying, double click, closed tab). Result: exactly 200 completed sales (Rp21.477.000) + 6 voided, 0 5xx, none
doubled or lost; stock of all 10 tracked parts = opening − sold + restocked refunds; `reconcile_tenant` empty.
startCheckout p50 0,75 s / p95 2,2 s (outside bursts p95 1,3 s); Bayar → receipt on screen ≈2 s quick sale,
≈4 s note, 0,2 s offline.
- Found: a note payment retried after its answer was lost was refused (`SERVICE_ORDER_NOT_OPEN`) although recorded
  (no receipt for the cashier); 4 quick sales made offline after an offline reload had no shift (drawer +Rp210.000);
  the notes page claimed "all sent" for ~5 s after an offline reload; double click on Bayar closed the dialog; the
  cash tile read "Cash". Fixed in `3680f46`, re-checked on production (3/3 note retries replayed, offline sale
  attached to the shift; on screen a–e all pass).

**Bug hunt (07:46–08:34 UTC).** API edge cases/races (427 calls) and the cashier screens (26 sales). Tenant isolation
held (every probe at another trial tenant's ids refused, its rows unchanged).
- Critical: a part or discount added to a note while it was being paid was saved on the paid note but never charged
  nor taken from stock; `transactions.create` let a cashier book cash into another cashier's shift or none.
- High: a "pending" sale through `transactions.create` held stock forever and could change a closed drawer; goods
  could not be received for a product below zero; one tap on a card tile recorded the sale as paid.
- Medium/low: fractional rupiah accepted; 500s on bad input; cashiers received revenue and cost prices; a wrong
  PIN counted twice (401 → refresh → resend); receipts printed the cashier's phone/email as the store's contact;
  pending void/refund not shown on the row; cashiers shown approve buttons; no search by number or reprint;
  promo not re-checked after cart changes; silent voucher; logout after 30 min closed; two tabs renewing the
  session logged the user out everywhere; English words; phone layout.
- Fixed in `d8ed8f4` (084 + server), `975611f` (screens, sessions), see their messages. Accepted: an offline-flagged
  sale skips the stock check (offline by design, shows in reconcile), access token valid ≤15 min after logout.

**Payment switches** (`c5c289f`): owner and superadmin turn each payment method on or off; only ready methods can be
on. Checked locally against the API: QRIS/transfer/e-wallet locked until set up, cash cannot be turned off, debit
off removes it from the cashier and leaves the platform template untouched, every change audited. The CI reference
data now carries the six payment method templates copied from production.

**Local suite on `c5c289f`.** Fresh local database (082 baseline + 083 + 084): 21/21 workshop specs pass after
following the "Tunai" label (first run 7 failed only on the old "Cash" label).

## 2026-12-19 · A day of 500+ sales, on-site scenarios, fixes and migration 083

**Environment.** Local only: Supabase in Docker with production's schema (baseline 082, then 083), `next dev` on
:3123 from a clean worktree, MacBook Pro M2 8 GB, Playwright headless with one worker. Evidence (logs, scripts,
screenshots) in `docs/testing/laporan/bukti-2026-12-19/`.

**Round 1 (before the fixes).**
- RETAIL, a busy day with 3 cashiers and bursts of up to 27 checkouts at once: 516 sales from 546 attempts.
  - 27 refusals, all expected; 0 unexpected errors, 0 5xx; 49/53 database checks passed.
  - startCheckout p50 229 ms, p95 881 ms; the end of the day is as fast as the morning.
- FnB + service: 156 sales, 0 5xx, 41/42 checks passed.
- Browser, 83 UI sales (34 offline, reload, flapping connection, two tabs, browser closed with a queue): none lost.
- Bugs found:
  - A sale was recorded twice when the connection dropped after Konfirmasi and the cashier paid again offline
    (`TRX-MXU5X5ZI-WAUNR` + `TRX-MXU5X9CB-GAPPO`).
  - QRIS unique code: 5 concurrent Rp23.000 checkouts all got +1.
  - A pending QRIS/transfer did not hold stock (stock went to −2 after confirmation, not reported by reconcile).
  - Item refund on a discounted sale gave Rp10.928,57.
  - A cash refund was accepted with no open shift.
  - A second QRIS confirmation with another reference answered success.
  - Offline quick-cashier pay skipped the cash received / change step.
  - Device sync status was stale.
  - The service worker precache failed on `/offline` 404.
  - The payment modal span with no message while offline.

**Fixes.**
- Migration 083 (see CLAUDE.md): held stock for waiting checkouts, `pos_cancel_checkout` / `payments.cancelCheckout`,
  `pos_expire_checkouts`, `pos_assign_qris_code` under a per-store lock, whole-rupiah item refunds,
  `REFUND_NEEDS_OPEN_SHIFT`, `QRIS_ALREADY_CONFIRMED`, three new reconcile checks.
- Quick cashier: one sale attempt keeps one number across retries, the offline fallback and reloads
  (`src/lib/pos/saleAttempt.ts`). The waiting-for-connection banner. An offline cash modal and an "Offline – belum
  terkirim" badge. Abandoned QRIS/transfer are cancelled, with the cancel queued if offline. Cash is always offered.
  The device status is reported again after each flush. A resilient service worker precache. The receipt "Tutup"
  button and totals visible at 1280×720. The paid cart leaves storage at once.
- Specs 07/10/12/13/19 follow the new labels and the offline cash step; spec 17 tolerates the redirect's ERR_ABORTED.

**Round 2 (after the fixes).**
- The double-sale repro (A1–A6, the second answer lost too) gave exactly one sale each time.
- 36 offline sales: none duplicated or lost; the change in the database = the change shown.
- QRIS / transfer:
  - Closing a pending one voids it and gives the stock back.
  - One paid from another device then closed shows the receipt.
  - 5 concurrent QRIS got 5 different amounts.
- Load rerun, new tenant: 514 sales, 54/54 checks passed, 0 5xx; startCheckout p50 254 ms, p95 1049 ms.
- `reconcile_tenant` empty; 0 negative stock.
- Workshop suite: 20/21 in one run. Spec 18 (service reminders, not a sale) failed once on the opt-out toggle and
  passed 2/2 on repeat.
- Left as known:
  - The offline receipt can show the cash given while the server kept the earlier online record of the same number
    (the totals agree).
  - An offline sale made after the connection is back waits for the 30 s sync cycle.
  - `supabase/ci/reference-data.sql` still has no payment_methods templates.

**Production.** 083 applied on 19 Dec with `psql` (the CLI on this Mac is not logged in), recorded in `_migrations`;
`reconcile_tenant` empty for all 7 tenants.

## 2026-12-19 · Checkout load test with three agents, error handling and the stale payment dialog

**Environment:** MacBook (8 GB), clean worktree without `.env.local`, local Supabase stack with production's schema
(`scripts/ci-db.sh`, baseline 082), `next dev -p 3123`. Production untouched. Full report (Indonesian, PDF):
`docs/testing/laporan/Laporan-Uji-Transaksi-LakuPOS-2026-12-19.pdf`; per-call logs in `docs/testing/laporan/bukti-2026-12-19/`.

| # | Agent | Scenario | Result |
|---|---|---|---|
| 1 | API, RETAIL tenant | 73 checkouts (cash, transfer + confirm), 10 parallel on one product, 8 × 2 on a stock of 10, 4 parallel replays, void with PIN, item and amount refunds, shift close | ✅ 62 sales, stock never below 0, replay = 1 sale, 40/40 DB checks, `reconcile_tenant` empty. ❌ underpay and qty 1.5 answered 500 (fixed) |
| 2 | API, FNB tenant | 46 sales, 15 refunds, 3 exchanges, voids (approval and direct), promos, manual discounts, 3 shift closes, dashboard vs DB | ✅ all money figures match, reconcile 0. ❌ underpay, unknown product, promo minimum, wrong promo code answered 500 (fixed) |
| 3 | Browser (headless) | Workshop suite + 20 sales through Kasir and Nota Servis as owner and cashier | ✅ suite 21/21, 17 sales match DB. ❌ from the second quick-cashier sale on, Bayar opened the previous sale's "Pembayaran berhasil" dialog (fixed) |
| 4 | All three, after the fixes | Same runs again | ✅ RETAIL 62 sales, FNB 41 sales, browser 16/16, 0 responses ≥500 on any path; suite 20/21 in the full run (spec 14: Chrome tab crashed, 64 MB RAM free) and spec 14 alone ✅ |

Fixes (uncommitted at the time of the run): `PaymentModal` resets its state when it closes itself after a payment
(it stays mounted between sales); 36 business rules in `src/use-cases` throw `AppError` with 400/403/404/409;
quantities must be integers in the checkout schemas; a 5xx reaches the browser only as `INTERNAL_ERROR:<ref>`
(`errorFormatter` in `src/server/trpc.ts`), shown by `friendlyError` with "Kode laporan: <ref>"; every failed call is
logged by `logFailedCall` (`src/server/lib/errorReport.ts`, wired in the tRPC route's `onError`) with status,
procedure, user, tenant, reason and the `src/…:line` frames, mapped through the chunk source maps
(`experimental.serverSourceMaps` for production). `scripts/e2e-cashier-flow.mjs` sends the stock change instead of
the old levels.

Open: `supabase/ci/reference-data.sql` has no `payment_methods` templates (copy production's `tenant_id is null`
rows); `critters` is missing while `optimizeCss` is on; receipt preview's "Batal" only closes it; a pending
transfer can be confirmed after its shift closed and cannot be cancelled (owner to decide).

---

## 2026-12-08 · The workshop suite on a throwaway database (CI job E2E)

Audit finding B1: E2E did not run in CI. Decided with the owner: not against production (its service key would sit
in the secrets of a public repo, and every push would add test data there) but on a database made for each run.
Base schema: `supabase db dump` of production, public schema, structure only (migrations 001–004 are not in the repo),
plus `pg_trgm`; reference rows: permissions, the 6 system roles and their 118 grants, placeholder platform settings.
Found on the way: `scripts/workshop-test-tenant.mjs` still sent the old `stock.record` input (closing stock, nothing
coming in) and was refused; it now records the opening 20 as goods received.

| # | Check | Expected | Result |
|---|---|---|---|
| 1 | `supabase start` + `scripts/ci-db.sh` on the laptop | schema, reference rows, no migration after 082 yet | ✅ database ready |
| 2 | Seed `scripts/workshop-test-tenant.mjs` against it | account, plan custom, workshop module, 5 products, 2 mechanics, stamp card, member + motor | ✅ |
| 3 | Full workshop suite from a checkout without `.env.local` (`scripts/ci-e2e.sh`) | 21/21, specs 15 and 17 not skipped | ✅ 21 passed (4.3 min) |
| 4 | Production `users` after the run | no `@lakupos.test` account | ✅ 0 |
| 5 | CI run 2a1d5fe on the mirror | E2E job green | ❌ `ubuntu-latest` is now 26.04, Playwright 1.56 has no browser for it → job pinned to `ubuntu-24.04` (0001aad) |
| 6 | CI run 0001aad | E2E job green | ❌ the seed read `supabase db query` as JSON, but the CLI prints a table outside an agent session → `--agent no -o json` (246f5d8) |
| 7 | CI run 246f5d8 (run 48070871494) | every job green, 21/21 | ✅ 21 passed (4.1 min), job 6.5 min; Lint, Format, Typecheck, Test, Build green |

## 2026-12-08 · Prettier on the whole repo (formatting only)

Audit finding B6, from Kia's handoff (single quotes, no semicolons, trailing commas). Width 120, not the handoff's 100:
measured on the repo, 3.9% of source lines are over 120 columns and 7.5% over 100; at 120 the first format changes
24k lines, at 100 30k. Markdown, the lockfile and `src/infra/database.types.ts` are not formatted. Commits e4af026
(tooling, Prettier 3.10.1 pinned), 9b822eb (formatting, listed in `.git-blame-ignore-revs`), 693d381 (CI job Format).

| # | Check | Expected | Result |
|---|---|---|---|
| 1 | `prettier --debug-check .` on the original files | the same AST after formatting, every file | ✅ 0 AST differences; 2 test files needed a second pass to settle, done |
| 2 | Locale files | no key lost | ✅ unchanged, 2204 keys each |
| 3 | ESLint findings per file and rule, before vs after | the same | ✅ 128 = 128, after putting back 2 `eslint-disable-next-line` comments the formatter had moved off their line (AuthShell logo, dashboard rpc cast) |
| 4 | tsc, jest | pass | ✅ tsc clean, jest 326 passed |
| 5 | Full workshop suite on the formatted code | 21/21 | ✅ 21 passed (6.2 min) |

## 2026-12-08 · Audit entries are no longer lost (082)

Audit finding B4: a refused audit insert was only an error line, the entry gone. Checked first on production:
`audit_logs` had 0 reconciliation entries and 0 product entries without an entity, although every suite run imports
a catalogue in bulk. Five callers pass a reference that is not a uuid to the uuid column `entity_id`
(`products.ts` 'bulk' ×2 and 'batch' ×2, `superAdmin.runReconciliation` 'all', `workshopOffline` a device id such as
'e2e' or 'station'), so the database refused each of those entries every time.

| # | Check | Expected | Result |
|---|---|---|---|
| 1 | Unit tests `src/lib/__tests__/audit.test.ts` (11) | non-uuid reference moves to `metadata.entityRef`; transient failure tried 3 times; duplicate id counts as written; refused value not tried again; refused entry kept whole under its id; never throws | ✅ |
| 2 | Migration 082 on production, recorded in `_migrations` | `audit_log_failures` with RLS on, anon/authenticated without select/insert | ✅ |
| 3 | Smoke: spec 01 right after the migration | passes | ✅ 1 passed |
| 4 | Full workshop suite on the new code | 21/21 | ✅ 21 passed (5.7 min) |
| 5 | Production `audit_logs` after the suite | entries with `entityRef` written | ✅ product CREATE 'bulk' 15, UPDATE 'bulk' 1, DELETE 'batch' 5; offline_sync 'e2e' 2, 'e2e-reminders' 1 |
| 6 | `audit_log_failures` waiting after the suite | 0 | ✅ 0 |
| 7 | `/api/cron/audit-retry` without or with a wrong secret | 401 | ✅ 401 / 401 |

jest 326 passed. tsc 0 errors. lint 0 errors. Not seen on screen: the superadmin card, which shows only while
entries wait (none do) and needs the superadmin login.

## 2026-12-08 · Audit fixes: Escape in a service note, the note card total, recent sales at the counter, phone sidebar

From the determinism audit of 8 Dec 2026 (P0 A2–A4 and the `/notices` finding). Each finding was checked in the code
first. A1 (CI runs only on the nasaq-id mirror) needs a GitHub billing or Vercel decision, not code, and is not
changed here.

| # | Finding, as found in the code | Fix | Check | Result |
|---|---|---|---|---|
| A2 | `pos/notes/page.tsx`: a document Escape listener closed the open note whatever was on top, so one Escape closed the payment dialog and the note | The note closes on Escape only while no `Modal` is open (`isModalOpen()` in `Modal.tsx`, its stack of open dialogs) | Spec 12: open Bayar, Escape → payment dialog gone, note still open; second Escape closes the note | ✅ |
| A3 | Note cards showed `lineTotal` (lines before the cashier's amount off), higher than the note's own total | `noteTotal()` in the station reducer: the lines less the amount off, or the amount paid once paid; the card uses it (a voucher is chosen at payment, so it is not on the card before then) | Reducer unit test (50.000 − 5.000 → 45.000; paid → 45.000); spec 12: the card of a note with 70.000 of lines and 5.000 off shows Rp 65.000 | ✅ |
| A4 | The counter's recent sales asked for every status, so a voided or unpaid sale showed as sold | `statuses: ['completed']`, as the daily report already does; the history page keeps every status with its pill | tsc, spec 01 (counter) in the full suite | ✅ |
| — | On phones the top bar shows Tembusan Kasir, Persetujuan and Alert Stok only while their count is above 0, and the sidebar left them out for owners, so at 0 they could not be opened on a phone | The sidebar lists them on phones only (`md:hidden`) for owners; for others as before | Spec 14: `/notices` in the sidebar, hidden on desk, opens; phone screenshot (iPhone 13): the three items under Penjualan and Barang; desk: not shown | ✅ |

Full workshop suite 21/21 passed (5.0 min). tsc 0 errors. lint 0 errors. jest 315 passed. Contrast QA 0 findings
desk (30 pages, 10 open states) and phone (30 pages, 9 open states).

## 2026-12-07 · Login goes back to the page that sent you there

- Opened the store home preview on production signed out: `superAdmin.storeHomePreview` → 401, the app sent the browser
  to `/login?redirect=/beranda?toko=klien.example`, but the login page ignored `redirect` and every role landed on its
  home (`/admin` for the superadmin), so the preview link had to be opened again. Login now follows `redirect` when it
  is a path inside the app (starts with one `/`); anything else goes to the role's home as before.
- Local dev as the test tenant: `?redirect=/products` → `/products`; `?redirect=//evil.example/x` → `/dashboard`; none
  → `/dashboard`. Full workshop suite **21/21 passed** (6.0 min). tsc 0 errors.
- The owner then opened the preview signed in as the superadmin on production (7 Dec) and confirmed it shows.

## 2026-12-07 · Photos back on the landing page; the old landing page as a store home page, switched off (081)

- Owner: the new landing page is good but lost its photos; the previous version should go to klien.example, locked
  until Bengkel Klien agrees. Photos: one wide street-workshop band after the hero and one per hour of the workshop day
  (motor on the lift, a mechanic's hands, a QRIS payment, the owner's phone). The old page lives on in
  `src/app/beranda/` with the store's name and logo (header, hero and footer wordmarks shrink for names longer than
  8 letters); the copy under the hero is still Laku POS's.
- Migration `081_store_home.sql` applied to production (7 tenants, 0 switched on) and recorded in `_migrations`.
  Smoke right after: spec 01 first stopped at its own guard ("Stock of BUSI-NGK-C7 on the test tenant is 1"); recorded
  stock in on the test tenant (receive, "Isi ulang stok uji E2E": spark plugs 1 → 51, oil 38 → 58), then spec 01
  **passed** (`E2EWC3SMXY`, `cf9f3c64-df7e-4226-9926-2d51cc97961f`). `businessProfile.storeBranding` for
  klien.example on production still answered.
- Local dev with a `Host` header: klien.example `/` → 307 `/login` (switch off), `/beranda` there → 307 `/login`;
  `/beranda` on the Laku POS host → 404, with `?toko=klien.example` → 200 (the superadmin preview loads in the page;
  checked signed in as the superadmin by the owner later that day, see the entry above). Switched on for the test tenant only, with a
  made-up domain `bengkel-uji.test` (no Vercel change): `/` → 200 with the store's name, screenshots desk and phone, no
  console errors or broken images; then put back (domain null, switch off).
- Full workshop suite **21/21 passed** (5.3 min). tsc and lint 0 errors.

## 2026-12-06 · Landing page redesign (frontend-design brief)

- Not a workshop flow; browser check of the public landing page only. The page was rebuilt from 12 sections after a
  reference site (a European café stock photo in the hero, upper-case labels, a fade-up on every section) into 7 about
  the subject: hero with a service note printing from a thermal printer (plate number, mechanic, member stamps), a
  workshop day from 08.10 to 21.00, the features as a list, the owner's dashboard, pricing, FAQ, contact. Barlow
  Condensed and Barlow (Fontsource 5.3.0, OFL) replace DM Sans. Copy, prices, FAQ and the contact form's
  `contact.submit` are unchanged; anchors `#fitur`, `#cara-kerja`, `#harga`, `#faq`, `#kontak` kept.
- Checked in Chromium at 1440×900 and 390×844 on local dev: no console errors; page height 10 348 → 5 894 px (desk),
  14 247 → 9 305 px (phone); the receipt starts at translateY −543 px and ends at 0 (one print on load, none with
  reduced motion). tsc and lint 0 errors. Screenshots before and after opened (desk and phone).

## 2026-12-06 · Show-password button and a three-step sign-up

- Owner's report (screenshot): on the desktop login the show-password eye was hard to see and hard to hit. Cause:
  Chrome paints an autofilled field light blue, and the icon was white at 55% on the dark glass; its target was the
  bare 20px icon. Fix: one `PasswordInput` in `AuthShell` (login and sign-up) with a 40px round button, 75% white on
  desktop, a hover background, `aria-pressed`, and the cursor kept in the field when it is pressed; `.auth-field`
  keeps an autofilled field dark from lg up (`globals.css`).
- Sign-up in three steps instead of one long form: 1 Akun (name, email, password ×2), 2 Toko (shop name, WhatsApp,
  optional extra outlets), 3 Jenis usaha. Each step checks only its own fields; Kembali keeps what was typed; an email
  already registered (CONFLICT) takes the person back to step 1 with "Email ini sudah terdaftar".
- Checked in Chromium at 1366×860 and 390×844 (local dev): eye 40×40, type password → text after a click, focus stays
  on the field; mismatched passwords show the error on step 1; step 2 → 3 → Kembali → Kembali keeps the shop name and
  password; no console errors on /login and /register (a hydration warning from a multi-line class string was fixed
  before commit). Nothing was submitted, no account created. Autofill itself cannot be triggered in headless Chromium:
  the dark autofill style is not verified in a browser yet.
- Full workshop suite **21/21 passed** (5.9 min). tsc and lint 0 errors. Screenshots of login and the three steps
  opened (desk and phone).

## 2026-12-06 · UX polish phase 6 and the product barcode field

- Phase 6: the UI-contract lint rule is an **error** (superadmin, about, help, setup, auth screens and the camera
  overlay left out); 406 violations in 44 files → 0, by status border/text tokens (`success|warning|danger|info-border`,
  `-fg`), categorical tokens (`cat-teal|coral|slate|gold`, glows) and a sweep of every hex class, `dark:` class and
  9–11px text in the app and kit. `.btn-mobile`, `.card-mobile` and `text-mobile-*` removed (`.input-mobile` stays, it
  lets a padding passed to `<Input>` win); `LazyModal`, `MetricCard`, the examples folder and
  `ExampleProductFormModal` deleted (no users).
- Owner's request: when adding a product, the barcode can be typed or scanned with the USB scanner and the number
  lands in the field. `useBarcodeWedge(…, { inFields: true })` catches a scanner-speed run ending in Enter even inside
  a text field, gives that field back its text, stops the Enter from saving the form and puts the code in the barcode
  field ("Terisi dari scanner. Cek lalu simpan."); Enter typed by hand in the barcode field no longer saves either; a
  camera button reads it on a phone. Three new hook tests.
- New spec `20-product-barcode-scan` → **passed**. Full suite **21/21 passed** (5.8 min). Contrast QA **0** desk and
  phone. Lint 0 errors, jest 315 passed. Screenshots of the product form, Kasir, Nota Servis, Transaksi and the
  dashboard opened.

## 2026-12-06 · UX polish phases 2–5: cashier screens, owner pages, reports, settings

- Phase 2 (cashier): Kasir Cepat hides the outlet bar for a one-outlet store and drops the Online/Shift pills (the
  shell shows both), product rows 56px with 40px ± buttons, search 48px, payment panel without the eyebrow and the
  duplicate totals box, "Bayar Rp 0" instead of "Keranjang kosong", one shortcut line, three recent sales with "Lihat
  semua", member/held/limit dialogs and held-cart drop on the shared Modal/ConfirmModal (no `window.confirm`), phone
  "Buka Shift" banner. Payment: shared Modal, method tiles with the total on top, cash step with quick amounts in
  "rb", the change line only once an amount is typed, ModalFooter on cash/QRIS/transfer/e-wallet, transfer and
  e-wallet how-tos folded. Receipt preview and Kirim WA on the shared Modal (names "Preview Struk",
  `transactions.sendReceipt.title`, `receipt-send-wa` unchanged). Nota Servis: tokens, new-note footer, the note's
  footer Batalkan nota · Diskon · Bayar (56px), ± 40px, cancel as ConfirmModal, offline cash on the shared Modal.
  Discount dialogs and shift modals: ModalFooter and tokens.
- Phases 3–5 (owner pages, by three helpers on separate files): PageHeader with one filled primary and outline
  exports on every list; StatCards that repeated the table gone (counts in table titles); expenses and promotions
  forms in modals; ConfirmModal for deletes and voids; approvals with a segmented filter and a history table;
  notices/alerts with skeleton, empty and error states; dashboard KPIs as StatCards, "Aksi cepat" on phones only;
  reports with one StatCard row, no hard-coded targets, Indonesian labels; settings one card per section with folds
  for how-tos; audit log in Indonesian with a server pager; subscriptions and users dialogs on Modal + ModalFooter.
- Gates: tsc clean, lint 0 errors (warnings 1,297 → 531), jest 312 passed. Contrast QA **0** desk (30 pages, 10
  states) and phone (30 pages, 9 states). Full workshop suite **20/20 passed** (6.2 min). Screenshots of the cashier
  screens (owner and cashier) and of every touched owner page, desk and phone, opened.

## 2026-12-06 · UX polish phase 0–1: kit and shell

- Plan: docs/UX_POLISH_PLAN_2026-12-06.md. Phase 0: `Button` (`ghost`, `icon`, `xl`, `loading`), `Modal` (portal to
  the body, title `text-lg`, description, Escape closes only the top dialog), new `ModalFooter`, `ConfirmModal`,
  `Banner`, `SegmentedControl`; `PageHeader` shows its title on phones; `SectionCard` can fold; colour tokens
  `muted`, `muted-soft`, `accent`, `fg-strong`; the 768–1024px block that shrank every control to 36px is gone; a lint
  warning for hex colours, 9–11px text and `dark:` classes. Phase 1: the top bar drops its route title, badge and
  sentence (the page carries its title), Dashboard/Gudang links give way to a Nota Servis ⇄ Kasir switch (lg+), the
  gear is desktop-only and attention icons at 0 are hidden on phones; the floating sync pill became a banner under the
  top bar shown only while offline, failing or with unsent sales; the service-note sync bar is one quiet line when
  everything is sent; the setup guide opens by itself only the first time on a browser; the phone scan button only on
  pages where scanning leads somewhere.
- Specs 01 02 07 09 10 12 14 15 16 17: first run 10/11, spec 07 failed waiting for "Data barang & member per …",
  which had moved into a tooltip; the time is back in the quiet line → 07 **passed**. Contrast QA **0** desk (30 pages,
  10 states) and phone (30 pages, 9 states). Owner screenshots of 28 pages on desk and phone opened. Lint 0 errors,
  tsc clean, unit tests for `Button`, `ModalFooter`, `ConfirmModal`.

## 2026-12-05 · Kirim WA on the receipt after payment

- The owner asked where receipts are sent from (only Transaksi → Kirim WA) and agreed to send them at the counter,
  as Square and Moka offer a digital receipt on the payment-done screen. The receipt preview (Kasir and Nota Servis)
  now has **Kirim WA** next to Print, opening the same send dialog (number filled for a customer who has one); for a
  sale taken offline it is disabled with "Bisa dikirim setelah tersinkron, dari menu Transaksi". When the sale's
  customer has no number, "Simpan nomor ini ke data …" (checked) keeps the typed one on them through
  `whatsapp.saveCustomerPhone` (never replaces a number), for the next receipt and the service reminders. WhatsApp
  opens before the save so the browser does not block the tab; clicks inside the dialog no longer close the receipt.
- New spec `19-receipt-whatsapp`: first run failed on the test's own check (the wa.me tab's address was read before
  it loaded); the tab now gets a stand-in page and the test waits for its address → **passed** (member M0005, number
  saved as 081234500019). Spec 13 passed alongside. Full suite **20/20 passed** (5.3 min, peak RAM 1.49G). Contrast QA
  **0** desk and phone. Screenshots of the receipt and the send dialog on desk and phone opened.

## 2026-12-04 · Service reminders by the cashier's WhatsApp (080)

- The owner's request: remind customers who had a service, without WhatsApp API cost. Design and research in
  docs/BENGKEL_MODULE.md "Service reminders": a motor is due by its own mileage (odometer on two visits, the store's
  2,000 km), else its own rhythm (median gap), else the store's 60 days; personal intervals kept within 21–120 days.
  Member → Pengingat Servis lists motors from 3 days before due to 180 days late, with the last work and "Kirim WA"
  (wa.me with the filled message, marked sent), "Tunda 7 hari", "Lewati", "Jangan ingatkan lagi"; a count in the top
  bar; settings (days, km, message) on Pengaturan → Bengkel; reminders on/off on the customer's page; the phone field
  is now labelled "No. WhatsApp". Phone numbers were already stored (5 of 6 try-out customers had one).
- `080_service_reminders.sql` (tenant settings, `customers.service_reminders_off`, `service_reminders`), applied to
  production and recorded. Unit tests for the rule (9) pass; unit suite 307 passed.
- New spec `18-service-reminders`: a fresh customer with 081234567890 and a Honda Beat paid through the offline push,
  its note moved 70 days back with the Supabase CLI (test tenant only) → listed "Terlambat 10 hari" with "Jasa Servis
  Ringan", link `https://wa.me/6281234567890?text=…` with "Halo Pengingat <plate>" and the plate; count included;
  Kirim WA marks it and it leaves the list; the customer page turns reminders off and on. **Passed on the first run**
  (plate E2ER97G16M, note 6dd67653-d669-48ef-915a-5022ba366f73).
- Screenshots (a second due motor made the same way, then skipped): the list on desk and phone, the top-bar count,
  Pengaturan → Bengkel, the customer page. Contrast QA **0** desk and phone (30 pages, the reminders page added).
  Full suite **19/19 passed** (5.7 min, peak RAM 1.57G).

## 2026-12-04 · One-tap opening cash amounts in the shift modal (079)

- Owner's request: buttons for the opening cash (50rb, 100rb, 1jt …) plus a custom amount, and the amounts editable
  from the modal. `079_shift_cash_presets.sql`: `tenants.shift_cash_presets` (1–8 amounts, Rp1 to Rp100jt, default
  50rb/100rb/200rb/500rb/1jt), applied to production (all 7 stores got the defaults) and recorded; checkout smoke
  (spec 01) passed right after. `shifts.cashPresets` for everyone, `shifts.setCashPresets` for shift.approve (owner,
  admin, store manager). The modal: the store's amounts as buttons (three per row) and "Jumlah lain", which clears
  and focuses the field; amounts show with thousands dots; "Ubah pilihan" opens boxes to change, remove or add (up
  to 8), saved sorted without repeats. The owner kept price editing for store managers (decision, no change).
- Specs: 16 now opens with the 50rb button and checks a cashier has no "Ubah pilihan"; 17 has the manager add 75rb
  from the modal, sees the button, then puts the old amounts back. 01 + 16 + 17 **3/3 passed**; full suite
  **18/18 passed** (5.1 min, peak RAM 1.59G). Contrast QA **0** desk and phone. Screenshots of the modal and the
  edit mode on desk and phone opened; "Jumlah lain" wrapped on two lines in a six-column row on desktop, so the
  row is three columns everywhere.

## 2026-12-04 · Store manager (Kepala Toko) RBAC (078)

- The database gave STORE_MANAGER approvals, stock, reports and the audit log, but not the counter's own void and
  refund requests nor the catalogue, while the app showed both; and every catalogue, promotion, shift-check, stock
  alert and expense-void action was `adminProcedure` (settings.manage), so a manager was refused anyway. Production
  has one manager account, on the real Bengkel Klien store; their data was not touched, only the role's rules.
- Rules (Square's default Manager role): everything a cashier does, request and approve voids and refunds, the
  catalogue, prices, promotions and stock, the reports, checking shift differences, voiding expenses, the audit log;
  not the store's settings, payment details, team, billing or outlets.
- `078_store_manager_grants.sql` adds `pos.transaction.void.request`, `pos.refund.request`, `product.manage`,
  `price.manage`, `inventory.transfer` (nothing removed), applied to production and recorded; checkout smoke (spec
  01, transaction 9eac3990-944a-4602-b142-b436b9920c7a) passed straight after. `staffProcedure(permission)`
  (`src/server/trpc.ts`) replaces `adminProcedure` on products (create/import/update/delete/batch/codes),
  promotions (create/update; usage stats on report.outlet.view), `shifts.approve` (shift.approve),
  `stockAlerts.generate/updateReorderSettings` (inventory.adjust); `expenses.void` checks shift.approve. The TS
  permission map now matches the database for STORE_MANAGER. Pages: `MANAGER_BLOCKED` in `src/lib/rbac/routes.ts`;
  the sidebar shows Outlet only to settings managers and the settings fold for the audit log; shift checks and
  expense voids show for shift.approve.
- Found on the way: products were saved with `owner_id` = the user who added them; the platform counts read
  `owner_id` as the store, so products added by anyone but the owner went uncounted. Now `owner_id` = the store
  (create and catalogue import).
- New spec `17-manager-access` (test manager `<local>+bengkel-kepala@<domain>`, password `WORKSHOP_MANAGER_PASSWORD`).
  First run **passed**: links /approvals, /dashboard, /expenses, /help, /members, /pos/notes, /pos/sales, /products,
  /profile, /promotions, /reports/sales, /settings/audit-logs, /transactions, /warehouse/inventory; product
  E2E-KEPALA-MX95H7JS created, updated, deleted; shift c8d8ce94-d1cd-4e60-ad8c-d0c2e7200352 checked by the manager.
- Full suite **18/18 passed** (4.7 min, peak RAM 1.49G). Contrast QA **0** desk and phone. Screenshot as the test
  manager on Produk (edit/delete, Promosi, Laporan, Audit Log in the fold, no settings gear) opened.
- Still open: `users.create` stores AREA_MANAGER and AUDITOR with legacy role `manager`, so the UI treats them as
  store managers (the server follows their real grants).

## 2026-12-04 · Pages that used part of the width

- Pengeluaran and Persetujuan were capped at `max-w-3xl` and Profil at `max-w-2xl`, left-aligned, leaving the right of
  a desktop screen empty. (I first also named Promosi and Stock Alerts; the screenshots showed them full width, so they
  were left as they were.) Pengeluaran: from lg, the form on the left (26rem) and the day's figures, list and
  categories on the right; Persetujuan: full width; Profil (one card): centred, as Pengaturan → Pembayaran. Phones
  unchanged.
- Screenshots on desk and phone opened. Contrast QA **0** desk and phone. Full workshop suite **17/17 passed**
  (4.2 min, peak RAM 1.35G).

## 2026-12-04 · Filters and search at the top of pages lined up

- Owner: "filter-filter dan search posisinya dirapihkan, jangan ada yang gede sebelah". Screenshots of every page top
  (desk and phone) showed mixed controls: Transaksi's selects lower than its date boxes, Audit Log's tall selects and a
  half-width search, Rincian Penjualan's and Level Stok's filters inside a "Filter" card (Level Stok's search far
  below it), Pengeluaran a whole card for one outlet select, Produk its own input and select styles.
- Now one pattern, the one Riwayat Stok and Member already had: `FilterRow` (stacked on a phone, one line from md)
  of 40px controls: `FilterSearch` (takes the room left), `FilterSelect`, and the new `FilterDateRange` (from – to).
  Transaksi: status, outlet, dates filling the row; Rincian Penjualan: outlet and period where the other report tabs
  have them, then search and product; Level Stok: search, outlet, low-stock line ("Stok rendah ≤ 10 unit") above
  the stats; Audit Log: search, action, type, dates, "Clear all" only when something is set; Pengeluaran: an outlet
  select only when there is more than one outlet; Produk: shared search and category, its buttons at 40px.
- Screenshots of all six on desk and phone opened before and after; contrast QA **0** desk and phone.
- Full suite: **15/17 passed**; spec 12's two tests stopped at their own guard: "Stock of BUSI-NGK-C7 on the test
  tenant is 0; top it up". Recorded 50 spark plugs in on the test tenant (receive, "Isi ulang stok uji E2E"; oil
  had 54) → spec 12 **2/2 passed**.

## 2026-12-04 · Shift from the top bar; a shift close never locks the cashier out (076, 077)

- The owner asked for the shift page (`/eod`) to be a modal from the top bar. New `src/components/shift/`: a Shift
  button on every page and on phones (green dot while the user's shift is open; for an owner, an amber count of
  cash differences to check) opening a modal: open with the drawer's cash; while open, opened at / opening cash /
  sales (cash); close with a **blind count** (Toast, Square): the expected cash and the difference show only after
  closing. `shifts.myOpen` (the caller's open shifts). `/eod` now redirects to the role's start page with
  `?shift=open`; the sidebar item is gone; a manager logs in to the dashboard instead of `/eod`.
- Found on the way: a close whose count did not match left the shift `pending_approval` with `closed_at` NULL, and
  both `uq_shift_active` and `idx_shifts_one_active_per_cashier_outlet` then refused the cashier's next shift at that
  outlet, with no screen anywhere to approve it. Production had 3 shifts, all open, so nobody was locked out yet.
  `076_shift_close_never_blocks.sql`: `submit_shift` always ends the shift; `pending_approval` now means "difference
  not checked by the owner"; `approve_shift` keeps the expected cash recorded at the count. `077_one_open_shift_index.sql`:
  the index allows one *open* shift per cashier and outlet. The owner checks differences off in the modal ("Sudah
  dicek"). Both applied to production and recorded in `_migrations`; the old page's "Selisih" (counted minus opening
  cash) was wrong and is gone.
- Smoke after each migration: spec 01 (walk-in checkout) passed within a minute (076: transaction
  7d649b36-8027-4ace-8d83-a5f4596c49d3; 077: 3554f528-c5c9-4f14-b8bc-1c950f720a5a).
- New spec `16-shift-modal` (test cashier): `/eod` → modal on Kasir; open Rp50.000; no difference shown before
  closing; close Rp45.000 → -Rp5.000, "dicatat dan akan dicek pemilik"; owner sees it pending with counted 45.000 and
  expected 50.000; the cashier opens the next shift at once; the owner marks it checked.
- Runs:
  - Spec 16 failed twice before passing. First, its own check: the closing hint mentions "Kas seharusnya". Then a
    real one: `idx_shifts_one_active_per_cashier_outlet` still refused the next shift, which led to 077.
  - Screenshots then showed the modal painted under the page, because it was inside the header's stacking context.
    It now renders through a portal to `document.body`; re-checked on owner desktop and cashier phone.
  - Full suite: **14/17 passed**; 14, 15 and 16 timed out on `page.goto` / an API call. The dev server was at 3.6G
    RAM with 3G swap, throttled by its `qa-dev` cap after hours of runs. After a restart those three passed: **3/3**.
  - Contrast QA **0** desk and phone (29 pages, `/eod` dropped from its list).

## 2026-12-04 · Promosi under Penjualan (audit U6)

- Promosi moved from Barang to Penjualan (promotions are prices at the moment of sale, next to Transaksi). Owner's
  Penjualan: Transaksi, Promosi, Shift & Tutup Hari; Barang: Produk, Stok. A cashier still gets no Promosi.
- Full workshop suite **16/16 passed** (4.3 min, peak RAM 1.31G; local app → production DB under `qa-dev`).
  Contrast QA **0** desk and phone. Sidebar screenshot on `/promotions` opened: Promosi highlighted under Penjualan.

## 2026-12-04 · Emoji icons replaced with lucide-react

- Pengeluaran's category picker showed emoji sent by `expenses.getCategories` (⚡ 💧 👤 🛒 🔧 🚗 🏠 📋) while the list
  below already drew lucide icons; the picker now uses the same `CATEGORY_ICONS` and the server sends labels only.
  Also the setup guide's 👇 (now `ArrowDown`) and the About footer's ❤️ (now `Heart`, text split into
  `about.footer.builtWith` / `about.footer.by`). Left alone: the WhatsApp text of a plan payment request (a message,
  not the UI) and two unused example components.
- Specs 14 + 15 **2/2 passed** (local app → production DB, `next dev -p 3123` under `qa-dev`). Contrast QA **0** desk
  and phone. Screenshots of Pengeluaran (desk and phone) opened: eight line icons in the picker, no emoji.

## 2026-12-04 · Cashier RBAC; reports and stock pages as tabs (audit U2, U3)

- Map first (every tRPC procedure and page for role `user`): pages had no role guard, and a cashier could read the
  dashboard's revenue, gross profit and operating profit, export cost prices (HPP) from Produk, read every outlet's
  stock, other cashiers' shifts and counted cash, change reorder settings, write legacy daily sales and start a plan
  payment; the approval PIN had no attempt limit. The TS permission map gave CASHIER `report.outlet.view` (the
  database does not) and missed the void/refund requests the database grants.
- Rules (as Square, Moka and majoo set up a cashier by default): the counter (Kasir, Nota Servis, Member), the sales
  they rang up and their requests (Transaksi, Persetujuan), their own shift and cash out (Shift, Pengeluaran), the
  product list and stock levels. Not the dashboard, reports, stock recording, promotions, outlets or settings.
- Server: `canViewReports` / `assertCanViewReports` (`src/server/lib/tenant.ts`: admin role, impersonation, or
  `report.outlet.view`) guard `dashboard.getOverview/getStats/getSalesTrend/exportReport` and
  `transactions.getSummary`; best sellers and recent sales are capped at 10 rows for others (the counter asks for 8
  and 5); `products.getAll/getById` drop `cost_price`; `stock.getInventoryList` without an outlet returns the
  caller's outlets only; `shifts.list/getById` give a cashier their own shifts only (and `list` checks the outlet);
  `stockAlerts.updateReorderSettings`, `sales.record/recordOffline` and the plan payment procedures are admin-only;
  wrong approval PINs are limited to 5 per account per 15 minutes (`src/server/lib/pin.ts`), correct ones never count.
- Pages: `src/lib/rbac/routes.ts` lists the cashier's pages; the app layout sends a cashier anywhere else to Kasir and
  never renders that page (so its calls are never made). Sidebar, top bar (no Dashboard/Gudang buttons, no settings
  gear) and the store name follow the same rules; Produk's export (cost prices) is for catalogue managers.
- U2: `/reports/sales` (Ringkasan, was `/warehouse/reports`, no longer needs the inventory module), `/reports/daily`
  (Harian, was `/pos/revenue`), `/reports/history` (Rincian, was `/pos/history`), one sidebar item with tabs; old
  addresses redirect. U3: one Stok item, tabs Level Stok / Catat Masuk & Keluar / Riwayat over the `/warehouse/*`
  pages; a cashier gets the levels only, without a tab bar. Owner's main menu: 15 → 11 items.
- New spec `15-cashier-access` (cashier `<local>+bengkel-kasir@<domain>` on the workshop test tenant, created through
  the owner on its first run; password `WORKSHOP_CASHIER_PASSWORD` in `e2e/.env.workshop`). Spec 14 now also follows
  each page's tabs and checks the old report addresses.
- Environment: local app → production DB, `next dev -p 3123` under `qa-dev`.
- Results:
  - Specs 14 + 15 (me): first run 2 failed (the store name still linked a cashier to `/dashboard`; spec 14 hit the
    120 s timeout once it followed tabs), fixed (store name goes to the role's start page; 300 s) → **2/2 passed**.
  - Full suite (Haiku sub-agent): **15/16 passed**, 5.7 min, peak RAM 1.36G. Spec 15 failed on its own selector:
    `aside a[href="/pos/sales"]` now matched the store name too. Scoped to the menu → spec 15 **1/1 passed**.
  - Cashier evidence: links /approvals, /eod, /expenses, /help, /members, /pos/notes, /pos/sales, /products, /profile,
    /transactions, /warehouse/inventory; sent back from /dashboard, /reports/sales, /reports/daily, /reports/history,
    /promotions, /outlets, /settings/payments, /settings/users, /warehouse/stock, /warehouse/movements; stats,
    overview, trend, export, summary, reorder settings and plan payments refused; no `cost_price`; top products ≤ 10;
    only own shifts; only own outlets' stock.
  - Owner evidence: 25 pages (sidebar plus tabs) all HTTP 200 on their own path.
  - Unit tests 298 passed. Contrast QA (Bengkel Klien try-out owner) **0** desk and phone, routes updated to `/reports/*`.
    Screenshots opened: owner Laporan Penjualan tabs (desk) and Stok tabs (phone, the tab row scrolls sideways),
    try-out cashier on Kasir (desk) and `/dashboard` landing back on Kasir.
- Still open (not cashier-facing or low risk): `posDevices.list` and `outletGroups.list` are tenant-wide;
  `promotions.recordUsage` takes the discount from the client; managers' TS and database grants differ (database
  wins on the server); `users.create` maps AREA_MANAGER and AUDITOR to legacy `manager`.

## 2026-12-04 · Sidebar trimmed (audit U1, U4, U5) and every sidebar link opened

- Audit: `docs/SIDEBAR_AUDIT_2026-12-04.md`. Done now: **Pembayaran** (`/payments`) removed, a page of hard-coded
  zeros saying "Integrasi segera hadir" while QRIS and transfer confirmation already work; `/payments` redirects to
  `/transactions`. **Member** moved into Jualan, the one-item Pelanggan group is gone. The settings and help footer is
  one fold with no folds inside, capped at 30vh with its own scroll so the menu keeps its height; **Profil** (the name
  at the top opens it) and **Tentang** (linked from Bantuan) left the sidebar. Owner's main menu: 17 → 15 items,
  5 → 4 group headings. Merging the look-alike report and stock pages (U2, U3) waits for cashier RBAC.
- New spec `e2e/workshop/14-sidebar-links.spec.ts`: opens every link the sidebar offers (folded sections included)
  and fails on an HTTP error, a not-found page, a return to login, a script error, or any tRPC call that answers with
  an error (batched replies read entry by entry); checks the removed menus are gone and `/payments` lands on
  Transaksi.
- Environment: local app → production DB, `next dev -p 3123` under `qa-dev`, workshop test tenant (owner).
  Run by a Haiku sub-agent.
- Result: spec 14 alone **1/1 passed** (1.7 min, 25 links, all HTTP 200, each landed on its own path: /approvals,
  /dashboard, /eod, /expenses, /help, /members, /outlets, /pos/history, /pos/notes, /pos/revenue, /pos/sales,
  /products, /profile, /promotions, /settings/audit-logs, /settings/business, /settings/payments,
  /settings/subscriptions, /settings/users, /settings/workshop, /transactions, /warehouse/inventory,
  /warehouse/movements, /warehouse/reports, /warehouse/stock). Full workshop suite **15/15 passed** (3.4 min, peak
  RAM 1.56G).
- Contrast QA on the Bengkel Klien try-out owner: **0** on desk (31 pages, 11 open states) and phone (31 pages,
  10 open states). Screenshots of the sidebar on desk (fold open) and phone opened and checked; the first desk shot
  showed the open fold squeezing the menu to six rows, fixed with the 30vh cap before commit.
- Not covered: pages with no sidebar link (the spec only follows what the sidebar offers).

## 2026-12-02 · Sidebar grouped by job (stage 1 of 2)

- About 20 menu items in five groups, some twice. Now grouped by the job, as POS back offices are (Square, majoo,
  Moka): Dasbor · **Jualan** (Kasir, Nota Servis) · **Penjualan** (Transaksi, Riwayat, Pembayaran, Shift & Tutup Hari)
  · **Barang** (Produk, Catat Stok, Inventori, Pergerakan Stok, Promosi) · **Pelanggan** (Member) · **Laporan**
  (Laporan Penjualan, Pendapatan, Pengeluaran). Outlet moved to Pengaturan.
- Stock alerts, approvals and cashier notices are top-bar icons with counts; the sidebar lists one only for someone the
  top bar does not show it to (Persetujuan for a user who cannot approve, so a cashier still follows a request; Alert
  Stok for a store without stock). The collapsed rail's footer no longer repeats menu items; Outlet has its own icon.
- Same permissions as before for every page; no page changed. Stage 2 (later, after cashier RBAC): merge
  Riwayat + Transaksi + Pembayaran, Catat Stok + Inventori + Pergerakan Stok, Laporan Penjualan + Pendapatan.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| SB1 | Local app → production DB, try-out owner | open the sidebar | groups in order, no Operasional / Master Data / Gudang / Point of Sale, no top-bar items, Outlet under Pengaturan | ✅ 16 items (was 20) |
| SB2 | same | open Laporan Penjualan, Member, Outlet | page opens, its item is marked | ✅ 3/3 |
| SB3 | same | screenshots 1440 open/collapsed, 390 menu | readable, no duplicate icons | ✅ |
| SB4 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · Quick cashier: hold a sale, pick a member, paged list, best sellers

- The page had a second title block ("Kasir Aktif / Point of Sale") under the top bar; removed, its Online/Offline,
  pending and quota chips moved into the outlet bar. Sidebar item "Penjualan" → "Kasir".
- Product list: sellable items first, out-of-stock last; 60 per page with the table pager (replaces the 120 cap),
  back to page 1 on a new search, category or outlet. "Terlaris" row (top 8 of the last 30 days at the outlet,
  one tap to the cart) while nothing is searched. Category chips fade at the right edge.
- Empty cart: a hint, promo code and manual discount hidden until something is in the cart.
- Recent sales: time (WIB, "15.22" today or "01/12 15.22") and a tap adds the same item again (matched by SKU).
- Hold a sale ("Tahan", as Square's saved sales): the cart (with its manual discount and member) is put aside on
  this device per outlet, at most 10; "Tertahan (n)" lists them, "Lanjutkan" puts the open cart aside first, then
  brings the held one back; "Hapus" asks first. A promo code is entered again on resume.
- Member: "Pilih member" (workshop module on) searches the store's customers (name, phone, member code); the
  sale keeps `customer_id`. `payments.startCheckout` and `transactions.create` (offline sync) take `customerId`,
  checked to belong to the tenant (`src/server/lib/saleCustomer.ts`); a service note's own customer wins. Needs
  internet to search; a sale made offline keeps the chosen member and sends it on sync.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| K1 | Local app → production DB, try-out owner (no sale made) | open Kasir | no second title; chips in outlet bar; "Kasir" in the sidebar; empty-cart hint, no promo block | ✅ |
| K2 | same | product list, 592 items | "1–60 dari 592", pages 1 2 … 10; Terlaris row; recent sales with time | ✅ |
| H1 | same | add item → Tahan; add another → Tertahan → Lanjutkan; Hapus | cart cleared and held; open cart held first on resume; delete removes it | ✅ 5/5 |
| M1 | same | Pilih member: 1 char; search; pick; remove | asks for 2; finds "Andi (contoh) M0001"; shown on the sale; removed | ✅ 4/4 (first run searched "ra", which matches neither of the store's 2 customers: test term, not a bug) |
| U1 | Jest | `CreateTransactionUseCase`: chosen member kept; note's customer wins; walk-in null | | ✅ 298 passed |
| U2 | Local app → production DB, try-out owner | `pnpm qa:contrast` desk and phone (member picker added to the open states) | 0 | ✅ 0 / 0 |
| W1 | Local app → production DB, workshop test tenant | `e2e/workshop/13-quick-member.spec.ts` (new), through the cart sheet: pick the member of B1234UJI, sell Jasa Servis Ringan, pay cash | the stamp card goes up by one | ❌ first run: the member list could not be clicked, the cart sheet's backdrop lay over it (both `z-50`, the sheet drawn later). Fixed: the member and held-sale modals are `z-[60]`. ✅ then: TRX-MX5WLECC-941HA, M0001, stamps 6 → 7 |
| W2 | same | whole workshop suite (`pnpm test:e2e:workshop`, 14 tests) | all pass | 10/14 on the first run; 13 (member), 12 (manual discounts, both) and 10 (quick cashier offline) passed. The 4 failures were tests out of date after earlier UI changes, not app faults: 01 and 09 found the plate and "Pelanggan umum" twice (the note opens in a modal over the list since 61a64dd, the card shows them too) → look inside `note-modal`; 05 and 11 were covered by the owner's setup guide, which opens by itself on a store not yet ready (the test store is in phase 2) → the test session marks every step seen; 12's price dialog matched twice (inside the note modal) → innermost dialog. ✅ 14/14 after the fixes (01 walk-in E2EW5WR0VB paid 110.000; 11 import 940 created, 940 skipped, 940 updated) |

The workshop test account's password was reset on 2 Dec (the old one was never stored); it is kept in `e2e/.env.workshop`
(git-ignored, readable by the laptop user only) with `E2E_EMAIL`, `WORKSHOP_E2E_BASE_URL` and
`PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium`. Rerun: `set -a; . e2e/.env.workshop; set +a; pnpm test:e2e:workshop`.

---

## 2026-12-02 · Service notes open in a modal over the list

- Nota Servis replaced the whole page with the note editor (back with "← Nota Servis"). A card now opens the note in
  a modal over the list (full screen on phones), with its own close button; Escape and a click outside close it;
  `?note=` still links to a note. The editor is unchanged inside (`inModal` only hides its back link); its pay bar
  stays at the bottom of the modal. Cards show the complaint, customer, mechanic, items, age and the note total.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local app → production DB, try-out owner (open and close only) | card → modal; Escape; close button; reload with `?note=` | modal over the list with the editor and pay bar; closes; the link opens it | ✅ 6/6; screenshots checked at 1440 and 390 px |
| S2 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · Long lists in pages; reports take a chosen date span

- With the shop's 577 parts, Produk and Inventori were one long scroll. `DataTable` now pages: 25 rows by default
  (25/50/100), "1–25 dari 592", page numbers. Lists the page loads in full page in the browser (Produk, Inventori,
  Riwayat per produk/harian/rincian, Diskon Manual, Pengguna); Transaksi and Riwayat Stok ask the server for one page
  at a time instead of "Muat lebih banyak". Riwayat Stok's search now runs on the server (product name/SKU, person,
  reason) so it covers every page.
- Laporan, Pendapatan and Riwayat Penjualan get "Pilih tanggal" next to Hari Ini/7/14/30/Semua: a from–to pair of
  WIB days. `dashboard.getStats/getSalesTrend/getTopProducts/getRecentTransactions/exportReport` and
  `transactions.manualDiscounts` take `from`/`to`; the trend has a point for every day of the span; exports print the span.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Unit (Jest) | span in getStats (both ends, swapped), trend points, export period line | as specified | ✅ suite 295 pass |
| S2 | Local app → production DB, try-out owner (read only, 592 products) | Produk: pager, page 2, search | 1–25 dari 592; 26–50 shows other rows; a search goes back to page 1 | ✅ |
| S3 | same | Inventori; Transaksi; Riwayat Stok + search "AKI DRYPLUS" | pages; the stock search runs on the server | ✅ 1–25 dari 587; 1–15 dari 15; 1–25 dari 366 → 1–2 dari 2 |
| S4 | same | Laporan: Pilih tanggal 01/11–30/11/2026; then 7 Hari; Riwayat | queries send from/to; cards show the span; a preset clears it | ✅ |
| S5 | same, 390 px | Laporan with dates; Produk pager | dates on their own row; pager clear of the scan button | ✅ after two fixes (dates squeezed the pills; the scan button covered "next") |
| S6 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · The client's own catalogue imported into the try-out store

- The shop sent two partial Excel files ("BARANG BENGKEL", 609 rows with costs but few prices; "Inventory Barang Mr.
  Bengkel", 901 rows with codes, stock and prices but few costs). Merged outside the repo into
  `proposals/2026-11-mr-bengkel/excel/Gabungan-Siap-Import.xlsx`: Inventory as the base, 35 missing costs taken from
  the other file by exact name, categories suggested from the name; sheets "Siap Import" (577), "Perlu Dilengkapi"
  (324: no or zero price, cost above price, duplicate names, negative stock) and "Konfirmasi (BARANG BENGKEL)" (524
  items only in the other file). The client still has to fill the rest.
- "Siap Import" imported into the try-out store (Bengkel Klien (Uji Coba)) through Produk → Import Excel, as the shop
  will use it.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local app → production DB, try-out owner | Import Excel preview of the merged file | the first sheet read, 577 rows ready, 353 with opening stock, outlet chosen | ✅ the dialog offered the three sheets and took "Siap Import" |
| S2 | same | Impor 577 baris (existing SKU: skip) | 577 new, 0 failed, 353 stocked | ✅ 577 / 0 updated / 0 skipped / 0 failed / 353 stocked |
| S3 | Production DB | products and stock against the file | 577 BRG products, 321 with cost, stock 1,675 | ✅ 577, 321, 1,675; 353 stock movements; BRG002, BRG121, BRG305 match name, price, cost and category |

Note: the 224 imported items with stock 0 get no stock row (the import records stock only above 0), so the setup
guide's "Catat stok awal" counts them as missing.

---

## 2026-12-02 · Checkboxes made less plain

- The user found the new checkbox still read as an old plain square when unchecked (the production CSS was live,
  not a cache). Now 18px with a 5px radius, a 1.5px border (#8A9188, 3.3:1) and a light shadow; hover turns the
  border teal with a light teal fill and ring; the tick and the dash pop in when checked. Chosen rows in Produk were
  already tinted teal.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local app → production DB, try-out owner (read only) | Produk: two rows ticked, hover on another | dash in "select all", ticked rows tinted, teal hover ring | ✅ screenshots checked at 2× |
| S2 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · Product export (round trip with the import); checkboxes in one enterprise style

- Produk → Export Excel (top right): the list as shown (search, category) in the import template's columns (SKU, Nama
  Barang, Jenis, Kategori, Harga Jual, Harga Modal, Barcode, Stok), so it can be edited in Excel and imported back.
  Jenis is Barang/Jasa/Menu/Paket, as the import reads it; Stok is today's total over all outlets for tracked items
  and empty for the rest (the import records stock for new products only). The headings live in one constant
  (`CATALOG_TEMPLATE_HEADER`) for the template and the export.
- Checkboxes, all 15 in the app, from one rule in `globals.css` after IBM Carbon and GitHub Primer: 16px box, 1px
  border with 3:1 contrast, 4px radius, Laku teal with a white tick when checked, a dash when indeterminate, a 2px
  focus ring. Products' "select all" shows the dash when some rows are chosen. Old per-box colour classes removed.
- Export file names are dated by the WIB business day (they used the UTC date: after midnight WIB the name still
  had yesterday's date). "Import Excel" has an upload icon instead of a download one.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local app → production DB, try-out owner (read only) | Produk → Export Excel | template columns, one row per product | ✅ 15 rows; Jasa without stock, Barang with stock |
| S2 | same | that file in Import Excel (preview only, not confirmed) | read back with no column errors | ✅ "15 siap diimpor, 10 dengan stok awal" |
| S3 | same | tick two rows, then "select all" | dash, then all ticked; 16px, 4px radius, teal | ✅ screenshots checked |
| S4 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · Cashier outlet bar and the product form polished

- Penjualan: the amber "Shift kasir belum dibuka" box and the green outlet box were two stacked coloured blocks. They
  are one white bar now: the outlet in a soft icon ring with its address, the shift as a small chip ("Shift belum
  dibuka" / "Shift aktif"), "Buka Shift" on phones, and "Ganti outlet". On phones the buttons wrap under the outlet.
- Tambah/Edit produk: was a narrow (max-w-md) column of fields with mixed uppercase labels and plain browser selects.
  Now max-w-2xl with a fixed header and footer, grouped in sections (Jenis, Identitas, Harga, Stok, Gambar), two
  columns from sm up, item type and stock as option cards with what each means, "Buat otomatis" next to the SKU and
  barcode labels, the combinations the server refuses (service + tracked stock, goods/bundle + recipe stock, service +
  wholesale tiers, menu + per-duration) disabled with a note, Escape closes. The pill-shaped fields stay (app rule).

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local app → production DB, try-out owner (read only) | Penjualan at 1440 px and 390 px | one outlet bar, nothing cut off | ✅ screenshots checked ("Ganti outlet" was cut off at 390 px on the first pass; it wraps now) |
| S2 | same | Produk → Tambah at 1440 px and 390 px; choose Jasa | sections, cards; "Dilacak" disabled for Jasa and "Tidak dilacak" chosen; Escape closes | ✅ (form opened only, nothing saved) |
| S3 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · Cashier page showed every stocked product "Habis" after another account used the browser

- Found by the user on `abdulgofurcoc5@gmail.com` (Uji Bengkel (test)): Gudang had stock, the cashier page offered the
  services only. Not a cache. The cashier page keeps the chosen outlet (and the cart) in `localStorage`; a browser
  where another account had logged in still held that account's outlet. The page never checked it against this
  account's outlets, so it did not pick the store's only outlet, the server refused the outlet's stock (403), and an
  unknown stock was drawn as 0: every tracked product "Habis", services still sellable. The other account's cart
  showed too.
- Fix: once the account's outlets are known from the server, an outlet that is not one of them is forgotten with its
  cart (the only outlet is picked again); a stock not known yet is shown as nothing, never as "Habis". The service
  notes page already checked its outlet against the list.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Production, the user's Brave, coc5 (read only) | `stock.getInventoryList` for the outlet and for all | the stock the warehouse shows | ✅ Busi 33, Kampas 78, Oli AHM 66, Oli Federal 0 (never recorded); server right |
| S2 | Local app → production DB, try-out owner, before the fix | another store's outlet id and a cart line in `localStorage`, open Penjualan | (reproduce) | ❌ inventory 403, 10 "Habis", 0 stock shown, outlet not picked, other cart shown |
| S3 | same, after the fix | same | outlet picked, stock shown, other cart gone | ✅ inventory 200, 0 "Habis", stock shown ("Sisa 3", …), outlet stored is the store's own |
| S4 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · Export buttons at the top of every page

- Laporan had its export at the bottom of the page behind an "Export Data" panel, Riwayat had an export section at
  the bottom, and Transaksi, Inventori and Riwayat Stok had theirs on the table's toolbar (Inventori's under a first
  table). Every export now sits in the page header, top right next to the title (top of the page on phones):
  "Export Excel" as the main button, "Export PDF" next to it where there is one. Laporan reads the report when a
  button is pressed, so there is no panel to open first.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local app → production DB, try-out owner (read only) | Laporan, Riwayat, Transaksi, Inventori, Riwayat Stok at 1440 px and 390 px | Export Excel at the same place on every page | ✅ y = 85 px on desk, 77 px on phone, all five; screenshots checked |
| S2 | same | Laporan → Export Excel | a download | ✅ `laporan-keuangan-2026-12-02.xlsx` |
| S3 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · Stat cards in the dashboard's style

- The stat cards on Inventori and nine other pages (tinted boxes, coloured labels; the superadmin panel had its own
  with gradient icon tiles) now use the dashboard KPI card's look: white glass panel, dark label, big number, the icon
  in a soft ring from the dashboard palette, a grey note. One component (`src/components/ui/StatCard.tsx`); the admin
  panel uses it too.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local app → production DB, try-out owner (read only) | Inventori, Produk, Outlet, Alert, Pengeluaran, Pembayaran, Riwayat, Pendapatan, Laporan at 1440 px and 390 px | new cards, two per row on phones | ✅ screenshots checked; Shift & Tutup Hari shows no cards without a shift; the superadmin panel not opened (no superadmin test login) |
| S2 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

---

## 2026-12-02 · Setup status moved into the sidebar logo

- The setup card under the profile took room from the menu (user, 2 Dec). As in Edura Teacher, the store's logo in
  the sidebar header now opens the guide: a ring around it fills with progress, a badge counts the required steps
  left, and "Fase 2/4 · Barang & jasa" sits under the store name, in the header's existing height. Once the store is
  ready the header is the plain logo and name again. The icon rail keeps its small guide button; phones keep the
  top-bar button.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Local app → production DB, new throwaway store `E2E Toko Setup 3` | the 18-check browser run of 1 Dec, reading progress from the logo's label | as on 1 Dec | ✅ 17/18; S3 counted "Opsional" twice, it is three times since phase 3 is labelled "Opsional" (test fixed) |
| S2 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

The store was deleted afterwards with `scripts/e2e-delete-tenants.sql` (1 tenant, audit trigger on, 7 tenants left).

---

## 2026-12-01 · Owner setup guide: the store's phase in the sidebar and a tour through each step

- A new owner had no path from an empty store to the first day at the counter. The sidebar now shows "Persiapan toko":
  the phase (1 Profil toko, 2 Barang & jasa, 3 Pembayaran & tim, 4 Mulai jualan), progress over the required steps and
  the next one; it opens a guide with one button for that step (modelled on Edura Teacher's Asisten Cerdas). The page a
  step leads to shows a banner with what to do there, and once it is done, the button to the next step. Phones get a
  guide button in the top bar. Owners and admins only.
- Steps are done by what the store has (`businessProfile.setupGuide`, `src/domain/services/SetupGuide.ts`): outlet
  address, a product, opening stock for every tracked product (inventory module, when there are tracked products),
  a mechanic (workshop module), a completed sale, a closed shift. QRIS/transfer and cashier accounts are optional and
  never hold the store back, as in Shopify's and Square's setup guides. Once ready the owner can hide it; Bantuan →
  "Panduan persiapan toko" opens it again.
- The outlet form had no address field although the receipt prints the outlet's address: `outlets.create/update` take
  `address` now, and an outlet card without one says so.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Unit (Jest) | `buildSetupGuide`: new store, phases, remaining counts, untracked-only store, workshop, optional steps, stock missing after a sale | as specified | ✅ 8/8; suite 292 pass |
| S2 | Local app → production DB, new throwaway store `agdscid+e2e-setup-<run>@gmail.com` (RETAIL, registered and verified on localhost) | first login | the guide opens by itself: "Fase 1 dari 4: Profil toko", 1 of 6, two optional steps | ✅ |
| S3 | same | "Buka Outlet" → banner on Outlet → Edit, fill Alamat, save | step done on the page, next "Tambah produk atau jasa"; sidebar "Fase 2 dari 4"; no pop-up over the page | ✅ |
| S4 | same | product and goods-in through the API, then the dashboard | next "Catat stok awal", then phase 4 "Buka shift dan catat penjualan pertama" at 4/6; the guide opens again on progress | ✅ |
| S5 | same | workshop module switched on | "Tambah mekanik" in phase 2, 4/7 (switched off again after) | ✅ |
| S6 | same, phone 390 px (same context) | top-bar button, then the guide | button with 2 steps left; the guide as a bottom sheet | ✅ |
| S7 | Local app → production DB, try-out owner (read only) | `businessProfile.setupGuide` | sale, stock, mechanic, staff done; outlet address, QRIS and closing a shift open (the store has one shift, still open) | ✅ 5/7, matches the data |
| S8 | same throwaway store | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 after darkening three colours on Langganan (free plan cards, not seen on the test tenants before) |

The first run failed at login: a new account must verify its email first. The token was read from `users` and sent
to `auth.verifyEmail`, as `scripts/e2e-cashier-flow.mjs` does. The guide's device memory was first keyed by a user id
that the stored user does not have, so it never showed; it is keyed by the account's email now. The two throwaway stores
(`E2E Toko Setup`, `E2E Toko Setup 2`) were deleted on 2 Dec with `scripts/e2e-delete-tenants.sql`, after a fresh
backup (`lakupos-2026-12-02_0000.dump.age`, restore test OK: 58 tables, 5712 rows, latest migration 075). The first
run stopped on a foreign key from `device_sync_status` and rolled back; the script now also clears the 18 tenant tables
added since it was written (refunds, exchanges, service notes, members, mechanics, offline ops, WhatsApp outbox, …).
After it: 0 rows of the two stores, audit-log trigger enabled, 7 tenants left.

---

## 2026-12-01 · Inventory lists stock-tracked products only; a rejected refresh token answers 401

- Inventori (and the stock pickers that use `stock.getInventoryList`) listed services with stock 0 "Habis". The list now
  holds TRACKED products only, as the stock page already promised. It also read products with `limit 10000` (the
  database returns 1000; Bengkel Klien has ~900 parts) and made one stock query per product: products are now read 1000 at
  a time and every level comes from one paged `current_stock_levels` call (migration 057). Riwayat shows "—" as the
  stock of an untracked product instead of a red "0 unit".
- `auth.refresh` answered 500 for a missing, unknown, expired, reused or revoked refresh token, and cleared the
  cookies on any failure, a database error included. Now: token not accepted → 401 UNAUTHORIZED, cookies cleared;
  server failure → 500, cookies kept. The browser already sends the user to the login page on either.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| S1 | Unit (Jest) | Refresh use case: accepted, no cookie, rejected, server failure | tokens set / missing / rejected + cleared / thrown, cookies kept | ✅ 4/4; suite 284 pass |
| S2 | Local app → production DB, try-out owner (Bengkel Klien Uji Coba: 15 products, 10 tracked, 5 services) | `stock.getInventoryList` against the database | the 10 tracked products, no service, each stock = latest `daily_stock` rows | ✅ 10/10, 0 services, 0 differences |
| S3 | same | `auth.refresh` with the session's token, then without a cookie, then with an unknown token; the session after | 200 + new cookie; 401; 401 UNAUTHORIZED; still works | ✅ (was 500 for the two rejections) |
| S4 | same, browser | Inventori; Riwayat (Semua); Kasir: tap "Jasa Ganti Kampas Rem" | no services; "—" as a service's stock; the service is not "out of stock" and goes in the cart | ✅ Keranjang 1, Rp 20.000 |
| S5 | same | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 |

The reused-token case was not replayed on the try-out account (it revokes every session of that account, which the
client may be using); it is covered by S1 and by the 1 Dec harness incident above.

---

## 2026-12-01 · Tables in one style; every export to Excel/PDF, whole lists, WIB

Every list table now uses `src/components/ui/DataTable.tsx`, the Riwayat Pergerakan Stok look (bordered card, grey
header bar with small upper-case column names, divided rows, row count in a footer, one card per row on phones):
transactions, stock history, inventory, products, users, audit log, sales history (3 tables, with totals rows), manual
discount report; the admin, dashboard, import preview and store-domain tables take the same header. Exports share
`src/lib/exporters/sheet.ts`: Excel (.xlsx, real numbers `#,##0` and real dates in WIB, totals row with `SUM`,
autofilter; Excel in Indonesian locale reads a comma CSV as one column, so CSV is gone) and PDF (store name, period,
outlet, generated time in WIB, summary boxes, totals, "Halaman x dari y").

Bugs found before the change:
- Laporan → Export "PDF" downloaded a `.txt` with zeros (it read `data.stats`, which the API never sent); CSV held only the daily trend.
- Transactions export asked for 5000 rows in one request; the database answers at most 1000, so larger exports were cut without warning. The list page only ever showed the first 50 sales.
- `transactions.getSummary` and its refunds were read in one request each, so a period with more than 1000 sales was summed short.
- Riwayat Penjualan's "Laporan Per Produk" was added up from the 50 latest sales only, and its export buttons were disabled ("segera hadir"). It now reads per-product totals for the whole period from the database (`getTopProducts`, up to 1000 products).
- Export times used the device's time zone; dates in tables now always show WIB.

| # | Environment | Scenario | Expected | Result |
|---|---|---|---|---|
| T1 | Unit (Jest) | Excel writer: sheets, numbers, WIB date serial, `SUM` totals; PDF without Excel-only columns; paging drops a row repeated at a page edge and reports the cap; finance report sheets, shares, missing cost note | pass | ✅ 8/8; whole suite 280 pass |
| T2 | Local app → production DB, test tenant | Transactions → Export Excel | all 279 sales (list shows 50), no duplicate numbers, net total row = sum, dates are Excel dates `dd/mm/yyyy hh:mm` | ✅ 279/279, total Rp 11.177.028,57 = sum |
| T3 | same | Transactions → Export PDF | a PDF | ✅ |
| T4 | same | Pergerakan Stok → Export Excel | every movement | ✅ 72/72 |
| T5 | same | Inventori → Export Excel | stock total, stock per outlet, value, "Hitung fisik" column | ✅ |
| T6 | same | Laporan → Export Data → Excel / PDF | sheets Ringkasan, Penjualan harian, Produk terlaris; revenue a number; a real PDF | ✅ |
| T7 | same | Riwayat → Export Excel / PDF | 3 sheets; a PDF | ✅ |
| T8 | Sample data, `TZ=America/New_York` | Render both exporters to files, read back, PDF pages to PNG | WIB times, tidy columns, totals, page footer | ✅ (01:00Z shows 08:00) |
| T9 | Local app, try-out owner | `pnpm qa:contrast` desk and phone | 0 | ✅ 0 / 0 on 31 pages |

Test-harness incident: the screenshot script opened several browser contexts from one saved session
(`e2e/.auth/workshop.json`); the second refresh with the same token was taken as token reuse and every refresh token of
the test account was revoked (`auth.refresh` answered 500, "Refresh token already used"). Working as designed. The next
workshop E2E run needs `WORKSHOP_TEST_PASSWORD` to log in again; one context per saved session from now on.
(Small follow-up: a reused refresh token should answer 401, not 500.)

---

## 2026-12-01 · Catat Stok redesigned; reasons kept on stock movements, migration 075

The stock page had two forms (goods in, then an adjustment), a date field the server never used, stat cards unrelated
to recording stock, and an adjustment whose reason and photo were dropped (only the quantity reached the server). Now,
as in Square's or SHOPLINE's stock actions: one card with "Barang datang" / "Kurangi stok", a searchable item list with
stock, a − qty + stepper with quick adds, a reason (chips for taking out, an optional note for goods in), the level
before and after, and one button; beside it "Perlu diisi ulang" with an "Isi" button that starts goods in for that
item, and the last five records. The photo field was removed rather than kept without being stored.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 56.1 | Production DB | 075 dry run (BEGIN … ROLLBACK: one new function version), apply, record, reload; smoke test 4 s later | ✅ 4/4 (`E2E-SMK-MX4M2YZ3-*`); one `stock_record_movement` version left |
| 56.2 | API, localhost app → production DB, workshop test tenant (`stock-api.mjs`) | Goods in +3 with a note; taking out without a reason refused; −2 "Rusak"; more than there is refused; an older call without type or reason still records; warehouse history shows both with type and reason, plus the untyped row; sales history does not; level back to start | ✅ 9/9 |
| 56.3 | Browser, localhost | Pick an item by search, +1 saved; "Kurangi stok" waits for a reason; −1 "Rusak" saved, level back to start; "Baru dicatat" shows both with type and reason; screenshots desk and phone | ✅ 4/4 |
| 56.4 | Contrast QA, Jest, lint | desk and phone | ✅ 0, 274 pass, 0 errors |

---

## 2026-12-01 · Static QRIS tracked without a payment gateway, migration 074 (production DB, localhost app)

A static QRIS reports nothing to the app; the payment only shows in the store's bank or e-wallet app. Now: the QRIS image
the owner uploads is read in the browser and its text kept; checkout shows the store's QRIS with the sale's amount in it
(the customer cannot mistype it); a few rupiah of unique code are added only when another QRIS payment of the same
amount is still waiting; the cashier confirms with the reference from the payment notification, which can pay one
sale only; the owner's Tembusan Kasir lists QRIS confirmations (not counted as unread).

| # | Environment | Scenario | Result |
|---|---|---|---|
| 55.1 | Jest (`qrisPayload.test.ts`, use case) | CRC16-CCITT, a valid QRIS and its merchant/NMID, refusals (bad CRC, other currency, plain text), amount filled in (dynamic, tag 54 in order, valid CRC), amount replaced not duplicated, unique code only on a clash, reference normalised; the reference passed through | ✅ 8/8, whole suite 274 pass |
| 55.2 | Production DB | Dry run inside BEGIN … ROLLBACK, then apply 074, record it, reload schema; smoke test 4 s later (cash, transfer + confirm without reference, sales read back with items) | ✅ 4/4 (`E2E-SMK-MX4LI4ZL-*`) |
| 55.3 | API, localhost app → production DB, workshop test tenant (`qris-api.mjs`, a made-up QRIS "UJI BENGKEL TEST") | QRIS text saved, junk refused, kept when saving without re-reading; checkout waits with the amount in the QRIS and a valid CRC; a second sale of the same amount gets code 1, a retry keeps it; confirm without or with a 3-character reference refused; confirmed with a reference typed in lower case with a dash; the same reference refused for the second sale; second sale confirmed with its own; both sales completed at the total; the owner's notices list both with references and the amount paid | ✅ 14/14 (`E2E-QR-*`); test tenant QRIS left inactive |
| 55.4 | Production DB | `reconcile_tenant` on the test tenant after the QRIS sales | ✅ 0 differences |
| 55.5 | Browser, localhost | Settings: upload → "QRIS terbaca: UJI BENGKEL TEST · NMID …"; cashier: QRIS screen with the amount QR, amount paid, reference field; cancelled | ✅ |
| 55.6 | Contrast QA | desk and phone | ✅ 0 |
| 55.7 | Real bank/e-wallet app scanning the amount QR | Needs the store's own QRIS and a phone | ⏳ |

---

## 2026-12-01 · Cashier product picker: one tap adds; filter rows tidied

The quick cashier used to need two steps per item (select the product, then "Tambah ke Keranjang" in a panel below)
and stacked a second SKU box, a camera button, the search, a category dropdown and, on phones, category pills. Now,
as in Square or Shopify POS, a tap (or the row's +) adds one, a − qty + stepper shows on products in the cart, Enter on
the only search result adds it, the SKU box is gone (the search and the USB scanner take codes) and categories are one
row of chips. The shared filter row (`FilterBar`: Riwayat, Pendapatan, Laporan Keuangan, Dasbor) had controls of
different heights; every filter control is now 40px, the period pills share the width on phones, and Riwayat puts the
search on its own line above outlet, product and period.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 54.1 | Browser, localhost app, workshop test tenant | Tap adds 1; + adds another; − takes one off; the last − removes the line; Enter on the only result adds it and clears the search; a typed SKU goes in; Enter with several results adds nothing; a category chip narrows the list; an out-of-stock item cannot be added | ✅ 9/9 |
| 54.2 | Playwright workshop suite, specs 10 and 12 (updated: no separate add button) | Offline quick sale reaches the server; note and quick-cashier discounts, void with reason and PIN | ✅ 3/3 (`TRX-MX4JFDU6-3R3FV`, `TRX-MX4JFMIL-XMJB2`, `TRX-MX4JFXGJ-26R71`) |
| 54.3 | Screenshots 1440, 820, 360 px | Picker list and grid; filter rows on the four pages; no horizontal overflow | ✅ after evening out the period pills on phones |
| 54.4 | Contrast QA, Jest, lint | desk and phone | ✅ 0 findings, 265 pass, 0 errors |

Then, on the owner's request, the cart button left the top bar: on desktop the cart drawer opens from "Keranjang (n)" in
the checkout card, whose Bayar button is about a fifth bigger (58px); on phones the bottom bar's total opens the cart
and its Bayar is bigger and green. Specs 10 and 12 pass again (3/3, `12` now opens the drawer with "Keranjang");
contrast QA 0 on desk and phone (the phone run has 10 open states, not 11: the cart button only shows with items in
the cart, and QA starts with an empty one).

Found on the way: the local dev server had not picked up the earlier `button` radius rule in `globals.css` (production
had it); restarting the dev server fixed the local view.

---

## 2026-12-01 · Dashboard back to the reference style (dreamspos, 26 Nov)

The outside audit found that `8459db6` (28 Nov) had simplified the dashboard the owner asked to be "more attractive,
livelier charts" after the dreamspos laundry-pos reference (26 Nov), without being asked. Rebuilt in that spirit, not
its layout, with the store's own data: four KPI cards (icon in a coloured ring, change chip, small bars), quick links
as tiles, the best customer as a gradient hero card (initials, champion, next two, share of revenue), daily sales
beside today's hours, payment donut, fading bars for best sellers, column bars for categories, recent sales with
initials and method chips, the owner's notices beside them, mechanics, low stock and devices at the bottom. The old
layout's empty block next to the right column is gone (rows align to the top).

| # | Environment | Scenario | Result |
|---|---|---|---|
| 53.1 | Browser, localhost app, workshop test tenant | Dashboard desk (1440) and phone (390): no cut-off figures or labels, initials from names with brackets | ✅ after fixing truncated KPI values and quick links on phones |
| 53.2 | Contrast QA, try-out owner | desk and phone | ✅ 0 after darkening the low-stock warning icon on Gudang → Stok / Inventaris (1.91:1, not from this change) |
| 53.3 | Jest, lint | whole suite | ✅ 265 pass, 0 lint errors |
| 53.4 | Same, after the owner asked for more colour | Daily bars one colour per day (services in a lighter shade), donut for categories, payment methods as coloured columns, one colour per best seller; contrast QA desk and phone | ✅ 0 findings |

---

## 2026-12-01 · Dashboard data fixes from an outside audit (Muse AI)

An outside audit of 24–30 Nov named two dashboard bugs. Checked against the code before fixing:
- **Refunds not paged (valid):** `fetchRefunds` in `SupabaseDashboardOverview.ts` read only PostgREST's first 1000
  rows while the sales were paged, so a period with more refunds would show revenue too high. Now paged the same way;
  both sort by `created_at, id` so pages neither skip nor repeat rows.
- **Recent transactions (half valid):** the Pendapatan page listed voided and unpaid sales in green as money taken; it
  now asks for completed sales only (`statuses`). The Riwayat page keeps every status, as it shows a status badge.
  The audit's other claim, that the limit counted item lines, was wrong: it counts sales, each listed once per line.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 52.1 | Jest | Statuses passed through; no query without outlets | ✅ 6/6 dashboard tests |
| 52.2 | API, localhost app → production DB, workshop test tenant | Overview for 30 days loads; history list has voided, completed, refunded; revenue list only completed; 50 sales gave 51 rows | ✅ 4/4 |

---

## 2026-12-01 · Server-trusted discounts and offline sales (audit branch), discounts follow the PIN setting

An outside audit (branch `fix/server-trusted-discounts-offline`, commit `b2eece5`) closed ways a client could make the
server accept what it says: an offline sale's promotion discount is priced again from the promotion as it stood then;
offline sales must be at most 7 days old, not in the future and inside their shift; they count toward the plan limit
with 20% headroom (only the free plan has a limit); a device named on a sale must be registered and active. It also
made discounts above 10% need a manager, which conflicted with the client's choice of corrections without a PIN, so
that check now applies only to stores in **Wajibkan PIN** mode and also covers service-note prices
(`docs/BENGKEL_MODULE.md` → Manual discounts).

| # | Environment | Scenario | Result |
|---|---|---|---|
| 51.1 | Production DB (read) | Which roles hold the discount permissions | CASHIER `apply_small` only; OWNER also `apply_large`. No registered devices, no sale with a device id in 30 days (the device check refuses nothing today) |
| 51.2 | Jest | Audit branch alone, then with the PIN-setting change: offline time window, plan headroom, discount tiers incl. note prices, no check in a no-PIN store | ✅ 262/264, then 264/266 pass (2 skipped as before) |
| 51.3 | API, localhost app → production DB, try-out store "Bengkel Klien (Uji Coba)" (no PIN), **cashier** account | Cash sale with 30% off (`OTHER`, with a note) on the cashier screen | ✅ accepted, discount and reason recorded (`E2E-DISC-MX4FJ4Z6`, Rp 73.500 off Rp 245.000), then voided at once |
| 51.4 | — | Cashier refused above 10% in a Wajibkan PIN store | Unit tests only (no cashier account on the PIN-mode test tenant) |

---

## 2026-12-01 · Cash drawer through the XS80 (laptop, Linux/CUPS, klien.example)

The drawer is plugged into the XS80's drawer port; the printer gives it the pulse. Setup as in the 27 Nov printer
entry (queue `XS80`, zj-58 driver), plus the queue options `OptionCash1=True` and `CashDrawer1Setting=1BeforePrinting`
(set with `lpadmin`; pulse 128 ms on / 160 ms off, the driver default). The browser cannot send the drawer command
itself, so the drawer opens on every receipt that prints (cash or not, and reprints), like most small POS setups.

| # | Step | Expected | Actual |
|---|---|---|---|
| 50.1 | Raw ESC/POS `ESC p 0 25 250` through CUPS (`lp -o raw`, job XS80-14) | Drawer opens, nothing prints | ✅ user confirmed |
| 50.2 | Short text job through the driver after setting the queue options (XS80-15) | Drawer opens, then the text prints | ✅ user confirmed |
| 50.3 | klien.example, try-out store "Bengkel Klien (Uji Coba)", cashier account, new Chromium profile (`~/.local/share/lakupos-kasir-chromium`): cash sale, Print Struk through the dialog (XS80, margins None) | Drawer opens, receipt prints and cuts | ✅ user confirmed |

On the workshop PC the same lives in the printer driver: "open drawer before printing" (`deployment/kasir-windows/README.md`).

---

## 2026-11-30 · WhatsApp to the owner and the customer, migration 073 (local Postgres, then production DB and localhost app)

Voids, refunds and exchanges go to up to 3 owner numbers; a paid sale's receipt goes to the customer on the sale as text
(not an image), or by hand from Transaksi → Kirim WA. Messages are queued by a deferred trigger on the sale history in the
same transaction and sent through the WhatsApp Cloud API (`docs/WHATSAPP.md`). No WhatsApp Business number is connected
yet, so nothing was sent to Meta in these runs; the sender was tested against a mocked API.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 49.1 | Local Postgres (`test-whatsapp.sql`) | Number normalising; receipt for a sale with a customer, none without; direct void to both numbers with cashier, reason, direct; refund; exchange told once (not its refund too); a PIN request tells nobody until approved, then names the approver; a rolled-back void queues nothing; switched off queues nothing; a customer number that is not a number does not fail the sale; claim hands rows out once, re-hands a stale one, gives up after 3 days; reconciliation clean | ✅ 16/16 |
| 49.2 | Local Postgres, earlier suites with the trigger on | sales 17, ledger 13, checkout 14, refund 18, guards 13, stock ledger 6, exchange 20, direct 11; reconcile 2/3 | ✅ same as with the trigger off (reconcile C1 and one exchange check also miss with it off: their test data depends on the date) |
| 49.3 | Production DB | Apply 073, record it, reload schema; checkout smoke test 40 s later | ✅ 7/7 (`E2E-CK-MX2MWAFT-*`) |
| 49.4 | Jest (`whatsappText.test.ts`, `whatsapp.test.ts`) | Wording of both templates and the plain receipt, WIB time, long item lists; Cloud API request shape, retry vs give-up, sent/pending/failed updates | ✅ 8/8, 5/5; whole suite 245 pass |
| 49.5 | API, localhost app, workshop test tenant (`wa-api.mjs`) | Bad number and reports without a number refused; numbers saved as 62… without duplicates; no-PIN void → 2 messages; refund → 2; paid note for a customer with a number → receipt to it; receipt text and the customer's number; sending from the store and the test message refused while not connected; a voided sale has no receipt; switched off → nothing | ✅ 12/12 (`E2E-WA-MX2MXXQ7-1..4`); settings and PIN mode restored, test rows to the fake 0800 numbers deleted |
| 49.6 | Browser, localhost app | Settings card (not connected, suggested number, toggles, last messages) and the Kirim WA modal, desk and phone | ✅ after one fix: the suggested number looked saved while Save was disabled |
| 49.7 | Contrast QA (`pnpm qa:contrast`, Kirim WA modal added) | desk and phone | ✅ 0 findings (31 pages; 10 open states desk, 11 phone) |
| 49.8 | Real WhatsApp delivery | Needs the WhatsApp Business number and approved templates | ⏳ |

---

## 2026-11-29 · Store domains from the superadmin panel; Laku POS mark when a store has no logo

Store domains are no longer listed in code: any host that is not Laku POS's own (`lakupos.vercel.app`,
`agdspos.vercel.app`, `*.vercel.app`, localhost) is a store domain, matched to its store by `tenants.custom_domain`.
The superadmin tenant page has a "Domain toko" card: set or remove the domain, the DNS records to set, and a status
check (DNS points to Vercel, HTTPS answers). With `VERCEL_API_TOKEN` on the server the domain and its www are attached
to the Vercel project automatically; without it the card shows the two `vercel domains add` commands and the general
records (A @ 76.76.21.21, CNAME www cname.vercel-dns.com).

| # | Environment | Scenario | Result |
|---|---|---|---|
| 48.1 | Jest (`storeHosts.test.ts`) | Platform hosts, store domains with www and port, normalising typed domains | ✅ 3/3 |
| 48.2 | Live DNS/HTTPS (`domainStatus`) | klien.example: Vercel addresses, HTTPS answers; example.com: not Vercel | ✅ |
| 48.3 | Browser, local app with klien.example mapped to it | Store without a logo shows the Laku POS mark next to "Bengkel Klien" (desk and phone); earlier checks still pass | ✅ 6/6 |
| 48.4 | Superadmin card | Not run in a browser: needs the owner's superadmin account (the owner tests the superadmin panel) | ⏳ |

---

## 2026-11-29 · klien.example: the store's own domain and login page, migration 072

klien.example (Rumahweb) attached to the Vercel project with www; DNS A @ 216.198.79.1 / 64.29.17.1 and CNAME www;
Let's Encrypt certificate issued by Vercel. `tenants.custom_domain` links the domain to its store (now the try-out
store "Bengkel Klien (Uji Coba)", display name "Bengkel Klien"; move to the real store at go-live).
Store domains are listed in `src/lib/business/storeHosts.ts`.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 47.1 | Production | `vercel domains verify` both names: configured correctly; https 200 with a certificate for both names; http → https 308 | ✅ |
| 47.2 | Production | Apply 072, record; checkout smoke test 7/7 | ✅ |
| 47.3 | Browser, local app with klien.example mapped to it (`store-login.mjs`) | `/` goes to `/login`; the page shows "Bengkel Klien" and its mark, no Laku POS product panel, no sign-up link or tab, "Didukung oleh Laku POS" at the bottom; `/register` goes to `/login`; the Laku POS login is unchanged on other hosts | ✅ 6/6, desk and phone |
| 47.4 | same | The Next.js "1 Issue" badge seen in the screenshots | Dev only: Next warns about cross-origin dev requests from klien.example to the local server |

---

## 2026-11-29 · Store name and logo in the sidebar, migration 071 (production DB, localhost app)

A store's owner or admin sets the name and logo shown at the top of the sidebar (Pengaturan → Jenis Usaha →
Tampilan toko). `tenants.display_name` / `tenants.logo_url`, public bucket `tenant-logos` (PNG/JPEG/WebP, 512 KB).

| # | Environment | Scenario | Result |
|---|---|---|---|
| 46.1 | Production | Apply 071, record; checkout smoke test 7/7 ten seconds after; bucket public with the 512 KB limit | ✅ |
| 46.2 | Localhost app, workshop test tenant (`brand-api.mjs`) | Set name and upload a PNG: `branding` returns both, the file is public as image/png; SVG refused (`LOGO_TYPE`), 1 MB refused, 41-character name refused; sidebar shows the name and logo; remove both: back to Laku POS | ✅ 7/8 |
| 46.3 | same | "A new logo replaces the old file": the old URL still answered 200 | Not a bug: the bucket held no files afterwards (checked in `storage.objects`); the 200 came from the storage CDN cache |
| 46.4 | Contrast QA desk and phone | | ✅ 0 findings |

The test tenant was put back to the Laku POS name and logo afterwards.

---

## 2026-11-29 · Corrections without a PIN, notices for the owner, migration 070 (local Postgres, then production DB and localhost app)

Asked by the client (Bengkel Klien): the owner is rarely in the store, so voids, refunds and exchanges should not wait
for the owner's PIN; everything stays recorded and the owner always gets a copy. Per store setting
`tenants.corrections_need_approval` (default true, as before); Bengkel Klien (Uji Coba) set to false on production.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 45.1 | Local Postgres (`acid/test-direct.sql`) | A store that needs approval refuses a direct correction; direct void, item refund (cash out of the drawer) and money-back exchange run at once, approved by the cashier, marked direct, no PIN time; the void day rule still refuses and records nothing; notices list void, refund, exchange once (not its refund too) and manual discount, newest first, naming the cashier; unread 4 for the owner, 0 for the cashier, 0 after the owner opens them; the history behind them cannot be deleted; reconciliation clean | ✅ 11/11 |
| 45.2 | Production | Apply 070, record; checkout smoke test 7/7 ten seconds after | ✅ |
| 45.3 | Localhost app, workshop test tenant (`direct-api.mjs`) | `businessProfile.setCorrectionApproval(false)`; void, refund and money-back exchange run at once (`applied: true`); `notices.list` shows the three as "no PIN", not unread for the one who did them; back to `true`: a void waits for approval again (rejected afterwards) | ✅ 8/8 (E2E-DIR-MX1USD2C-*) |
| 45.4 | Browser | Dashboard panel "Tembusan kasir" on the test tenant; on the client try-out store: the setting card (no PIN) and the refund form saying it runs at once (opened, not sent; `notices.markSeen` and the refund call blocked in the script) | ✅ |
| 45.5 | same | **Found:** a notice for an exchange that needed no approval ended in a lone "·"; the setting's title read "need a PIN" while it was off | fixed |

---

## 2026-11-29 · Exchanges (tukar barang), migration 069 (local Postgres, then production DB and localhost app)

Exchange flow as in Square and Shopify POS (`docs/ACID_AUDIT_REPORT.md` section 12, item 9).

| # | Environment | Scenario | Result |
|---|---|---|---|
| 44.1 | Local Postgres (`acid/test-exchange.sql`) | 21 checks: up-exchange with change, drawer +difference only, stock both ways, history on both sales, replay, even exchange, money back refused without approval and run by the approval (cash out of the drawer), no void of an exchange sale, over-return / short cash / missing stock undo everything, reconciliation clean, trial reset | ✅ 21/21; earlier suites (sales 17, ledger 13, checkout 14, refund 18, guards 13, stock ledger 6, reconcile 3) still pass |
| 44.2 | same | **Bug found:** the second history event of an exchange reused the first one's operation id and was dropped as a duplicate | fixed before production (`exchange-sale:` id) |
| 44.3 | same | **Bug found in 068:** two stock movements of one product in one transaction (exchange of the same product) got the same timestamp, so the nightly stock-chain check reported a false gap | fixed in 069: `stock_movements.created_at` defaults to `clock_timestamp()` |
| 44.4 | Production | Apply 069, record; checkout smoke test 7/7 ten seconds after; sale list with embeds reads; `reconcile_all` 0 differences on 3 tenants | ✅ |
| 44.5 | Localhost app, workshop test tenant (`exchange-api.mjs`) | Preview prices both sides; up-exchange paid cash with change; retry returns the same exchange; original refunded, new sale credit; history shows EXCHANGE_ISSUED; void of the exchange sale refused; money back waits for approval then runs on PIN; even exchange | ✅ 9/9 (E2E-EX-MX1RW2Q8-*) |
| 44.6 | same | **Bug found:** a retry after the exchange went through was refused (the router priced the exchange again, and the original had nothing left) | fixed: the router returns the stored exchange first |
| 44.7 | same | Exchange from a paid service note (TRX-MX1M86DR-6QN0U → E2E-EXN-MX1S0DW0): new sale keeps the motor, is not a note checkout; service history lists the returned part and the replacements | ✅ |
| 44.8 | Browser, localhost (`exchange-ui.mjs`) | /transactions → Tukar: return 1 labour, add a spark plug, server difference Rp 10.000, cash 20.000, change 10.000, reason chip, complete; toast and "Hasil tukar barang" mark | ✅ 3/3 (E2E-EXUI-MX1RYPLW) |
| 44.9 | same | **Bugs found:** the reason `<label>` wrapped the reason chips, so the first chip took the label's name; Void showed on exchange sales | fixed |
| 44.10 | Browser | /approvals card for a money-back exchange: returned lines and "Ganti dengan 1× Jasa Ganti Oli"; rejected afterwards (E2E-EXAP-MX1S0RS2) | ✅ |

---

## 2026-11-29 · Nightly reconciliation, migration 068 (local Postgres, then production DB)

Phase 6 of `docs/ACID_AUDIT_REPORT.md` (section 5.7).

`reconcile_tenant` compares what was built from the sales with the sales themselves:
- daily sales;
- the stock movement chain and the current level;
- paid payments against completed sales;
- the last history snapshot against the status;
- refund totals against refund records.

`reconcile_all` runs it for every tenant with sales and keeps the result in `reconciliation_runs`. It runs nightly (Vercel cron `/api/cron/reconcile`, 03:00 WIB) and from the superadmin panel ("Cek sekarang"). It reads only and repairs nothing.

The stock, payment, history and refund checks cover rows from 2026-11-29 10:00 UTC, once all of 061–067 was deployed.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 43.1 | Local Postgres | Migration applies, and applies again; data written by the sale, checkout and refund suites | ✅ no differences |
| 43.2 | same | Inside a rolled-back transaction, with triggers off, break one of each: a daily sales row, a stock level, a movement out of chain, a payment cancelled, a status changed without history, a refund total | ✅ all six checks report it |
| 43.3 | Production | Apply 068, record in `_migrations`, run `reconcile_all`; checkout smoke test | ✅ 3 tenants with sales, 0 differences each; 7/7 |
| 43.4 | Local app | `/api/cron/reconcile` without and with the cron secret | ✅ 401; `{"tenantsChecked":3,"tenantsWithIssues":0}` |

**Not tested in a browser:** the superadmin card, which needs the owner's own superadmin account.

---

## 2026-11-29 · Offline sales the server refuses, device sync status on the dashboard, migration 067 (local app → production DB, workshop test tenant)

Phase 5 of `docs/ACID_AUDIT_REPORT.md` (F10, backlog 2).

**Refused vs. temporary failures.** The quick cashier sync no longer stops after 5 failed tries.
- A sale the server refuses (4xx except 401/408/429) is marked `failed`, kept on the device, and listed in the offline indicator with the reason and a "Kirim ulang" button.
- Every other failure (no answer, 5xx) is retried on every run.

**Device reports.** Each run, the device reports its queues to `device_sync_status`: pending and refused sales and service-note operations, and the oldest waiting sale.
- The dashboard shows "Perangkat kasir" to admins: last seen, what is waiting or refused, and a warning when a device with unsent sales has been quiet for 30 minutes.
- The server cannot see sales that never reached it; this is what the device says about itself.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 42.1 | Production | Apply 067, record in `_migrations`; checkout smoke test | ✅ table, `anon` cannot read; 7/7 |
| 42.2 | Local app → prod, browser | `transactions.create` unreachable, 7 sync runs | ✅ sale still pending, not failed, 7 tries |
| 42.3 | same | A sale with a product that does not exist and a good one (`E2E-OF-MX1NLE3W-*`) | ✅ bad one kept and marked failed; good one and the earlier one sent (2 sales + 2 payments on the server, the bad one not) |
| 42.4 | same | Indicator, list, "Kirim ulang" | ✅ "1 penjualan offline ditolak server", list with the sale and reason; sent again, refused again, still kept |
| 42.5 | Production DB | `device_sync_status` row of that device | ✅ failed_sales 1, pending 0, seen 6 s before |
| 42.6 | Local app | Dashboard "Perangkat kasir", desktop and 390 px; contrast QA both sizes | ✅ "1 ditolak", last seen; 0 and 0 |

The refusal reason for a deleted product used to say "reload the page". It now says that an item is no longer in the catalogue and should be added back before sending again.

---

## 2026-11-29 · Stock history for every change, offline shortfalls below zero, trial store reset, migration 066 (local Postgres, then local app → production DB, workshop test tenant)

Phase 4 of `docs/ACID_AUDIT_REPORT.md` (F11; decisions 2, 6 and 7).

**Stock history.**
- `stock_apply` now writes the `stock_movements` row itself, in the same transaction, for every stock change:
  - sale: OUT;
  - void, or refund back to stock: RETURN;
  - warehouse in/out.
- Each row records who and, for sales, which sale: `reference_type`/`reference_id`, with the sale number in `reason`.
- The stock history page filters by source (all / sales / warehouse) and shows the sale on each row.

**Offline shortfalls.** A paid offline sale now goes below zero instead of stopping at zero, so a count shows the gap. `STOCK_SHORTAGE` is still recorded on the sale, and online sales are still refused.

**Trial store reset.**
- `tenants.trial_store` (not the subscription trial in `users.is_trial`) marks a store still trying the app.
- `pos_reset_trial_tenant` clears its operational data in one transaction: sales and history, payments, refunds, stock, shifts, service notes, stamps, vouchers, expenses.
- It keeps users, outlets, products, customers, motors, mechanics, settings and the audit log.
- Superadmin panel → tenant: "Tandai toko uji coba" / "Reset data uji coba", confirmed by typing the owner's email.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 41.1 | Local Postgres | Migration applies, and applies again; sale (17, shortfall now −2), ledger (13), checkout (14), refund (18), guards (13) | ✅ |
| 41.2 | same | Every tracked sale line has an OUT movement with its sale; the void a RETURN with the sale number; a refund only for the line back to stock; last movement = current level | ✅ 4/4 |
| 41.3 | same | Reset of a store not marked trial; reset of a trial store | ✅ `TENANT_NOT_TRIAL`; sales, history, payments, refunds, stock, movements, shifts 0; products and customers kept |
| 41.4 | Production | Apply 066, record in `_migrations`; checkout smoke test within a minute | ✅ one `stock_apply`, `trial_store` column, reset not executable by `anon`; checkout API 7/7 |
| 41.5 | Local app → prod, workshop test tenant | Refund API; movements of `E2E-RF-MX1MN88U-1`; warehouse top-up | ✅ 8/8; `OUT 3 sale`, `RETURN 1 refund` (the 2 damaged plugs move no stock); one IN per product, no duplicate |
| 41.6 | Production, inside `BEGIN … ROLLBACK` | Mark the workshop test tenant trial and reset it | ✅ inside: 0 sales, 0 history, 6 products and 3 customers kept; after rollback: 202 sales, not trial |
| 41.7 | Local app | Stock history page, "Penjualan" filter, desktop and 390 px; contrast QA both sizes | ✅ rows show "Penjualan E2E-…" / "Refund E2E-…" with before/after; 0 and 0 |

**Not tested in a browser:** the superadmin buttons. The only superadmin account is the owner's own, which is never used as a test login. The endpoints were tested through the database function above.

---

## 2026-11-29 · Database integrity rules, migration 065, and a 25-minute production fault (local Postgres, then local app → production DB, workshop test tenant)

Phase 3c of `docs/ACID_AUDIT_REPORT.md` (F9).
- **Checks:** statuses, amounts, quantities, line totals, refund within total, completed sales paid in full, `daily_stock` rows that add up.
- **Status only moves forward:** pending → completed/voided, completed → voided/refunded; payments pending → paid/cancelled/expired/failed.
- **No edits after the fact:**
  - a finished sale keeps its amounts;
  - items, refunds and payments are never edited or deleted (a payment may only change status);
  - the only exception is a whole-tenant purge with `lakupos.ledger_purge`.
- **Same tenant:** rows that hang off a sale, payment or refund must have its tenant.
- **Cleanup:** the unused `src/lib/payment/payment-service.ts` (a payment confirmation path without tenant checks) was removed.

**Fault.** The first version enforced "same tenant" with composite foreign keys next to the existing ones. Two foreign keys between the same tables make PostgREST embeds ambiguous. Every read of a sale with its items or approvals failed, including the reload after `pos_checkout`: sales were saved, but the cashier got an error.

- Applied at about 15:55 WIB; found by this run at about 16:20.
- The 8 keys were dropped in production at once, and checkout passed again (40.5).
- 21 sales in that window, all on the test tenant.
- The rule now uses triggers.
- CLAUDE.md now warns against a second foreign key between tables the API embeds.

Before the fault, the same push also had a failed Vercel build: Turbopack could not fetch Google Fonts. A local `pnpm build` passed, and a redeploy of the same commit went live.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 40.1 | Production (read-only) | Data against every new rule | ✅ 0 rows break any of 17 checks |
| 40.2 | Local Postgres | Migration applies, and applies again; sale (17), ledger (13), checkout (14), refund (18) suites | ✅ |
| 40.3 | same | Changing a finished sale's total; completed → pending; voided → completed; deleting a sale; editing an item; paid → pending; changing a payment amount; refund above total; quantity 0; an item of another tenant; stock row that does not add up; editing a refund; whole-tenant purge with the setting | ✅ 12 refused, purge works |
| 40.4 | Local app → prod | Full workshop suite with the first version | ✘ 03 member stamps, 04 voucher and the API tests: `Failed to reload transaction` (ambiguous embed); fixed as above |
| 40.5 | same | After the fix: checkout API, refund API (after topping up test stock: plugs, oil, brake pads +30), specs 01, 03, 04, 12 | ✅ 7/7, 8/8, 5/5 |
| 40.6 | Production | Fixed 065 applied, recorded in `_migrations` | ✅ 12 checks validated, 8 tenant triggers, 5 guards, no leftover keys |

---

## 2026-11-29 · Void and refund approvals, refunds by item, migration 064 (local Postgres, then local app → production DB, workshop test tenant)

Phase 3b of `docs/ACID_AUDIT_REPORT.md` (F3, F5; decisions 1 and 8).

**One request, one decision.**
- `pos_request_approval` and `pos_decide_approval` each run in one database transaction.
- A unique index allows one pending request per sale.
- A decision locks the request, so it happens once. Approving runs the void or refund in the same transaction, together with the stamp reversal (savepoint) and the note cancelled on a void.

**Refunds.**
- A refund can cover chosen items (each back to stock or not) or an amount only.
- Partial refunds can be repeated up to what is left. A line is worth its share after sale discounts.
- Refunds go into `transaction_refunds` and `transaction_refund_items`. Cash comes out of the open shift of the cashier who asked.
- A fully refunded sale becomes `refunded`.

**Rules.**
- Void only on the sale's day while its shift is open.
- No void after a partial refund. This was found while testing: the void would have returned refunded stock again.

**Reports.**
- `get_sales_summary` / `get_sales_trend` / `get_top_products`, the dashboard, the summary and the exports count a sale on its day and a refund on its day.
- Plan usage still counts refunded sales.

**Removed.**
- The old direct refund update (`updateToRefunded`, `RefundTransactionUseCase`, `VoidTransactionUseCase`), which bypassed these rules.
- The TypeScript `reverseWorkshopSale`, now `pos_reverse_loyalty`.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 39.1 | Local Postgres, production schema | Migration applies, and applies again; sale (17), ledger (13), checkout (14) suites | ✅ |
| 39.2 | same | Void: second request while one waits; approve; approve again; sale from another day; sale whose shift closed | ✅ refused; voided + stock back; refused; `VOID_WINDOW_CLOSED` ×2 |
| 39.3 | same | Refunds on one sale (4×A + C = 90): 1 A back to stock; 3 A damaged; one more A; 100 as an amount; the last item | ✅ 10, stock +1, still completed; 30, stock unchanged; `REFUND_ITEM_TOO_MANY`; `REFUND_TOO_LARGE:50`; 50 (exactly what was left), sale `refunded`; history in order |
| 39.4 | same | Sale discount spread; rejection; shift drawer; summary and trend; void after a partial refund | ✅ 50 → 40; rejected with the reason in the history; refunds 90 out of the open shift; today 180 − 90 = 90 and 8 − 5 items; `VOID_AFTER_REFUND` |
| 39.5 | same | 5 requests at once for one sale; 5 approvals at once of one refund | ✅ 1 request (4 refused); 1 refund, 1 event (4 "not pending") |
| 39.6 | Production | Apply 064 (and again with the void-after-refund rule), record in `_migrations`; report functions | ✅ 6 functions, `anon` cannot execute, unique pending index; summary/trend/top run |
| 39.7 | Local app → prod, workshop test tenant | `pnpm test:e2e:workshop`, full (its void now through the locked approval) | ✅ 13/13 |
| 39.8 | same | API `E2E-RF-MX1KVYR3-1` (3 plugs + labour = 90.000): 1 plug back to stock with PIN; 2 plugs damaged; a 4th; void; 20.000; 15.000 approved twice at once | ✅ stock +1, 65.000 left; stock same, 15.000 left; refused; refused; refused (left 15.000); one approval ran, one refused, sale refunded; DB: 3 refunds = 90.000 cash, all in the open shift, `shift_cash_refunds` 90.000 |
| 39.9 | same | Browser `E2E-RU-MX1KWNI9`: refund form (1 plug back to stock), approvals card | ✅ request sent; card shows "1× Busi NGK C7HSA · kembali ke stok" |
| 39.10 | same | Contrast QA desktop and 390 px with the refund form opened | ✅ 0 (8 open states) and 0 (9) after the phone header was given room to wrap |

Afterwards the test refund requests and an old pending void (`TRX-MX1ETQ64-UC959`, left by run 36.9) were rejected.

---

## 2026-11-29 · Atomic checkout and payments, migration 063 (local Postgres, then local app → production DB, workshop test tenant)

Phase 3a of `docs/ACID_AUDIT_REPORT.md` (findings F1, F2, F6, F7, F8).

**One checkout = one database transaction.** `pos_checkout` writes the sale, items, note link, voucher claim, promo, payment and ledger events. For cash and card it also writes completion, stock, daily sales, the confirmation, the note closed and the stamp. `pos_confirm_payment` does the same when a transfer or QRIS is confirmed. Both lock first, so a retry or a second confirmation gets the stored result.

**Changes in how it behaves:**
- The stamp runs in a savepoint: if it fails, the paid sale still commits and `LOYALTY_PENDING` is recorded.
- Every sale now gets a `payments` row, including offline quick cashier sales.
- A promo discount is priced on the server from its code. An amount sent without a code is refused.

**Found while doing it:**
- `promotion_usage` (migration 009) never existed in production, so recording a promo always failed. It is created here, with tenant and a once-per-sale constraint.
- The promo count used read-then-write. It is now a conditional update that cannot pass the limit.
- The client's promo discount was taken as sent.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 38.1 | Local Postgres, production schema | Migration applies, and applies again; sale (17), ledger (13) suites | ✅ |
| 38.2 | same | Instant sale with promo / its retry / promo over its limit / short stock | ✅ 1 sale, 1 paid payment, 1 confirmation, 1 promo use, events `SALE_CREATED, PROMO_APPLIED, PAYMENT_RECORDED`; same payment back, nothing written; refused with nothing written (×2) |
| 38.3 | same | Note by QRIS with voucher; checked out again with a new number; the same number again | ✅ pending with note/customer/voucher, voucher claimed and linked; first voided, payment cancelled, voucher moved; replay, nothing voided (F2) |
| 38.4 | same | Confirm twice; confirm a cancelled payment; stamp fails; paid note checked out again | ✅ paid once, stock, note paid, stamp; refused; sale kept + `LOYALTY_PENDING`; refused |
| 38.5 | same | 5 identical checkouts at once; 5 identical note checkouts; 5 confirmations at once; 5 sales racing for a promo's last use | ✅ 1 sale + 1 payment each (4 replays); 1 confirmation (4 "already paid"); 1 promo use (4 refused) |
| 38.6 | Production | Apply 063, record in `_migrations` | ✅ 6 functions, `anon` cannot execute, `promotion_usage` created |
| 38.7 | Local app → prod, workshop test tenant | `pnpm test:e2e:workshop`, full | ✅ 13/13 (stamps and vouchers now through the checkout) |
| 38.8 | same | API (`E2E-CK-MX1K5QZ2-*`): cash checkout sent twice; bank transfer sent twice, then two confirmations at once; promo priced with 999999 sent by the client; promo past its limit; discount without code; offline sale with promo | ✅ 1 payment; pending → 1 payment, 1 confirmation, `…, SALE_COMPLETED, PAYMENT_CONFIRMED`; total 14.000; refused; refused; payment row + promo use (counted past the limit, as paid offline) |
| 38.9 | same | Browser: quick cashier, promo code applied, cash | ✅ `TRX-MX1K6WU5-NS3K6`: 15.000 − 2.000 = 13.000, 1 paid payment, promo use 2.000 |

Test promotions `E2EMX1K5QZ2` and `UIMX1K6PWD` were deactivated afterwards.

---

## 2026-11-29 · Append-only sale history, migration 062 (local Postgres, then local app → production DB, workshop test tenant)

Phase 2b of `docs/ACID_AUDIT_REPORT.md`.
- **Ledger:** `transaction_events` is written by the sale functions in the same database transaction as the change: `SALE_CREATED`, `SALE_COMPLETED`, `SALE_VOIDED`, `STOCK_SHORTAGE`. Each event carries the sale's snapshot (ids and amounts, no customer names or sale notes), its actor and its operation key.
- **Old sales:** each of the 159 existing production sales got one `LEGACY_SNAPSHOT`.
- **Read endpoint:** `transactions.history`.
- **Reset:** tenant "Reset data" is off (menu hidden, endpoint refuses, page explains); the superadmin version comes in phase 4.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 37.1 | Local Postgres, production schema | Migration applies, and applies again; old sales backfilled | ✅ 80 local sales → 80 `LEGACY_SNAPSHOT` |
| 37.2 | same | The 17 scenarios of entry 36 again | ✅ 17/17 |
| 37.3 | same | Events per sale: completed; refused (short / bad item); replay; offline short; pending → finalize ×2 → void ×2; pending voided | ✅ `SALE_CREATED`; none; none extra; `SALE_CREATED, STOCK_SHORTAGE`; `SALE_CREATED, SALE_COMPLETED, SALE_VOIDED`; `SALE_CREATED, SALE_VOIDED` |
| 37.4 | same | Void event content; snapshot content; offline sale dated on the device | ✅ actor, reason, status change; 4 items with prices, no `notes`; `offline: true`, `occurred_at` a day before `recorded_at` |
| 37.5 | same | UPDATE / DELETE / TRUNCATE on events as owner, `service_role`, `anon` | ✅ refused (trigger; no privilege; no privilege) |
| 37.6 | same | Purge with `lakupos.ledger_purge` inside a transaction | ✅ only with the setting (rolled back) |
| 37.7 | same | The ledger insert fails (temporary trigger) | ✅ no sale, no items, no stock change |
| 37.8 | same | 80 parallel sales; 20 pending sales each finalized and voided twice at the same moment | ✅ 80 events; every sale voided once, `seq` without gaps, stock exactly 20; finalize refused when the void came first (7) |
| 37.9 | Production | Apply 062, record in `_migrations` | ✅ 159 sales, 159 events; `anon` cannot read, `service_role` cannot delete; one version of each changed function |
| 37.10 | Local app → prod, workshop test tenant | `pnpm test:e2e:workshop`, full | ✅ 13/13 |
| 37.11 | same | Events of that run's sales | ✅ instant and offline note sales `SALE_CREATED > SALE_COMPLETED`; quick cashier offline `SALE_CREATED`; void `… > SALE_VOIDED` with the reason; all with an actor |
| 37.12 | same | `transactions.history` own sale / unknown id / another tenant's sale; `admin.resetAllData` | ✅ 3 events with names; NOT_FOUND; NOT_FOUND; FORBIDDEN with the Indonesian message |
| 37.13 | same | Contrast QA desktop and 390 px, `/settings/reset` screenshots | ✅ 0 and 0 |

`scripts/e2e-delete-tenants.sql` and `e2e-reset-tenants.sql` now purge the throwaway tenants' events first, with the
setting.

---

## 2026-11-29 · Atomic sales and locked stock, migration 061 (local Postgres, then local app → production DB, workshop test tenant)

**Before:** a sale was written in separate requests (transaction, items, stock per product, daily sales). A failure half way
left partial data, and stock was read, computed in the app and written back as a level, so two sales of one product could
both write the same level. A sale also found stock only in today's or yesterday's row: production had 13 product/outlet
stock records, all older than yesterday, so their next sale would not have been deducted. The warehouse forms sent a
level computed in the browser, overwriting sales made while the form was open.

**Now** (`supabase/migrations/061_atomic_sales.sql`):
- `pos_create_sale`, `pos_finalize_sale` and `pos_void_sale` each do the whole job in one database transaction.
- `stock_record_movement` handles the warehouse forms.
- Every stock change goes through `stock_apply`, which holds a per product/outlet advisory lock and applies in/out to the latest level (carried from any earlier day).
- The app keeps the price, discount and plan checks. Applied to production by hand and recorded in `_migrations`.

| # | Environment | Scenario | Result |
|---|---|---|---|
| 36.1 | Local Postgres 18 with the production schema (`supabase db dump -s public`, no data) | Migration applies, and applies again | ✅ |
| 36.2 | same | Completed sale: product whose last row is 3 days old, product with today's row, untracked, no stock record | ✅ deducted 10→8 and 5→4; today's row opened from 10; no rows for the other two; daily sales written |
| 36.3 | same | Cart with a short line (first line fine) / an item breaking a constraint | ✅ nothing written: no sale, first line not deducted |
| 36.4 | same | Same transaction id again | ✅ replayed, nothing doubled |
| 36.5 | same | Paid offline sale larger than stock | ✅ stock to 0, shortage returned; daily sales on the day it was made |
| 36.6 | same | Pending sale, finalize twice; void twice; void a pending sale | ✅ stock moves once each way; today's stock_out undone; pending void moves nothing |
| 36.7 | same | Warehouse in (first row) / out / out beyond stock | ✅ 12; 5; refused; 2 movement rows |
| 36.8 | same | 80 sales (carts A+B and B+A) from 8 parallel sessions plus 5 stock-ins of 2 at once | ✅ 0 errors, no deadlock, A 100→30, B 100→20, exactly |
| 36.9 | Local app → prod, workshop test tenant | `pnpm test:e2e:workshop`, full suite | 12/13 ✅; 12-manual-discount quick cashier ✘: the Checkout button's `aria-label` ("Keranjang Belanja", added in 00d727e) hid its visible name |
| 36.10 | same | Fix: the label "Checkout" stays in the name (screen-reader-only on phones); rerun 01 walk-in and both 12 specs | ✅ 3/3: sale with discounts 23→22 spark plugs, void approved with PIN back to 23, report shows it voided |
| 36.11 | same | `stock.record` in 10 / out 1 / out 100000 / old screen sending absolute fields | ✅ 23→33→32; refused with "Busi NGK C7HSA" named; old request applied as +1 (33), not as its level 1000; movements IN 10, OUT 1, IN 1 |
| 36.12 | same | Contrast QA desktop and 390 px | ✅ 0 and 0 (cart drawer opened through "Checkout") |

Also:
- "Insufficient stock for …" was shown to cashiers in English. It is now "Stok "…" tidak cukup: sisa …, diminta …".
- The suite can run without the password: it renews the session saved in `e2e/.auth/workshop.json`. The last run had saved it for the production domain, so its cookies were moved to localhost by hand once.
- The approver PIN step reuses the PIN an earlier run set.

Not atomic yet:
- **Payment rows:** the checkout still writes the payment and its confirmation in their own requests, before and after `pos_finalize_sale`.
- **Approvals:** the approval row is updated before `pos_void_sale`.
- **Refunds:** unchanged, and they do not return stock (as before).

---

## 2026-11-29 · Quick cashier offline copy moved from localStorage to IndexedDB (local app → production DB, try-out tenant)

The quick cashier kept its offline copy of products, outlets and stock per outlet in localStorage (about 5 MB per
site; a write that did not fit failed silently). It now lives in IndexedDB: Dexie v3 adds `posCache` (one row per list,
`owner` = the signed-in email), read and written through `src/lib/offline/posCache.ts`. An old localStorage copy is
moved over on first read and removed. Offline sales were already in IndexedDB and are unchanged.

| # | Step | Expected | Actual |
|---|---|---|---|
| 35.1 | Open `/pos/sales` online | lists saved to IndexedDB, nothing in localStorage | ✅ `products` (15), `outlets` (1), `inventory:<outlet>` (15); no `lakupos-*-cache` keys |
| 35.2 | Reload with `products.getAll`, `outlets.getAll`, `stock.getInventoryList` failing as offline | products from IndexedDB shown | ✅ first product shown |
| 35.3 | Old localStorage copy only (IndexedDB cleared), lists failing | shown, then moved | ✅ shown; rows back in IndexedDB; localStorage keys removed |
| 35.4 | Rows marked with another login's email, lists failing | not shown | ✅ |
| 35.5 | Online again | copy rewritten for this login | ✅ all three rows owned by the current login |

Not tested on a real phone yet.

---

## 2026-11-28 · Superadmin login refused: "Failed to check tenant suspension" (local app → production DB)

Reported by the owner on production `/login` with the superadmin account: the red box said
`Failed to check tenant suspension: Cannot coerce the result to a single JSON object`.

Cause: the suspension check added in be0b3f6 looks up the tenant owner (`users.id = tenant_id`) with `.single()`.
The superadmin's `tenant_id` points at no user row, so the lookup returned 0 rows, `.single()` failed and the login
was refused. A read-only query on production found this is the only account with such a `tenant_id`. Second fault:
the login page printed any non-`UNAUTHORIZED` server message as it was, in developer English.

| # | Step | Expected | Actual |
|---|---|---|---|
| 34.1 | Fix | | `.maybeSingle()`: a `tenant_id` without an owner row has no owner flag to inherit (the account's own `is_suspended` still applies). Login page sends other errors through `friendlyError` |
| 34.2 | Unit test `refreshTokenSuspension.test.ts` | pass | 4/4, new case: `super_admin` with a dangling `tenant_id` gets a session; suspended owner/staff cases still refused |
| 34.3 | Login with the server stubbed to fail with the same message, desktop and 390 px | Indonesian | "Terjadi kendala. Coba lagi sebentar. Kalau masih gagal, hubungi admin." |
| 34.4 | Try-out owner signs in for real | lands in the app | `/dashboard` |

Not done: signing in with the superadmin itself (never used as a test login); the owner confirms on production after
the deploy. The local dev server showed a Turbopack overlay for the Google font fetch, unrelated to this change.

---

## 2026-11-28 · Contrast QA inside modals: murky glass forms (local app → production DB, try-out tenant)

The contrast QA now also opens the main modals and drawers (`STATES` in `scripts/contrast-qa.mjs`) and checks inside
them. It finds the new layer as a full-screen fixed element that was not there before the click, because most modals
here are hand-rolled overlays without `role="dialog"`. A trigger that is missing is printed as skipped, not as passing.

| # | Step | Expected | Actual |
|---|---|---|---|
| 33.1 | Open Tambah produk, Import Excel, Tambah outlet, Pelanggan baru, Tambah pengguna, Nota baru, Buka Shift, and on 390 px the cart drawer | 0 | **12 flagged, both sizes:** helper text and close icons at 2.1–2.6:1 in the product, import, outlet and user forms. The panels were still translucent glass over the black backdrop: the "dialogs are solid white" rule keys on `role="dialog"`, which these overlays lacked |
| 33.2 | Fix | | `role="dialog" aria-modal="true"` on the 19 hand-rolled overlays (products, outlets, users, transactions, audit log, subscriptions, admin payments/tenants, payment, upgrade, import, scanner, impersonation, sidebar dialog) and on the cashier cart drawer; also gives screen readers a dialog |
| 33.3 | Rerun | 0 | 0 on 30 pages + 7 open states (desktop) and 8 (390 px); screenshots of the product and user forms checked |

The expenses form is open by default, so the page scan already covers it. Not covered yet: the payment modal at
checkout (needs items in the cart and an open shift), print preview, and admin-only pages.

---

## 2026-11-28 · Contrast QA on every page: white outlet icon and faint grey text (local app → production DB, try-out tenant)

Reported by the owner on production `/outlets`: the store icon on the outlet card was white on the white card. The
cause is old: when emoji were replaced by icons (8ae7418), the purple tile behind the 🏪 was dropped but its
`text-white` stayed; the glass card made it invisible. Screenshots before pushing had not caught it.

Added `scripts/contrast-qa.mjs` (`pnpm qa:contrast [desk|phone]`, needs `QA_EMAIL`/`QA_PASSWORD` of a test login): it
signs in, opens all 30 static app pages and checks every visible text run and icon against the colour really behind it
(backgrounds stacked over the glass backdrop, `oklch` read through a canvas). Text under 3:1 and icons under 2.2:1 fail.

| # | Step | Expected | Actual |
|---|---|---|---|
| 32.1 | First run, desktop and 390 px | 0 | **64 / 69 flagged:** empty-state icons at 1.47:1 on six pages (`EmptyState` used gray-300); `gray-400`/`neutral-400` helper text at about 2.6:1 on the glass (SKUs, timestamps, shares, step labels); dashboard top-customer line white/60 on teal; "unit" in green-500 on the stock page; low-stock count in yellow-600 on inventory |
| 32.2 | Fixes | | Outlet icon teal on a light teal tile; `EmptyState` icon `#8A9188`; `--color-gray-400` and `--color-neutral-400` darkened on `:root` (an `@theme` override was ignored by the build, checked in the compiled CSS); white/75, green-700, amber-700 for the three single cases |
| 32.3 | Rerun, desktop and 390 px | 0 | 0 on all 30 pages, both sizes |
| 32.4 | Does the QA catch the original bug | Flags it | Put the old outlet card back for one run: flagged `lucide-store` at 1:1; fix restored |

Admin-only pages are not in the run (the try-out owner cannot open them).

---

## 2026-11-28 · Dashboard reworked (local app → production DB, try-out tenant)

Playwright, Chromium, 1440 px and 390 px, signed in as the client try-out owner, 7-day period. Asked by the owner: the
dashboard still looked machine-made next to the login page; fix what is weak without copying the login look.

What was weak and what changed:

| # | Before | After |
|---|---|---|
| 31.1 | Title "Dasbor" repeated the top bar, no date or outlet | Date and outlet on top, title "Ringkasan toko"; the top bar says "Dasbor" |
| 31.2 | Four identical KPI cards, each with a corner icon | One band: revenue large with its change and the period's bars, profit, transactions and service notes as smaller figures beside it; no decorative icons |
| 31.3 | A whole "Aksi cepat" panel for four buttons | The four shortcuts sit under the title (a 4-across row on phones) |
| 31.4 | Donut chart, a full ring for a single payment method | One split bar with count, share and amount per method |
| 31.5 | Flat empty hourly chart at Rp 0 | A short line saying there are no sales today yet; the chart shows once there is one |
| 31.6 | Top customer: avatar stack plus a nested box | Ranked list of the top three |
| 31.7 | Category bars with % chips, best sellers with thick bars | Both as ranked lists with thin bars; categories show amount and share |
| 31.8 | Status pills and badges everywhere | Plain coloured text and dots |

Checked desktop and phone: no sideways scroll; the phone figure labels wrap instead of cutting off. `tsc` clean,
Jest 219 passed / 2 skipped. The unused donut chart component was removed.

---

## 2026-11-28 · Full sweep for solid panels, Claude-style corner radii (local app → production DB, try-out tenant)

Asked by the owner: scan again so no page is missed, and match the corner radii to claude.ai (radii only). A read-only
sub-agent mapped every page under `src/app/(app)/` and the components they render for opaque panels without a glass
class (outside dialogs, inputs, badges, table rows). Screens checked with Playwright, Chromium, 1440×900 and 390 px.

| # | Step | Expected | Actual |
|---|---|---|---|
| 30.1 | Sweep for solid panels | None left | **16 found in 10 files:** table panels on Transaksi and Pengguna, the stock page's info box and "Penyesuaian Stok", recent sales on the cashier, plan cards and the active-plan tile on Langganan, lead cards and skeleton, plan filter tiles on Tenants, impersonation history, the period switch (`FilterBar`) and the approvals tabs, the top bar, the service note's bottom bar. All made glass (`glass-surface`, `glass-tint` where the card keeps its own colour or border, `glass-bar` for bars) |
| 30.2 | Corner radii | One scale | Controls (buttons, inputs, selects, tabs, small icon tiles) 8px, cards and panels 12px, dialogs and the big auth card 16px, chips and avatars stay round. Applied by element type to 62 files (codemod, then by hand for `Button`, date and rich-text inputs, the auth fields and tabs). The tablet override that shrank `rounded-xl`/`2xl` is gone, so the scale is the same at every width. The landing page keeps its own radii |
| 30.3 | Check pages | Same look, nothing broken | `/pos/sales`, `/transactions`, `/approvals`, `/warehouse/stock`, `/settings/subscriptions`, `/pos/revenue`, `/products`, `/login`, desktop and phone: no sideways scroll |
| 30.4 | `/pos/sales` without a shift (owner: two "Buka Shift" buttons) | One button | The banner's small button and the checkout card's big one open the same shift dialog. The small one is hidden from md up; phones keep it because the checkout card is hidden there. Checked desktop and 390 px |

Lint 0 errors, `tsc` clean, Jest 219 passed / 2 skipped. Admin-only pages (Tenants, Leads) were changed but not
screenshotted (the try-out owner cannot open them).

---

## 2026-11-28 · First-run `/setup` in the login style (local app → production DB, try-out tenant)

Playwright, Chromium, 1440×900 and 390 px (iPhone 13), signed in as the client try-out owner. That tenant already has
a business profile, so the test browser answered `businessProfile.getMyProfile` with `null` to show `/setup`. A type was
clicked to see the selected state; "Mulai" was never pressed, nothing was saved. Asked by the owner: the page looked
machine-made (emoji in the title, button and module chips) and had no glass.

| # | Step | Expected | Actual |
|---|---|---|---|
| 29.1 | Open `/setup` on desktop | Login-style page: glass card over the teal backdrop | Card over the same backdrop as login (`AuthBackdrop`, now shared), white mark, amber "Mulai" button, no sidebar or top menu |
| 29.2 | Open `/setup` on a phone | Plain white page like login on phones | White page with the faint grid, light tiles, teal button; no scan button over "Mulai" any more; no sideways scroll |
| 29.3 | Text | No emoji | Removed from the title, the button and the Stok/Resep/Janji temu chips (the chips on Settings → Jenis Usaha lose them too) |
| 29.4 | Pick a type | Clear selected state, readable | Radio tiles (`role="radio"`), teal ring on phones, amber on desktop; button turns active |
| 29.5 | A way out | The page has no sidebar, so sign-out must be on it | "Masuk sebagai …" and "Bukan akun Anda? Keluar" at the bottom |
| 29.6 | `/products`, `/outlets` (owner: "not glass yet") | Glass like the other pages | **Gap:** the stat cards were solid tints, the product table and outlet cards hand-made white panels. Stat cards keep their tint at 70% with the blur (`.glass-tint`), table and outlet cards got `.glass-surface`. Checked on desktop |

`tsc` clean, Jest 219 passed / 2 skipped.

---

## 2026-11-27 · Glass on every app page, PWA splash colour (local app → production DB, try-out tenant)

Playwright, Chromium, signed in as the client try-out owner, 1440×900 and 390 px (iPhone 13). Asked by the owner: the
same glass look on every page and button, and the PWA splash showed the logo on a different colour than the splash.

| # | Step | Expected | Actual |
|---|---|---|---|
| 28.1 | `/products`, `/transactions`, `/members`, `/eod`, `/help`, `/outlets`, `/settings/business`, `/expenses` | Glass panels over the coloured light, like the cashier and warehouse | Light now on every page but `/setup`. Shared cards were already glass; 23 hand-made panels on help, admin, members, subscriptions and payment settings got `.glass-surface`. No sideways scroll on the phone |
| 28.2 | Buttons | Same look | Secondary and outline buttons are glass; primary and danger stay solid so the main action stands out. Cards and buttons inside a dialog stay plain white |
| 28.3 | PWA splash | Logo background matches the splash | **Bug:** `manifest.json` had `background_color` `#f6f5f0` (cream) while the icons are on white. Set to `#FFFFFF`, `theme_color` too (same as the page `themeColor`). An installed app keeps the old splash until it is reinstalled |
| 28.4 | `/help` console | No errors | **Bug (older):** an svg icon inside `<option>` broke hydration ("2 issues" badge). The option shows the title only now; console clean |

Lint 0 errors, `tsc` clean, Jest 219 passed / 2 skipped. Splash not yet checked on a real phone.

---

## 2026-11-27 · Phone cart and payment, glass panels on cashier and warehouse (local app → production DB, try-out tenant)

Playwright, Chromium, signed in as the client try-out owner, at 390×844 (iPhone 13) and 360×780, plus 1440×900 on
desktop. No sale was made and no shift was opened: the test browser answered `shifts.getActive` with a made-up open
shift (route stub, service worker blocked so the stub applies), which is enough to open the payment sheet. The
payment was never confirmed.

| # | Step | Expected | Actual |
|---|---|---|---|
| 27.1 | `/pos/sales` on a 360 px phone, pick a product | List of products stays usable with the add panel open | **Bug:** the page was a fixed-height frame, so the list shrank to half a row once the add panel opened (and to nothing with the shift banner). Fixed: on phones the page scrolls, the list has its own height (55% of the screen), the bottom bar sticks |
| 27.2 | Add two products, open the cart | Cart sheet fits the screen, items, discount, total, pay button | Fits (360 px wide at 360, 384 at 390). **Gap:** no promo code field on phones, because the checkout card that has it is hidden there. Added a promo field to the cart sheet |
| 27.3 | Pay from the cart, choose cash | Payment sheet fits, amount buttons, change, confirm | Fits at 360 and 390, no sideways scroll |
| 27.4 | Cart button on phones | Has a name for screen readers | **Bug:** the label text is hidden on phones, so the button had no name. Added `aria-label` |
| 27.5 | Glass panels on `/pos/*` and `/warehouse/*` | Frosted panels over the brand-coloured light, like the dashboard | The light now comes from `AppLayout` for `/dashboard`, `/pos`, `/warehouse`; shared cards (`Card`, `SectionCard`) and the page panels turn to glass only inside those routes. Checked on all nine pages, phone and desktop, no sideways scroll |
| 27.6 | Checkout card text on the teal glass | Readable | Grey text raised to white at 60–80%, pay button white with teal text |

Lint 0 errors, `tsc` clean, Jest 219 passed / 2 skipped. Not yet checked on a real phone.

---

## 2026-11-27 · Phone menu icon and landing logo (local app → production DB, try-out tenant)

Playwright, Chromium with the iPhone 13 profile, signed in as the client try-out owner. Reported by the owner: on a
phone the menu button was still the old hamburger, and the landing page still showed the old "L" logo.

| # | Step | Expected | Actual |
|---|---|---|---|
| 26.1 | Open `/` on a phone | Chevron logo in the header | Chevron shown (`m-landing.png`) |
| 26.2 | Sign in, look at the page header | Panel toggle icon on the menu button | Panel icon (was the `Menu` hamburger in `AppLayout.tsx`) |
| 26.3 | Open the drawer | Close button uses the same panel icon | Panel icon (was an `X`) |

Root cause of the old logo on real phones: `public/sw.js` served every `.svg/.png/.jpg` cache-first and never
checked again, so a phone that had opened the site kept `logo.svg` and the icons from before the rebrand. Fix: only
hashed `/_next/static/` stays cache-first; files from `public/` are network-first with the cache as the offline
fallback, and the static cache moved to `lakupos-static-v2` so the stale copies are dropped on activate.
Commits 7822657 (icon) and 1ae3dd3 (service worker). Not yet seen on a real phone after deploy.

---

## 2026-11-27 · Phone layout of POS, warehouse and dashboard (local app → production DB, try-out tenant)

Playwright, Chromium at 390 × 844 (mobile, touch), signed in as the client try-out owner. Nine pages: `/dashboard`,
`/pos/sales`, `/pos/notes`, `/pos/history`, `/pos/revenue`, `/warehouse/stock`, `/warehouse/inventory`,
`/warehouse/movements`, `/warehouse/reports`. Each page checked for page-level overflow and for inner boxes that
scroll sideways, and screenshotted at full height.

| # | Step | Expected | Actual |
|---|---|---|---|
| 25.1 | Page-level horizontal overflow, all nine pages | None | ✅ none, before and after |
| 25.2 | Dashboard daily and hourly charts | Axis labels readable | ❌ labels ran together ("Sab, 21Min, 22…", "00:0002:00…") → fixed: ticks thinned (`minTickGap`) |
| 25.3 | Dashboard "Transaksi terakhir" | No sideways scrolling | ❌ 640 px table in a 364 px box → fixed: one row per sale on phones, table from md up |
| 25.4 | `/pos/history` "Laporan Per Produk" and "Semua Transaksi" | Revenue and status visible | ❌ seven-column tables, revenue and status cut off → fixed: list rows on phones |
| 25.5 | `/warehouse/inventory` search | Icon beside the placeholder | ❌ icon over the text: the unlayered `.input-mobile` padding beat `pl-9` → fixed: `.input-mobile` moved into `@layer components` (only this Input passes its own padding) |
| 25.6 | `/warehouse/inventory` tables | Names readable | ❌ names wrapped to 3–4 lines → fixed: outlet and category move under the name on phones |
| 25.7 | `/warehouse/reports` charts | Dates readable, donut legend shown | ❌ full dates crowded; donut legend cut off and "Total" drawn in the top-left corner (label at cx/cy 0) → fixed: short dates, ticks thinned, legend outside the chart box, label centred |
| 25.8 | After the fixes: inner boxes scrolling sideways, all four changed pages | None | ✅ none; screenshots checked |
| 25.9 | `/pos/sales`, `/pos/notes`, `/pos/revenue`, `/warehouse/stock`, `/warehouse/movements` | Usable at 390 px | ✅ no change needed |

Not checked: the cart and payment sheet on `/pos/sales` with items in it on a phone, and a real phone (only Chromium's
mobile emulation).

---

## 2026-11-27 · Landing contact form saved to the database (local app → production DB)

Migration `060_contact_requests.sql` applied to production by hand and recorded in `_migrations`. `contact.submit`
(public, 5 per 15 min per IP, honeypot field), `contact.list` / `contact.update` (superadmin only), page `/admin/leads`.

| # | Step | Expected | Actual |
|---|---|---|---|
| 24.1 | After 060: RLS and grants on `contact_requests` | RLS on, no access for anon/authenticated | ✅ rls true, anon SELECT false, authenticated INSERT false |
| 24.2 | `contact.submit` without login, topic Bengkel, phone and business filled | Row saved with status new and the sender's IP | ✅ |
| 24.3 | Same with the honeypot field filled | `{ ok: true }` returned, nothing saved | ✅ only the 24.2 row existed |
| 24.4 | Empty name and message | Rejected | ✅ 400 |
| 24.5 | `contact.list` without login | Refused | ✅ 401 |
| 24.6 | Clean-up | Test rows deleted | ✅ 0 left |

Not checked: `/admin/leads` in a browser as the superadmin (the superadmin account is the owner's own, not a test login).

---

## 2026-11-27 · Landing page rebuilt section by section (local dev server, public page)

The first version only borrowed the reference's mood; the owner wanted its structure. The reference was captured full
page with an element outline (sizes, fonts, colours, paddings) and the landing page rebuilt to the same 13 sections:
glass header, wordmark hero with a bleeding image, "problem" with two label rows, full-width photo, "what sets it
apart" with an illustration, three numbered step cards (middle one dark), centred statement, navy band with a device
shot, platform cards, second navy band with a bleeding screenshot, pricing as news-style cards, FAQ, contact form
(tabs, underlined fields; it opens WhatsApp with the message filled in), dark green footer with a white wordmark.

| # | Step | Expected | Actual |
|---|---|---|---|
| 23.1 | Full-page screenshot at 1440 px, compared with the reference capture section by section | Same order, proportions, type scale | ✅ 13 sections in order; DM Sans; 65 px headings, 17.5 px body, 13 px labels |
| 23.2 | Full page at 390 px | No horizontal scroll | ✅ |

Not yet done: real photos (all images are 1920×1080 placeholders); sending the contact form from a phone.

---

## 2026-11-27 · New landing page (local dev server, public page)

Rebuilt `/` in the style of a reference the owner liked (big wordmark, full-width photo, two-column sections, a dark
band, cards); own code and Laku POS copy, plans and FAQ carried over, images are 1920×1080 placeholders.

| # | Step | Expected | Actual |
|---|---|---|---|
| 22.1 | Headless Chromium at 1440×900, scrolled through, screenshots checked by eye | All sections render, reveal on scroll | ✅ header, hero wordmark, photo, "Yang membuat Laku POS berbeda", dark band, features, pricing (both tabs' layout), FAQ, CTA, footer |
| 22.2 | Same at 390×844 | No horizontal scroll, menu button | ✅ no overflow; wordmark scales to the width |
| 22.3 | Links | Masuk/Daftar go to the app, WhatsApp uses the owner's number | ✅ `/login`, `/register`, `wa.me/6281221575053` |

---

## 2026-11-27 · New dashboard (`dashboard.getOverview`) against production data

| # | Step | Expected | Actual |
|---|---|---|---|
| 21.1 | Unit tests for the aggregation: period split on business days, gross profit with uncosted lines, daily goods/services, hours, rankings, latest sales, empty period | Pass | ✅ 8/8; all unit tests 219 passed |
| 21.2 | `loadDashboardOverview` for the workshop test tenant, 30 days, vs SQL over the same WIB days | Same totals | ✅ 122 sales, Rp 6.829.800, 108 service notes; query ~150 ms |
| 21.3 | Same run: categories, best sellers, top customers, mechanics | Plausible against the test data | ✅ Jasa 46 %, Oli 29 %, Sparepart 25 %; Busi NGK ×78 first; Andi (member uji) Rp 2.625.000 over 42 sales; Budi and Dedi listed, no notes today |

Not yet checked: the page in a browser (layout, charts, phone width).

---

## 2026-11-27 · Label preview dialog and smaller corner radii (local app → production DB)

Headless Chromium as `pemilik@klien.test`, screenshots checked by eye.

| # | Step | Expected | Actual |
|---|---|---|---|
| 20.1 | `/login` | Card and button with the smaller radius; email and password fields still fully rounded | ✅ |
| 20.2 | `/products` | Stat cards, search, buttons and table card at half the old radius | ✅ |
| 20.3 | Produk → select all → Cetak Label → Pratinjau | Dialog with sheet 1 at 70 % of A4, 15 labels | ✅ |

---

## 2026-11-27 · Label sheets as a PDF (local app → production DB)

`/products/labels` printed A4 sticker sheets through the browser only. "Unduh PDF" now builds the same millimetre
layout with jsPDF (`src/lib/labels/labelPdf.ts`): name (bold, up to two lines), price, and the barcode drawn as
vector bars (EAN-13, or Code 128 for a SKU) with equal quiet zones, then the code under the bars.

| # | Step | Expected | Actual |
|---|---|---|---|
| 19.1 | Unit tests: EAN-13 and Code 128 patterns, page breaks, skipped positions, every preset sheet with/without price and guides | Pass | ✅ 9/9 |
| 19.2 | Sample PDFs (3×7 and 5×13) of the try-out tenant's products, rendered to PNG | Labels inside their cells, bars centred, text readable at 5×13 | ✅ first render had EAN bars shifted right (JsBarcode's white leading-digit area); trimmed |
| 19.3 | Headless Chromium as `pemilik@klien.test`: Produk → select all → Cetak Label → Unduh PDF | A4 PDF downloads with every product | ✅ `label-produk-….pdf`, 1 page A4, all 15 products |

Not yet done: printing the PDF on A4 paper and scanning the printed bars.

---

## 2026-11-27 · Barcode scanner, cart in checkout, receipt text, member list, single outlet (local app → production DB)

Scanner: Metrologic USB (`0c2e:0901`), a HID keyboard. Test barcodes printed on the XS80 with its own ESC/POS barcode
commands (EAN-13 of four try-out products, Code128 of the SKU `JAS-00001`). Tenant: "Bengkel Klien (Uji Coba)", cashier.

| # | Step | Expected | Actual |
|---|---|---|---|
| 18.1 | Record what the scanner sends (read-only from `/dev/input`) | Full code and Enter | ✅ EAN-13: 13 digits + Enter in ~52 ms (4 ms per key); `JAS-00001`: Shift+letters, upper case + Enter in 36 ms |
| 18.2 | Scan the five codes on `/pos/sales` and pay (TRX-MWXXFL4D-7KX4L, Rp 400.000) | Items in the cart, paid, printed | ✅ (code before this entry's changes): Busi ×2, Oli ×2, Kampas ×3, Filter ×1, Jasa Servis Ringan ×1 |
| 18.3 | Same receipt on paper | Clear text | ⚠️ SKU and footer lines faint (grey 9 px prints as dots); fake barcode at the bottom wastes paper. Fixed: black text, 10 px minimum, barcode removed (`8ed3e89`) |
| 18.4 | User: cart not visible while scanning (product list still shows everything) | Scanned items visible next to the total | Fixed: cart one line per item inside the checkout card; the last added line highlighted; total box two rows (`b8c7b19`). User checked the layout in the browser |
| 18.5 | Scan with no text field focused; human-speed typing; scan into a text field; disabled | Only the fast burst counts, fields keep their input | ✅ unit tests `useBarcodeWedge` 5/5 |
| 18.6 | `workshop.customers.list` on the try-out tenant; search `b1234`, `5678`, `zzzz` | Motors, phone, open note; plate search finds the owner | ✅ Andi B1234ABC Honda Beat (open note), Siti B5678XYZ Yamaha NMAX; 1, 1, 0 results |
| 18.7 | Summaries on the workshop test tenant vs direct SQL | Same numbers | ✅ Andi: 42 services, Rp 2.625.000, last 25 Nov, 2 stamps, 4 vouchers; Budi: 10, Rp 275.000, 24 Nov, 0, 1 |
| 18.8 | One outlet: stock entry, adjustment, shift/EOD, expenses, role assignment | Outlet already chosen | ✅ unit tests `useSoleOutlet` 3/3; pages not yet checked in the browser |

All unit tests: 206 passed. Not yet checked: a receipt printed after `8ed3e89`, the member page and the outlet
defaults in the browser, and scanning on an open service note.

---

## 2026-11-27 · Friendly error messages, product actions for cashiers (local app → production DB)

Found by the user: as the try-out cashier on `/products`, a click on an admin-only action showed the raw server text
"You do not have permission to access this resource. Admin role required." The page showed Tambah, Edit, Hapus,
Import Excel and the barcode buttons to everyone, while the server only lets OWNER and ADMIN_TENANT change products.

Fix: `src/lib/errors/friendlyError.ts` turns errors into plain Indonesian (no permission, session ended, no internet,
too many attempts, invalid input, not found, a list of specific server messages, otherwise the screen's own
"Gagal …" text); 46 places that showed `err.message` now use it, and error toasts pass through it as a safety net.
`products.myActions` reports the same check as `adminProcedure`, and the products page hides what the user may not do.

| # | Step | Expected | Actual |
|---|---|---|---|
| 17.1 | `products.myActions` as `kasir@klien.test` | `canManage: false` | ✅ |
| 17.2 | Same as `pemilik@klien.test` | `canManage: true` | ✅ |
| 17.3 | Unit tests for `friendlyError` (permission, Indonesian server text kept, session, offline, specific message, Zod, fallback, English users) | Pass | ✅ 9/9; all unit tests 198 passed |

Not yet checked in the browser: the cashier's read-only products page and a real error toast.

---

## 2026-11-27 · Receipt printer Iware XS80 and scanner on Linux (local app → production DB)

Hardware bought for Bengkel Klien, tested on the laptop (CachyOS) before it goes to the workshop. Tenant: the client
try-out tenant "Bengkel Klien (Uji Coba)", cashier account; the test sales below are visible to the client there.

Setup on the laptop:
- Printer: USB `0418:5011` "POS-80" (`usblp`, `/dev/usb/lp0`). Scanner: USB `0c2e:0901` (Metrologic), a HID
  keyboard, no driver.
- CUPS queue `XS80` (default printer), URI `usb://Printer/POS-80?serial=…`, driver zj-58 (`rastertozj` +
  `zj80.ppd`, github.com/klirichek/zj-58 at 6474356, read before installing). The AUR package does not build with
  CMake 4 and GCC 15, so it was built by hand (`-DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_C_FLAGS=-std=gnu17`)
  and the filter and PPD installed with `install`; pacman does not track them.
- Queue options: `PageSize=X70MMY210MM`, `print-scaling-default=none`, `OptionCutter=True`, `CutMedia=EndOfJob`,
  `BlankSpace=False` (blank tail of a page is not fed), `FeedDist=3feed12mm` (last line passes the cutter).
- Browser: Chromium with `--kiosk-printing` and its own profile prints straight to the default printer. The profile
  needs one print through the dialog first (XS80, margins None, scale Default); kiosk printing reuses those settings.

| # | Step | Expected | Actual |
|---|---|---|---|
| 16.1 | Raw ESC/POS to `/dev/usb/lp0`, then plain text through CUPS | Both print and cut | ✅ |
| 16.2 | Cashier opens `/pos/sales` with no shift | Shift can be opened from the page | ❌ only on `/eod` ("Tutup Hari", collapsed in the sidebar); "Buka shift dulu" button disabled. Fixed: banner and checkout button open a shift form in place; same on service notes |
| 16.3 | Print Struk, Chrome dialog | Receipt in the preview | ❌ blank Letter page: a legacy `globals.css` print rule hid everything but `.modal-overlay`, and the print iframe copies that sheet; `size: 80mm auto` is invalid CSS. Fixed |
| 16.4 | Print to XS80 (TRX-MWXU1NEO-YEJWG) | Receipt starts at the top of the paper | ❌ ~22 cm blank first: CUPS `pdftopdf` scaled the page to the driver's 70 mm printable width and centred it on the 3276 mm roll. Fixed with `print-scaling=none` |
| 16.5 | Width on paper | Nothing cut off | ⚠️ text spanned the full 80 mm (`receipt.css` print rule forced `padding: 0 !important`); now 70 mm centred (5 mm sides) |
| 16.6 | Print again (TRX-MWXUT9OI-GQSG9, 2 lines) | Starts at the top, full width, cut after the barcode | ✅ |
| 16.7 | Kiosk printing, fresh profile (TRX-MWXV885V-8H1QO) | Prints straight away, like 16.6 | ❌ several metres of blank paper, then the job stalled and CUPS disabled the queue. The PDF had Chrome's date header and "1/1" footer at the bottom of the 3276 mm page, and the receipt in the middle (a CSS page size added in 16.3 that differed from the paper). CSS page size removed; job cancelled, queue re-enabled |
| 16.8 | Same, after setting the profile once through the dialog (paper 80 × 210 mm, margins None); jobs held and checked before release | PDF: receipt at the top, no header or footer | ✅ PDF and a dry run of the driver: 0.1 mm before the first line, 171 mm receipt, 12 mm feed, cut |
| 16.9 | Release the held job (TRX-MWXW57SH-EOWSN), then one more kiosk print (job XS80-8) | Prints without a dialog, no waste | ✅ user confirmed both prints |

Remaining blank above the first line is about 13 mm: the gap between the cutter and the print head, which no
setting can remove.

Not tested yet: scanning into `/pos/sales` and service notes, the cash drawer, A4 label sheets, and the Windows
setup if the workshop PC runs Windows (paper size and "no scaling" then live in the Windows driver).

---

## 2026-11-26 · Daily backup installed, restore tested (production DB)

Setup and paths: `deployment/backup/README.md` ("Where it runs").

| # | Step | Expected | Actual |
|---|---|---|---|
| 15.1 | Role `lakupos_backup` reads `public.users` | Rows returned | ✅ |
| 15.2 | Same role: `update products` and `insert into _migrations`, even after `set transaction read write` | Refused | ✅ permission denied |
| 15.3 | `SECURITY DEFINER` functions in `public` the role may execute | None | ✅ 0 |
| 15.4 | First dump on Helipod as user `lakupos-backup` | Encrypted dump, ≥ 30 tables | ✅ 48 tables, 640 KB, 33 s |
| 15.5 | Pull to PC Ryzen | 1 file in `~/.lakupos-backup/daily` | ✅ |
| 15.6 | Pull key opens a shell / writes to the VPS | Refused | ✅ rrsync refused both |
| 15.7 | Restore the PC Ryzen copy with `lakupos-restore-test.sh` | `restore: OK`, latest migration 059 | ✅ 48 tables, 2892 rows |
| 15.8 | Compare restored counts with production | Equal | ✅ transactions 135, service_orders 148, transaction_items 222, payments 122 |
| 15.9 | Telegram alerts (db03852): forced weekly all-clear on PC Ryzen; forced failure on Helipod (`MIN_TABLES=999`, scratch dir) | Both messages arrive from @agdsgrid_bot; real backups untouched | ✅ the user confirmed both in Telegram |

Before this, Helipod's PostgreSQL 16 (used only by the bioray trial app) was upgraded to 17.12 with
`pg_upgradecluster`; a `pg_dumpall` of 16 is kept in `/root/pg16-before-upgrade`. Row counts and bioray's own
login (with its tenant setting) matched before and after.

---

## 2026-11-26 · Suspension at login and refresh (production)

Prompted by a wrong note in the entry below ("is_suspended is not checked at login"). Login did check the account's
own flag, and for cashiers (`role = 'user'` with an outlet) the outlet owner's. Real gaps found:
- staff admins and store managers of a suspended tenant could still log in (a superadmin suspends a tenant by
  flagging only the owner row, `users.id = tenant_id`);
- `auth.refresh` never checked suspension, so open sessions lived on for up to 30 days.

Fix be0b3f6: the check moved into `createRefreshToken`, which login and refresh both go through. It looks at the
account's flag, then the tenant owner's. Unit test `src/lib/__tests__/refreshTokenSuspension.test.ts` (3 cases).
Unit tests 189 passed, build passed.

Probe on production after deploy, on the try-out tenant "Bengkel Klien (Uji Coba)"; the owner was flagged for a few
seconds and unflagged in a `finally`:

| # | Step | Expected | Actual |
|---|---|---|---|
| 14.1 | Cashier logs in, then refreshes | Both work | ✅ |
| 14.2 | Flag the owner, refresh the cashier's session | Refused, cookies cleared | ✅ "Failed to refresh token - please login again" |
| 14.3 | Cashier logs in | FORBIDDEN, tenant message | ✅ "Akun bisnis Anda telah dinonaktifkan. Hubungi pemilik." |
| 14.4 | Owner logs in | FORBIDDEN, account message | ✅ "Akun Anda telah dinonaktifkan. Hubungi admin." |
| 14.5 | Unflag, cashier logs in | Works | ✅; both accounts `is_suspended = false` afterwards |

Still by design: a request with an access token issued before the suspension works until that token expires
(15 minutes), since the tRPC context trusts the signed JWT without a database read.

---

## 2026-11-26 · Try-out tenant for Bengkel Klien (production)

For the client's progress report: a separate tenant the client can log in to before go-live, so their tries do not
touch the test tenant above. Created with `scripts/client-demo-tenant.mjs create` (tRPC calls the UI makes, SQL
only to verify the email, set the plan and set passwords). Passwords and the owner's PIN were generated, written
to a mode-600 file outside the repo and into the report PDF; they are not in the repo or this log.

| # | Step | Expected | Actual |
|---|---|---|---|
| 13.1 | Register `pemilik@klien.test`, store "Bengkel Klien (Uji Coba)", HYBRID; verify email; plan `custom`; workshop module on | Owner can log in, plan custom | ✅ |
| 13.2 | Set the owner's approval PIN (`users.setPin`) | Accepted | ✅ |
| 13.3 | `products.importCatalog`: 5 labour items, 10 parts with opening stock, no SKUs given | 15 created, SKUs generated, stock for 10 | ✅ 15 created, stocked 10 |
| 13.4 | Rerun the script | Nothing duplicated | ✅ 0 created, 15 skipped; mechanics, members and notes reused |
| 13.5 | `products.assignMissingBarcodes`; label page with 2 parts | EAN-13 barcodes, A4 preview | ✅ (screenshot in the report) |
| 13.6 | 2 mechanics, stamp card 10 → 1 free service, members M0001/M0002 with motors | Saved | ✅ |
| 13.7 | Open notes B1234ABC (member, 3 items, Rp150.000) and B9012DEF (walk-in, 2 items) | Both in the queue | ✅ |
| 13.8 | Create `kasir@klien.test` (CASHIER, outlet scope) and log in | Login works | ✅ |
| 13.9 | `transactions.myActions` as cashier and owner | Cashier: request void/refund only. Owner: request and approve | ✅ |
| 13.10 | Cashier `workshop.notes.listOpen` | Sees both notes | ✅ 2 |

Bugs found:
- The first run failed to log in after setting the password: the bcrypt hash (`$2b$08$…`) went through a shell
  argument and `$…` was expanded. Fixed in the script before commit: queries go through a file (`-f`).
- The default page header still said "Bahann POS" (products, labels, settings, approvals…). Fixed in 64cc2e8.
- ~~`users.is_suspended` is not checked at login~~ **Wrong, corrected the same day:** login did check it (a grep
  cut short by `head` hid `auth.ts`). The real gaps were narrower; see "Suspension at login and refresh" above.

Evidence: tenant "Bengkel Klien (Uji Coba)", notes B1234ABC and B9012DEF, deploy 64cc2e8 (Vercel success).
To take access away: `SUPABASE_PROJECT_REF=… node scripts/client-demo-tenant.mjs revoke` (open sessions end
within 15 minutes, when their access token expires; the data stays).

---

## 2026-11-25 · Tenant isolation audit and fixes (production DB, then production)

Asked by the user before onboarding more clients: can one tenant see or change another's data? Three read-only
code reviews covered every router, repository, use case and SQL function; the database was checked for RLS and
anon access. Every finding below was re-read before fixing. Fix commit `9b51bf5`, migration 059.

**Cross-tenant leaks found and fixed**

| # | Where | What a logged-in user of tenant B could do to tenant A | Fix |
|---|---|---|---|
| 12.1 | `stock_sales_monitor` view (hand-made, not in migrations) | **Anyone with the public anon key, without logging in**, could read stock, sales and revenue of every tenant: it runs with owner rights and skipped RLS | Dropped (059) |
| 12.2 | `users.getById` | Read A's user (email, role, permissions) by id | Tenant filter |
| 12.3 | `users.updatePermissions` | Overwrite A's user permissions | Tenant filter, NOT_FOUND |
| 12.4 | `expenses.list` / `getDailySummary` | Read A's expenses by passing A's outletId | Caller's outlets only |
| 12.5 | `expenses.void` | Void A's expense by id | Tenant filter |
| 12.6 | `promotions.update` / `getUsageStats` / `recordUsage` | Change A's promotion, read its usage, run up its use count | `promotions.tenant_id` everywhere |
| 12.7 | `stock.record`, `sales.record`, `sales.recordOffline` | Record stock/sales against A's product | Product must be the tenant's |
| 12.8 | `stock.getMovements` | With no outlets, the query had no outlet filter: every tenant's movements | Empty scope returns nothing |
| 12.9 | REST `POST /api/stock`, `/api/sales` (unused) | Overwrite A's daily stock with a forged, unsigned Supabase cookie | Routes and `src/middleware/auth.ts` removed |
| 12.10 | Crypto plan payment | Get a plan for any amount (amount came from the browser), or with another tenant's on-chain transfer | Amount must cover the plan; unique `crypto_tx_hash` (059); transfer after the request; no double grant |

Also fixed inside one tenant: the dashboard cache was keyed on the requested outlet, not the caller's scope, so a
cashier could get the admin's all-outlet revenue and profit. Now keyed on the caller's resolved outlets.

**Evidence**

- Before the fix, production (old code), as `agdscid+bengkel-uji` with ids of another tenant (status only, data
  discarded): `users.getById` → OK with data; `expenses.list` → OK, 1 row of the other tenant.
- Anon key before migration 059: `stock_sales_monitor` HTTP 206 with 5 rows; after: HTTP 404. `products`,
  `transactions`, `users` return 0 rows to anon (RLS on, no anon policy).
- Migration 059 on a production copy: applies, re-applies as a no-op, a duplicate `crypto_tx_hash` is refused.
  Then applied to production and recorded in `_migrations`.
- Probe script (17 checks: 9 cross-tenant must be refused, 6 own-tenant must work, 2 removed routes 404):
  local `next dev` on the production DB **17/17**; production at `9b51bf5` **17/17**. The permissions probe sent
  an empty object, so nothing could change even if it had passed; the victim's permissions hash is unchanged.
- Workshop E2E suite on production at `9b51bf5`: **13 passed in 2.0 min** (walk-in `E2EWW35XEK`, note discount
  `TRX-MWW37WYD-HJLYK`, discount then void `TRX-MWW38515-2XU92`, import tag `IMP377V5`).
- Unit tests 186 passed, 2 skipped (new: `cryptoAmountCoversPlan`); build passed.

**Checked and correctly scoped:** transactions, payments (checkout, settings), transaction approvals, shifts,
cash sessions, POS devices, products and catalogue import, outlets and outlet groups, stock alerts, audit,
business profile, all workshop procedures and the offline push (`offline_ops` keyed on tenant + op id), auth,
impersonation, superadmin. The SECURITY DEFINER SQL functions are not executable by anon.

**Not fixed yet (inside one tenant, or latent):**
- Outlet scope: `shifts.list`/`getById`, `posDevices.list`, `stock.getInventoryList` without an outlet, workshop
  `vehicles.lookup/history`, `outletGroups.list` show other outlets of the same tenant to an outlet-scoped role.
- `users.verifyPin` has no attempt limit (a cashier could try every PIN of the approver).
- `users.updateRole` lets a co-admin demote the tenant owner.
- Workshop procedures check login and module, not role (an auditor could edit notes).
- Latent: `src/lib/payment/payment-service.ts` (unused) has unscoped queries; several repositories skip the
  tenant filter when `tenantId` is empty (cannot happen today: `users.tenant_id` is NOT NULL).
- Supabase Auth sign-up is enabled though the app no longer uses Supabase Auth.
- Functional, not security: promotion codes cannot work yet (`promotion_usage` table and the old `owner_id`
  column never existed; codes now validate by tenant, usage recording still fails).

## 2026-11-25 · Reset page names the account, Indonesian login error (local app → production DB, then production)

Found while the user tried a cashier account: a reset done in the phone PWA landed on the user's superadmin account,
because the forgot-password email had been autofilled and the reset page did not say which account it was for.
Commit `4fb24a1`: `auth.verifyResetToken` returns the account email for a valid, unused link; the reset page shows
it with a hidden `username` field so the browser saves the password under that account; the login form has
`autocomplete` hints and shows `login.error` for UNAUTHORIZED.

| # | Check | Result |
|---|---|---|
| 11.1 | A reset token made by hand for the unused test cashier `agdscid+kasir-uji@gmail.com` (raw token kept in a private scratch file, row deleted after each check); open `/reset-password?token=…` at 390×844, not submitted | Box "Password baru untuk akun: agdscid+kasir-uji@gmail.com" above the password fields ✅ |
| 11.2 | Login with that email and a wrong password | "Email atau kata sandi salah" (was "Invalid email or password") ✅ |
| 11.3 | Unit test `VerifyResetTokenUseCase` | Valid link names the account; used, expired and unknown links do not, and do not look the user up ✅ |

Runs: local `next dev` 11.1–11.2 passed (first try timed out waiting for `networkidle`, which `next dev` never
reaches; rerun waiting for `load`). Production `https://lakupos.vercel.app` at `4fb24a1`: 11.1–11.2 passed. Unit
tests 183 passed, 2 skipped; build passed. Both temporary token rows were deleted.

## 2026-11-25 · Top bar attention counts, sidebar without the workflow box (local app → production DB, then production)

Layout change, commit `fdead56`. The sidebar's "Workflow Inti" box (big Kasir and Gudang buttons plus stock-alert and
approval counts) was removed: the links are in the menu and the top bar. The counts moved to the top bar as icons
shown on every screen size: approvals only for people who may approve (`transactions.myActions.canApproveVoid` /
`canApproveRefund`), stock alerts only with the inventory module. A folded sidebar section shows the count inside
it. Workshop tenants get a "Nota Servis" link in the top bar.

| # | Check | Result |
|---|---|---|
| 10.1 | Spec `12-manual-discount`, after the cashier's void request: reload, click the top-bar link named "Persetujuan: N" | Opens `/approvals`; approval with PIN then voids the sale as before ✅ |
| 10.2 | Screenshots, 1440×900 and 390×844, with no pending approvals | Top bar: Dashboard, Nota Servis, Kasir, Gudang (desktop only), then the approval, bell and settings icons (all sizes), no badge; sidebar starts with the user card, then the menu ✅ |
| 10.3 | One void request made by hand on test sale `TRX-MWVTFV9T-TOS8T`, screenshots, then the request rejected | Red "1" on the approval icon on desktop and phone; folded "Operasional" heading shows "1"; nothing left pending after the reject ✅ |

Runs:
- **Local (`next dev`, production DB): 13 passed in 3.8 min.** Evidence: note discount `TRX-MWVTFV9T-TOS8T`, quick
  cashier discount then void `TRX-MWVTGBMO-UB29J`, import tag `IMPTEL2K`.
- **Production `https://lakupos.vercel.app`, commit `fdead56`: 13 passed in 3.3 min.** Evidence: walk-in
  `E2EWVTP0N7`, note discount `TRX-MWVTSGG2-2RTSF`, quick cashier discount then void `TRX-MWVTSSOR-9KLN4`, import tag
  `IMPTRAEQ`.

Unit tests: 181 passed, 2 skipped. Production build passed. The test tenant's stock was topped up afterwards
(`BUSI-NGK-C7` 7 → 37, `OLI-MPX1-08` 0 → 20).

## 2026-11-25 · Manual discount reasons and the void flow (local app → production DB)

From the client pitch: a cashier who lowers a price or gives a discount must give a reason; a void is requested by the
cashier with a reason and approved by a store manager or admin with only a PIN. Migration 058 was tested on a
production copy first (applies, re-applies as a no-op, `manual_discount` without a reason and an unknown reason are
refused by the checks), then applied to production and recorded in `_migrations`.

| # | Check | Result |
|---|---|---|
| 9.1 | Spec `12-manual-discount`, service note: spark plug 25.000 → 20.000; saving without a reason shows "Pilih alasan diskon dulu."; reason "Barang / kemasan rusak" | Line shows "Normal Rp 25.000 · Barang / kemasan rusak" ✅ |
| 9.2 | Rp5.000 off the note with reason "Lainnya" and no note, then with note "pelanggan tetap" | Refused until the note is written; bar shows "Diskon Rp 5.000 · Lainnya", total Rp65.000 ✅ |
| 9.3 | Pay cash, receipt | Receipt shows "Normal Rp 25.000, hemat Rp 5.000" and Rp65.000 ✅ |
| 9.4 | Sale on the server | `totalAmount` 65.000, `discountAmount` 5.000, `manualDiscount` 5.000, reason OTHER + note; plug line `unitPrice` 20.000, `listPrice` 25.000, reason DAMAGED; labour line no reason ✅ |
| 9.5 | Report `transactions.manualDiscounts` and Laporan page | One line row (5.000, DAMAGED) and one sale row (5.000, OTHER) for the sale; the sale number is listed under "Diskon Manual" ✅ |
| 9.6 | API guard on `transactions.create` | Lowered price with reason "Other" and no note → "Describe the reason…"; Rp999.999 off a Rp25.000 sale → "larger than the amount due"; nothing recorded ✅ |
| 9.7 | Quick cashier: plug 25.000 → 22.000 (Pembulatan), then 10% off the sale (Kebijakan owner / member) | Dialog shows Rp19.800 after the discount; receipt shows "Normal Rp 25.000, hemat Rp 3.000"; sale 19.800, discount 2.200 (manual 2.200, OWNER_POLICY), line 22.000/25.000 ROUNDING; stock −1 ✅ |
| 9.8 | Transaksi page | The row shows "Diskon manual: Kebijakan owner / member, Pembulatan" ✅ |
| 9.9 | Void request with reason "batal", then a 10+ character reason | Refused ("Alasan minimal 10 karakter"), then sent; toast says it waits for approval; sale still completed ✅ |
| 9.10 | Persetujuan: "Setuju" + PIN only | Sale voided, plug stock back to the value before the sale, report rows for the sale marked voided and not counted ✅ |

Runs:
- **Run 1: 2 failed.**
  - Service note: the payment opened the offline cash dialog. Right after `next dev` started, the station's sync had
    not marked the server reachable yet, so it took the offline path. That is the designed fallback, not a bug in the
    feature. The note was left open and cancelled by hand afterwards (`E2EDSCVKBNMK`).
  - Quick cashier: the test's cart-drawer locator matched only the drawer header (test bug).
- **Run 2: 2 failed.**
  - Report: the test's report-section locator was too narrow (test bug).
  - **Real bug: the Void button was not shown at all.** The Transaksi page read the old `users.permissions` flag
    `canVoidTransactions`, which is empty for every owner on production. The server checks role permissions
    (`pos.transaction.void.request`). So no one could start a void from the screen. Fixed: new
    `transactions.myActions` returns the same role permissions the server checks, and the buttons use it.
  - The quick sale from this run (`TRX-MWVKNCNA-KBRJ7`, Rp19.800) stayed completed.
- **Run 3:** spec 12 passed (2/2).
- **Full suite:** **13 passed in 3.1 min**.

Also changed: the void toast said "Transaksi berhasil divoid" while it only sends a request; it now says the request
waits for approval. The spec sets the test tenant's approval PIN to its documented value (`4321`). The test tenant's
spark-plug stock was topped up 5 → 35.

Unit tests: 179 passed, 2 skipped (new: discount rules in `WorkshopUseCase` and `CreateTransactionUseCase`, the
station reducer, the report summary). Production build passed.

Production `https://lakupos.vercel.app`:

- **Run 1, commit `fb9b98f`: 12 passed, 1 failed.** The service-note discount spec opened the offline cash dialog
  again, now on a warm production server, so it was not the dev compile. **Real bug in the station sync:**
  - `enqueue()` calls `sync()`, which returned the run already in progress.
  - An operation recorded after that run had sent its batch (here: the discount set just before "Bayar") waited
    for the next 15 s timer.
  - `flush()` then still found it pending and chose the offline path while online. Payment would still have
    worked, as an offline cash sale synced later, but QRIS and transfer were not offered.
  - Fixed in `8922c5d`: a `sync()` call during a run asks for one more run, and `flush()` waits for it.
  - Locally, from a cold `next dev`, specs 01, 07, 09 and 12 then passed (5/5).
  - The note this run left open (`E2EDSCVL6RPE`) was cancelled.
- **Run 2, commit `8922c5d`: 13 passed in 2.0 min.**
  - Note discount: `TRX-MWVLJ19T-Q6FFV` (Rp65.000).
  - Quick cashier discount then void: `TRX-MWVLJ8M1-8KPT2` (Rp19.800, voided after PIN approval, plug stock back
    to 17).
  - Catalogue import tag `IMPLIDB4`.

---

## 2026-11-25 · Excel catalogue import (local app → production DB)

Rebuilt for the ±900-SKU import promised to Bengkel Klien (contract Pasal 2: harga jual, harga modal, barcode, stok
awal). The old import read only SKU/name/category/price, upserted existing SKUs (wiping a barcode with an empty cell,
turning services into goods) while reporting them as "skipped", dropped 100 rows when one failed, and stopped at 500.

New: `src/lib/products/catalogImport.ts` (parsing, unit tested), `src/server/lib/catalogImport.ts` +
`products.importCatalog` (batches of 200), `BulkImportModal`. Existing SKUs are skipped or updated (only filled
cells; never stock), SKU-less rows match an existing product by exact name, missing SKUs are generated, a barcode
used by another product is refused, initial stock goes to the chosen outlet (daily_stock + stock-in movement).
`products.bulkCreate` and `ProductRepository.bulkUpsert` were removed.

| # | Check | Result |
|---|---|---|
| 8.1 | Spec `11-catalog-import`: shop-style file (title rows, header on row 3 named "Kode Barang / Nama Barang / Jenis / Kategori / Harga Beli / Harga Jual / Barcode / Qty"), 900 parts + 40 SKU-less services + 4 broken rows | Preview: header on row 3, 940 ready, 4 with problems (no name, price "dua ribu", barcode "8,99123E+12", SKU twice), 40 generated SKUs ✅ |
| 8.2 | Import (skip mode) | created 940, failed 0, initial stock recorded 810 (rows with Qty > 0); a sample part has price 15.007, cost 10.007, its 13-digit barcode, TRACKED, stock 7; the 40 services are UNTRACKED with `JAS-00001`-style SKUs ✅ |
| 8.3 | Same file again (skip) | created 0, skipped 940, stock unchanged (7) ✅ |
| 8.4 | Prices +500 (update) | updated 940, price 15.507, cost unchanged, stock unchanged ✅ |
| 8.5 | Clean-up | 0 products with the run tag, 0 orphan daily_stock or stock movements; the test tenant back to 6 products ✅ |
| 8.6 | Visual check of the dialog | Found row numbers one lower than Excel (blank rows were dropped while reading); fixed by keeping blank rows and the sheet's first row; screenshot shows header row 3, data rows 4–6 ✅ |

Runs: spec 11 passed first time (tag `IMP5VQDM`, 43 s); full suite after the row-number fix **11 passed in 2.5 min**
(tag `IMP61BY7`). Unit tests 167 passed, 2 skipped; production build passed. The client's own Excel file has not been
received yet.

Production after deploying `2ef4398`/`8a61ca4`: full suite **11 passed in 1.8 min** on `https://lakupos.vercel.app`;
the import spec (tag `IMP68SNZ`) imported 940 rows in 23 s with the same counts; 0 leftover products afterwards.

---

## 2026-11-25 · Offline mode against production

Environment: production `https://lakupos.vercel.app`, `WORKSHOP_E2E_BASE_URL=https://lakupos.vercel.app pnpm test:e2e:workshop`,
system Chromium. Migration 057 applied before deploying.

**Run 1, commit `804107d`: 9 passed, 1 failed.** `01-walk-in` failed on the receipt check: the dialog's computed
background was `""` (element detached). After an online payment the background sync removed the paid note from the
open list, the editor switched views and remounted the receipt preview, so it flickered and the old element went away.
Fixed in `6fcc5a3`: the receipt is the same fragment child in both views, so React keeps it. Verified locally with
`--repeat-each=3` on specs 01, 03 and 04 (9/9).

**Run 2, commit `6fcc5a3`: 10 passed in 1.0 min**, including `09-offline-reload` with the production service worker.

- walk-in `E2EWV4DPSQ`, note `54fb5f9c-25ed-4727-84c7-8ed28936c2c8`, paid Rp110.000, spark plugs 20 → 18
- offline note `c46ff4fb-1988-4ace-8122-ad702140b806`, receipt `TRX-MWV4EJKW-Q3VX9` = transaction number, spark plugs 18 → 17
- push replay `E2E-OFF-1795550497776`, transaction `879325b8-dfe2-4db5-96b4-28d024f8a4c7`
- offline reload `E2ERV4EQF2` (cancelled afterwards); quick-cashier offline sale `TRX-MWV4ETHT-03XBK`

---

## 2026-11-25 · Offline mode (local app → production DB)

Design: [../OFFLINE_MODE.md](../OFFLINE_MODE.md). Migration `057_offline_ops.sql` tested on a production copy
first (applied twice; first claim `true`, second claim while processing `false`, replay after done returns the stored
result, a claim older than 2 minutes is taken over; `current_stock_levels` gives spark plugs 12 = the latest
`daily_stock`; `authenticated` cannot execute either function), then applied to production.

| # | Spec | What it checks | Result |
|---|---|---|---|
| 7.1 | `07-offline` | `context.setOffline(true)`: open a note for a new plate, add oil change + spark plug from the cached catalogue, pay cash Rp50.000 for Rp40.000 on the station's cash screen; receipt shows Kembalian Rp10.000 and "Dicatat offline"; list shows Lunas + Belum terkirim. Back online: all sent, note paid Rp40.000, the sale's transaction number = the receipt number printed offline, amount paid 50.000 / change 10.000, spark plugs −1 | ✅ |
| 7.2 | `08-offline-push` | API: open + set item + pay cash in one push → done ×3; the same batch again → done ×3 with the same result, one sale, stock −1 once; an op on a missing note → failed `SERVICE_ORDER_NOT_FOUND`, and again on replay | ✅ |
| 7.3 | `09-offline-reload` | Service worker allowed: offline, open a note, reload on `?note=…` and on the list; both load from cache with the unsent note; back online it reaches the server | ✅ |
| 7.4 | `10-pos-offline` | Quick cashier: sell offline, the sale waits in IndexedDB (`synced = 0` index count > 0), back online it appears completed on the server, linked to the shift | ✅ |
| 7.5 | `01`–`06` | Online flows through the new station UI | ✅ |

Final local run of all ten specs: **10 passed in 1.6 min** (after topping up the test tenant through `stock.record`:
spark plugs 4 → 34, oil 6 → 26). Evidence from it: walk-in `E2EWV3VHUE` paid Rp110.000; offline note
`411e70d4-963d-4cf3-84a7-d7f3b34c9266` receipt `TRX-MWV3WLVB-GOFGY`; push replay `E2E-OFF-1795549663755`; quick-cashier
offline sale `TRX-MWV3X4JC-5MYNO`. Unit tests: 146 passed, 2 skipped; production build passed.

Evidence: offline note `60b2e31b-16ee-4001-8011-11ded56af95d`, receipt `TRX-MWV3M7QO-XVNN0`, spark plugs 6 → 5;
push replay note `57e94405-8748-437c-b162-f1df5403a325`, number `E2E-OFF-1795549178939`; reload note
`3c5aa66d-607f-4d96-b11a-0c8c9d5fd6e6` (cancelled afterwards); quick-cashier sale `TRX-MWV3PAXR-YVDQD` (completed,
has shift).

Bugs found and fixed while building it:

1. After an online payment the background sync removed the paid note from the open list while its receipt was on
   screen, so the receipt vanished (specs 03 and 04 failed). The editor now keeps the receipt.
2. Quick-cashier offline sales were never sent: `synced` was a boolean, which IndexedDB does not index (pre-existing).
3. The service worker usually never registered: its `load` listener was added after `load` (pre-existing).
4. Offline quick-cashier sales were sent without their shift, and dropped after five stock refusals (pre-existing).
5. The helper navigated with `page.goto` while offline (test bug); it now stays on the list.

---

## 2026-11-25 · Full suite against production after deploying the fixes

Environment: production `https://lakupos.vercel.app`, commit `8c92104`, Vercel deploy `success`;
`WORKSHOP_E2E_BASE_URL=https://lakupos.vercel.app pnpm test:e2e:workshop`, system Chromium.

**6 passed in 1.1 min.** The receipt preview is styled on the production build too (F3 was first seen there),
and the receipt shows Bayar Rp150.000 / Kembalian Rp40.000.

- walk-in: plate `E2EWV250KZ`, note `c497e34b-4412-4c6f-9c68-b00812a0299c`, paid Rp110.000, spark plugs 14 → 12
- guard: `E2EGV25DTU`, cancelled
- member: note `2eb1fad0-b63c-477f-8194-166e3f4615a1`, stamps 6 → 7 / 10
- voucher: `VCR-A34938A0`, paid Rp55.000
- labels: passed
- bulk barcodes: part `2000000000084`, service none

---

## 2026-11-25 · Fixing the findings from phases 1–6

The owner asked for every finding logged so far to be fixed. Each fix and how it was verified:

| # | Finding | Fix | Verified by |
|---|---|---|---|
| F1 | `daily_sales` kept only the first sale of a product per day (insert hit `UNIQUE (product_id, outlet_id, sale_date)`) | Migration `056_daily_sales_accumulate.sql`: `add_daily_sale` adds to the day's row atomically, never below 0; voids subtract on the day of the sale; existing rows recomputed from transactions | Prod copy: before 14 units, after 30 = completed sales; +2 +3 → 9, void −2 → 7, clamps at 0; idempotent; `authenticated` cannot execute. Applied to production. After the suite: today's `daily_sales` equals completed transactions for all 4 products (BUSI 6/6, JASA-GANTI-OLI 3/3, JASA-SRV-RINGAN 6/6, OLI 6/6, revenue equal). Unit tests for sale and void |
| F2 | "Buat barcode kosong" also gave services a barcode | Without a selection, only non-service items are passed to `assign_missing_barcodes`; a selection still gets what was picked | New spec `06-bulk-barcodes`: part got `2000000000077`, service stayed empty; both test products deleted afterwards |
| F3 | Receipt preview rendered inline and unstyled (styled-jsx scoping never applied, dev and prod) | `PrintPreviewModal` rewritten with Tailwind as a real dialog; receipt CSS moved to `src/components/print/receipt.css` (global, all rules under `receipt-*`, `text-*` scoped to `.receipt-container`, no global `@page`/`body` rules) | `01-walk-in` asserts the dialog has a white background and `.receipt-container` has a max width; production CSS bundle contains the receipt rules |
| F4 | `/pos/sales` (and Catat Stok, Riwayat, Produk) loaded only the first 50 products | `products.getAll({ all: true })` pages through the catalogue 1000 rows at a time; the POS draws at most 120 cards with a hint to search or scan for the rest | Unit test: 2300 products loaded in 3 requests; Chrome: POS lists all 6 test products, Catat Stok offers all products, Riwayat loads, no console errors |
| F5 | Receipt showed "Bayar" = total and no change | `PaymentModal` passes the cash handed over and the change to `onSuccess`; POS and service-note receipts use them | `01-walk-in` pays Rp150.000 for Rp110.000: receipt shows Bayar Rp150.000, Kembalian Rp40.000 |
| F6 | `gen:types` pointed at the old Supabase project | Points at `weizdahzmwgsqzdossdq`; `src/infra/database.types.ts` regenerated (now includes the workshop and product-code tables) | `tsc` passes with the new types |
| F7 | Unused `Search` import on the products page | Removed | eslint |

Suite after the fixes (local app → production DB): **6 passed in 1.8 min.**

- walk-in: plate `E2EWV1UAYI`, note `32e55609-d546-46c3-9756-e1b0381aca48`, paid Rp110.000, spark plugs 16 → 14
- guard: `E2EGV1UOTK`, cancelled
- member: note `9cfd309f-d6e3-412c-9735-b5ce636a44bb`, stamps 4 → 5 / 10
- voucher: `VCR-8EE32E0A`, paid Rp55.000
- labels: passed
- bulk barcodes: part `2000000000077`, service none

Unit tests 140 passed, 2 skipped; production build passed.

---

## 2026-11-25 · Phase 6: automated browser suite (`pnpm test:e2e:workshop`)

Environment: local app → production DB (`next dev -p 3123` started by Playwright), system Chromium
(`PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium`), service workers blocked, test tenant as admin. How to run:
[`e2e/workshop/README.md`](../../e2e/workshop/README.md).

| # | Spec | What it checks | Result |
|---|---|---|---|
| 6.1 | `01-walk-in` | New plate, walk-in, labour agreed at Rp60.000 instead of Rp50.000, 2 spark plugs, cash with exact amount; paid total Rp110.000, agreed price stored, spark-plug stock −2, plate has no owner and no open note | ✅ |
| 6.2 | `02-open-note-guard` | Plate with an unpaid note (opened through the API): the dialog warns, "Buka nota" is disabled, "Buka nota itu" jumps to it; cancel needs a reason; status `cancelled` | ✅ |
| 6.3 | `03-member-stamps` | Member B1234UJI pays a visit: stamp card 2 → 3 of 10, vouchers unchanged (a full card would add one); member list shows M0001 | ✅ |
| 6.4 | `04-voucher` | Free-service voucher (max Rp50.000) issued through the API, picked on the note: bill Rp105.000 → Rp55.000, paid total Rp55.000, voucher no longer usable | ✅ |
| 6.5 | `05-labels` | 2 products selected on the products page → label page; 25 + 1 copies = 26 labels on 2 sheets; print intercepted: `@page size: A4`, 21 + 5 labels, 26 barcode SVGs; custom width "52,5" kept; 70 mm × 4 columns blocks printing | ✅ |

Final run: **5 passed in 1.6 min.** Evidence printed by the run:

- walk-in and guard: fresh `E2EW…`/`E2EG…` plates (one each per run)
- member: note `dc7460e4-97e7-4ee1-b97a-7a094aeb5ff4`, stamps 2 → 3 / 10, vouchers 1 → 1
- voucher: note `a739b74a-d50a-41fc-8842-82105ba3874b`, voucher `VCR-C64888E8`, paid Rp55.000

Getting there:

1. First run: all 5 failed to launch. Playwright 1.56.1 wants Chromium build 1194, the cache had 1243. Fixed by
   allowing a system Chromium through `PLAYWRIGHT_CHROMIUM_PATH` (no download).
2. Second run: every page bounced to `/dashboard`. The app layout requires the `user` entry the login page keeps
   in localStorage; an API login only sets cookies, so the layout sent the browser to `/login` and the proxy sent
   it on to `/dashboard`. The global setup now writes that entry into the saved storage state. 4 of 5 passed.
3. `05-labels` selectors were ambiguous (product names repeat in the preview; "Kolom" also matched "Jarak antar
   kolom"). Fixed in the spec, then the full suite passed.

Finding outside the workshop module (not fixed): while the suite ran, the server logged
`Failed to insert daily_sales: duplicate key … daily_sales_product_id_outlet_id_sale_date_key` for every second
sale of the same product on the same day. `CreateTransactionUseCase.recordDailySales` inserts one row per sale,
but the table allows one row per product, outlet and day; the error is caught and logged, the sale itself
succeeds. Nothing in the app reads `daily_sales` (only the admin tenant delete touches it), so no number on screen
is wrong. The table is incomplete and the logs are noisy.

Not covered by the suite yet: void/refund of a workshop sale (PIN approval, stamp and voucher reversal), non-cash
payments, and the stamp-card settings page. These were tested by hand in phases 3 and 4.

---

## 2026-11-24 · Phase 5: generated SKUs and barcodes, A4 sticker labels

### Migration 055 on a production copy

Environment: prod copy (Postgres), dump taken through the session pooler; container and dump deleted afterwards.

| # | Check | Expected | Actual | Result |
|---|---|---|---|---|
| 5.1 | Apply `055_product_codes.sql` twice | Both runs succeed (idempotent) | exit 0 both times | ✅ |
| 5.2 | `internal_ean13(1)`, `(9999999999)` | Valid EAN-13 starting with 20 | `2000000000015`, `2099999999998` | ✅ |
| 5.3 | SQL and TypeScript give the same codes | `internal_ean13` = `internalBarcode()` for 1, 2, 12345 | Identical | ✅ |
| 5.4 | `assign_missing_barcodes` with number 1 already taken by another product | Number 1 skipped; 4 products without a barcode get 2–5 | `…022`, `…039`, `…046`, `…053`; 0 left without a barcode | ✅ |
| 5.5 | Run it again | Nothing to assign | 0 rows | ✅ |
| 5.6 | Give a second product an existing barcode | Refused by `products_tenant_barcode_key` | duplicate key error | ✅ |
| 5.7 | `next_product_codes(tenant, 'sku', 3)` | 1, 2, 3 | 1, 2, 3 | ✅ |

Applied to production afterwards (with the owner's approval): `_migrations` latest is `055_product_codes.sql`,
index present, the three functions are not executable by `authenticated`.

### UI, local app → production DB

Environment: local app → production DB, Chrome at desktop width, test tenant as admin, service worker unregistered.

| # | Scenario | Expected | Actual | Result |
|---|---|---|---|---|
| 5.8 | New product, category "Oli", "Otomatis" next to SKU and barcode | SKU from the category prefix, in-store EAN-13 | `OLI-00001`, `2000000000015`; product saved | ✅ |
| 5.9 | "Buat barcode kosong" on the products page | The 5 older products get barcodes, the one just made is skipped | Toast "5 produk diberi barcode baru"; DB `…022`–`…060`, counter at 6 | ✅ |
| 5.10 | Select all → "Cetak label" | Label page lists the 6 products with their barcodes; preview of the first sheet | As expected; selection survives a reload | ✅ |
| 5.11 | 25 copies of one item, then print (print dialog stubbed in the page) | 30 labels on 2 A4 pages (21 + 9), `@page { size: A4; margin: 0 }`, 30 barcode SVGs, no guide lines | As expected | ✅ |
| 5.12 | Custom size: width "52,5", 4 columns, skip 5 | Decimal comma accepted; first label at row 2, column 2 (52,5 mm; 37,5 mm) | As expected | ✅ (after fix) |
| 5.13 | Custom width 70 mm × 4 columns | "Tidak muat di kertas A4", print disabled, no preview | As expected | ✅ |
| 5.14 | Console on the label page | No hydration or runtime errors | None | ✅ |
| 5.15 | Barcodes decode: the page's JsBarcode settings rendered in Node and scaled to the smallest preset (38,1 mm at 300 dpi), read with `zbarimg` | EAN-13 and CODE128 read back exactly | `2000000000015`, `2000000000060`, `OLI-00001` | ✅ |

Bug found and fixed: in the custom-size fields a decimal comma was dropped on each keystroke ("52,5" became 525).
The fields now keep the typed text and parse it separately; columns and rows are whole numbers.

Not tested: a physical print on sticker paper and a handheld scanner (no hardware yet). Test this on site with the
"garis bantu" option on plain paper first.

Unit tests: `productCodes.test.ts` (6) and `sheets.test.ts` (4); full suite 136 passed, 2 skipped.

---

## 2026-11-24 · Production smoke test after deploying phase 4

Environment: production, commit `780d62c`, Vercel deploy `success`, production build passed locally first.

| # | Check | Expected | Actual | Result |
|---|---|---|---|---|
| P4.1 | `/` | 200 | 200 | ✅ |
| P4.2 | `/members`, `/settings/workshop` without a session | redirect to login | 307 | ✅ |
| P4.3 | `scripts/workshop-test-tenant.mjs` against production | login, plan `custom`, module on, stamp program, plate lookup | all ✅ | ✅ |

---

## 2026-11-24 · Phase 4: stamp-card settings and member pages

Environment: local app → production DB, Chrome at desktop width, test tenant as admin.

| # | Scenario | Expected | Actual | Result |
|---|---|---|---|---|
| 4.1 | Settings → Bengkel loads the saved stamp program | 10 stamps, free service capped Rp50.000, 90 days, summary sentence | As expected | ✅ |
| 4.2 | Change stamps to 8, save, reload; then back to 10 | Value persists across reload; summary follows the form | 8 after reload, summary "Setelah 8 stempel"; restored to 10 | ✅ |
| 4.3 | `/members` list | Andi M0001 and Budi Santoso M0002 with phones; "Member" in the sidebar | As expected | ✅ |
| 4.4 | Budi's member page | M0002 since 24 Nov 2026, stamp card 0/10, voucher SRV-91EDA8F0 usable until 22 Feb 2027, admin buttons | As expected | ✅ |
| 4.5 | Service history of F4321AB | Ten paid notes newest first, paid totals from the sales (first one Rp140.000), km, mechanic, items, complaint; the voided voucher sale not listed | As expected | ✅ |
| 4.6 | Issue a manual voucher | Fixed Rp20.000, 30 days → listed as usable | `VCR-205279B8`, "-Rp 20.000 · bisa dipakai · berlaku s/d 24 Des 2026" | ✅ |
| 4.7 | Void that voucher | Reason required; status "dibatalkan"; no void button afterwards | As expected | ✅ |
| 4.8 | New customer, not a member | Page shows "Jadikan member", no voucher section or stamp card | As expected ("Citra (pelanggan uji)") | ✅ |
| 4.9 | Enrol from the member page | Next member code, stamp card and vouchers appear | M0003, card 0/10 | ✅ |
| 4.10 | Add a motor | `b 777 cit` stored as B777CIT, Honda Vario, listed under the customer | As expected | ✅ |

Changed while testing: service history now shows the amount actually paid (from the sale) instead of recomputing
from current list prices; `/members` got its own top-bar title.

---

## 2026-11-24 · Production smoke test after deploying phases 2–3

Environment: production `https://lakupos.vercel.app`, commit `5404935`, Vercel deploy `success`.

| # | Check | Expected | Actual | Result |
|---|---|---|---|---|
| P.1 | `/`, `/login` | 200 | 200 | ✅ |
| P.2 | `/pos/notes`, `/settings/workshop` without a session | redirect to login | 307 | ✅ |
| P.3 | `scripts/workshop-test-tenant.mjs` against production | login, plan `custom` with no end date, workshop module on, stamp program saved, plate lookup B1234UJI → Andi, 0/10, no duplicate rows | as expected | ✅ |
| P.4 | Production build output: receipt preview styles | `.modal-overlay` gets its styled-jsx class | the CSS rule `.modal-overlay.jsx-fd57750d3ab24db9` exists but the element renders with `className:"modal-overlay"` only, so the preview is not an overlay in production either (also on the quick-cashier page) | ❌ open, must fix before go-live |

---

## 2026-11-24 · Phase 3: paying service notes, stamp card, vouchers

Environment: local app → production DB (commit `19a5700`). Driven in Chrome and, for repeated sales, through the
same tRPC calls from the logged-in browser session. Cash shift opened with `shifts.open` (opening cash Rp200.000).

| # | Scenario | Steps | Expected | Actual | Result |
|---|---|---|---|---|---|
| 3.1 | Cash payment of a member's note | Note F4321AB (member M0002 Budi Santoso, mechanic Dedi, 8.200 km): Kampas Rem Depan ×2 @45.000 + Jasa Servis Ringan @50.000 → Bayar → Cash → 200K → Konfirmasi | Total Rp140.000, change Rp60.000; sale completed; stock kampas −2; note paid; 1 stamp; receipt shows plate, mechanic, km, member, stamps | Change Rp60.000 shown; `TRX-MWUUD63V-AH4I9` completed, linked to customer, vehicle and note `9943d22c…`; note `paid` with `closed_at`; kampas stock 20 → 18; stamp balance 1; receipt as expected | ✅ |
| 3.2 | Stamp card fills up | Nine more notes for F4321AB, each with Jasa Ganti Oli, paid cash via API | Balance 2/10 … 9/10; 10th issues a voucher and resets to 0/10 | 2/10 … 9/10; 10th: `0/10`, voucher `SRV-91EDA8F0` issued | ✅ |
| 3.3 | Paying with the voucher | Note `e419757d…`: Jasa Servis Ringan 50.000 + Oli MPX1 55.000 → choose `SRV-91EDA8F0` → Cash, exact | Preview and charge Rp105.000 − Rp50.000 = Rp55.000; voucher redeemed and linked; receipt shows the voucher | Preview and payment Rp55.000; `TRX-MWUUGGEF-PL4ZE` `discount_amount` 50.000, `voucher_discount` 50.000; voucher `redeemed`, linked; receipt line "Voucher SRV-91EDA8F0: -Rp 50.000" | ✅ |
| 3.4 | Voiding a note sale | `users.setPin` → `transactions.void` on `TRX-MWUUGGEF-PL4ZE` → `transactionApprovals.approve` (PIN) | Voucher back to the member, stamp from that sale reversed, note cancelled, stock restored | Note `cancelled` ("Penjualan nota di-void"); stamp balance 0; `SRV-91EDA8F0` `issued` again; oli stock back to 20 (stock_out 0) | ✅ |
| 3.5 | Restarted and abandoned transfer checkouts | Note `196fa439…` with Jasa Servis Ringan; `startCheckout` bank_transfer + voucher (payment `4087e5af…`), start again (payment `243da9d5…`), then `workshop.notes.abandonCheckout` | Voucher unusable while claimed; restart cancels the first checkout and re-claims; abandon cancels the second and returns the voucher; no stock change | As expected; both payments `cancelled`, both transactions `voided` ("Checkout nota dibatalkan sebelum dibayar"); voucher usable again. Amount was Rp0 (labour fully covered by the voucher). Note then cancelled to clean up | ✅ |

Bugs found and fixed in `19a5700`:
- `payments.startCheckout` kept its own plan-limit table without `custom`, capping contract tenants at 100 sales
  a month. Now one `MONTHLY_TRANSACTION_LIMITS` table, typed so every plan must be listed.
- Receipts printed a stray "00" when discount and tax were 0 (affected every receipt, not only notes).
- The server ignores client prices, so a note's agreed labour price would have been replaced by the list price.
  Note items now carry `agreedUnitPrice`, set only by server code from the note (unit tests added).

Found, not fixed:
- The receipt preview (`PrintPreviewModal`, styled-jsx) renders inline instead of as an overlay under `next dev`;
  its styles are not applied. Production not checked yet.
- The receipt prints "Bayar" = total and no change, like the quick-cashier page.

Open question for the client: a visit paid with a free-service voucher currently also earns a stamp.

---

## 2026-11-24 · Phase 2: service-note screens

Environment: local app → production DB (commit `03554d9`, plus `b3c59b8`), Chrome at desktop width.

| # | Scenario | Expected | Actual | Result |
|---|---|---|---|---|
| 2.1 | Module gating | "Nota Servis" in the sidebar and `/pos/notes` reachable only with the workshop module on | Shown for the test tenant after `businessProfile.setOptionalModule`; Settings → Business shows the toggle | ✅ |
| 2.2 | Plate lookup, known member | `b 1234 uji` → B1234UJI, Honda Beat, Andi (M0001), stamp card 0/10 | As expected | ✅ |
| 2.3 | Open a note | Mechanic Budi, 12.345 km, complaint → note page with those details | As expected | ✅ |
| 2.4 | Add items | Search "jasa servis" + Enter; type SKU `OLI-MPX1-08` + Enter (barcode-style) | Both lines added, subtotal Rp105.000 | ✅ |
| 2.5 | Edit quantity and agreed labour price | Oil ×2; labour 50.000 → 45.000 | Subtotal Rp155.000 | ✅ after fix (lines changed order on update) |
| 2.6 | Open-notes list | Card shows plate, member badge, mechanic, "3 item" | Showed "0 item" until reload | ✅ after fix (list cache not refreshed) |
| 2.7 | Second note for the same motor | Warning "masih punya nota yang belum dibayar" with a link to the open note | As expected | ✅ |
| 2.8 | Cancel a note | Reason required; note leaves the list | As expected (note `2d022b71…`) | ✅ |
| 2.9 | New customer enrolled as member from the dialog | F 4321 AB, Yamaha Mio, Budi Santoso, phone, "Daftarkan sebagai member" | Member M0002 created and linked; km "8.200" stored as 8200 | ✅ |
| 2.10 | Server-side item search | "kampas", "jasa" return matches beyond the first 50 products; labour shows the wrench icon | As expected | ✅ after fix (icon read the wrong field) |
| 2.11 | Mechanics settings | Budi and Dedi listed, activate/deactivate | As expected | ✅ |

Bugs found and fixed: modal bodies had no padding on desktop app-wide (`--card-padding-mobile` never defined,
`b3c59b8`); note lines reordered after edits; open-notes list showed stale item counts; total bar covered the
collapsed sidebar; labour icon missing in search results (`products.getAll` returns `item_type`); top bar said
"Kasir Cepat" on notes; new-note dialog stayed open after opening a note.

Found, not fixed: `/pos/sales` loads only the first 50 products (`products.getAll` default limit), so most of a
900-SKU workshop's parts cannot be searched or scanned there. Must be fixed before Bengkel Klien goes live.

---

## 2026-11-24 · Phase 1: schema, SQL functions, repository

| # | Environment | Scenario | Result |
|---|---|---|---|
| 1.1 | Prod copy (Postgres) | Apply migration 054, then apply it again | ✅ applies; re-apply is a no-op |
| 1.2 | Prod copy (Postgres) | Parts-only sale earns no stamp; non-member earns none | ✅ `not_qualifying`, `not_member` |
| 1.3 | Prod copy (Postgres) | 9 qualifying sales → 9; 10th → voucher, balance 0 | ✅ |
| 1.4 | Prod copy (Postgres) | Award the same sale twice | ✅ no second stamp or voucher |
| 1.5 | Prod copy (Postgres) | Reverse the 10th sale, then reverse again | ✅ voucher void, balance 9; second call no-op |
| 1.6 | Prod copy (Postgres) | Claim voucher (code in lower case), claim again, claim by another customer | ✅ claimed; `VOUCHER_NOT_AVAILABLE`; `VOUCHER_OTHER_CUSTOMER` |
| 1.7 | Prod copy (Postgres) | Bad plate, duplicate plate, second open note, cancel without reason | ✅ all refused by constraints |
| 1.8 | Prod copy (Postgres) | `authenticated` may not execute loyalty functions | ✅ only `service_role` |
| 1.9 | Prod copy (PostgREST) | Integration test: member → note → items (agreed price) → list → reserved stock → lookup → search → cancel; stamp program; manual voucher issue/void | ✅ 2/2 passed, test rows removed |
| 1.10 | Production | `scripts/workshop-test-tenant.mjs` creates and seeds the test tenant through the tRPC API, then reruns without duplicates | ✅ |

Bug found in the test itself (not the code): PostgREST bulk inserts fill unlisted columns with NULL, not defaults.

## How to rerun

- Migration/function checks: restore a copy with `deployment/backup/lakupos-backup.sh` and
  `lakupos-restore-test.sh`, then run the SQL scenarios above against it.
- Repository integration test: see the header of
  `src/infra/repositories/__tests__/SupabaseWorkshopRepository.integration.test.ts`.
- Test tenant: `E2E_EMAIL=… SUPABASE_PROJECT_REF=… WORKSHOP_TEST_PASSWORD=… node scripts/workshop-test-tenant.mjs`.
- UI and payment flows: log in as the test tenant on a local dev server, open a shift, and follow the steps in
  the tables. An automated Playwright suite for these flows is planned (phase 6).
