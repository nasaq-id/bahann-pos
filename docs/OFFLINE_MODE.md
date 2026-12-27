# Offline mode (workshop cashier station and quick cashier)

Written 25 Nov 2026 for the Mr Bengkel go-live. Tests: `e2e/workshop/07`–`10`, log in
`docs/testing/WORKSHOP_E2E_LOG.md`.

## Decision: local-first in the browser, not a second database on the cashier PC

A second PostgreSQL on the cashier PC would need two-way replication with Supabase (not built in;
conflicts are ours to solve), a server to maintain and back up on shop hardware, and it loses
whatever was not yet replicated when that disk dies. Instead:

- **The browser keeps a working copy** in IndexedDB (Dexie, `src/lib/offline/database.ts`, tables
  `ws*`): catalogue with stock per outlet, customers and members, motors, mechanics, outlets, the
  open shift, and the open service notes. It is refreshed while online (notes every 15 s, the rest
  every 5 minutes and after every sync).
- **Every change is an operation in an outbox** (`wsOutbox`) with an id made on the PC. The screen
  shows the server's notes with the unconfirmed operations replayed on top
  (`src/lib/offline/workshop/reducer.ts`), so the same code path runs online and offline.
- **The server applies operations in order, once each** (`workshop.offline.push`,
  `src/server/routers/workshopOffline.ts`). `offline_ops` (migration 057) records every op id; a
  replay after a lost response gets the stored outcome. Notes, customers and sales carry the ids
  made on the PC, so nothing is created twice. A stock fill carries its op id down to the stock movement
  (migration 088), so it counts once even if the server stopped between applying it and marking it done.
- **The server stays the source of truth** for stock, stamps, reports and member codes.

## What works without internet

| Works offline | Waits for internet |
|---|---|
| Open a note (known or new plate, existing or new customer, member sign-up), mechanic, km, complaint | QRIS, bank transfer, e-wallet (need confirmation) |
| Add/remove parts and services, agreed labour price, lowered prices and a discount on the note (with their reasons), scan barcodes (cached catalogue) | Vouchers (two stations could spend one twice) |
| Cancel a note with a reason | Stamp card display; stamps are counted when the payment reaches the server |
| Take **cash** and print the receipt (number printed = transaction number on the server) | New member code (shows "kode menyusul") |
| Reload the page / reopen the browser (service worker serves the page) | Reports, settings, products page |
| Quick cashier `/pos/sales` cash sales | |
| Fill in the stock of a product with none ("Isi stok dulu", both screens) | |

## Rules on the server for sales made offline

- Recorded at the time they were made (`created_at`), with the receipt number from the station.
- The note is pinned to the lines and prices the customer was charged before the sale is recorded.
- A stock shortfall does not refuse it when the cashier could have seen that stock offline: the stock
  when their shift opened, plus goods in since (receipts, voids, refunds), less what they sold since
  (`offlineStockAllowance`, `src/domain/sales/offlineStock.ts`, read from `stock_movements`). The line
  then takes the stock below zero and the gap is logged ("Offline sale oversold …"; `STOCK_SHORTAGE`
  on the sale). A sale past that is refused like an online one (`INSUFFICIENT_STOCK`) and stays on
  the device as refused: the `offline` flag comes from the client, so on its own it never lifts the
  stock check (before 26 Dec 2026 it did). Only a little past the plan limit (`offlinePlanCeiling`).
- A tracked product never counted at the outlet counts as none in stock (since 28 Dec 2026; before,
  such a sale went through without moving stock). The cashier screens still list a product with no
  stock; picking it opens "Isi stok dulu", where any cashier fills its stock in
  (`stock.fillAtCounter`, migration 086). Offline the fill is kept on the device and counts at once:
  the quick cashier keeps it in IndexedDB `stockFills` and sends it before the sales, holding the
  sales back while a fill is still waiting; the station sends it as a `stock.fill` outbox operation
  ahead of the note's payment. Each fill is applied once per id, accepted even if someone filled the
  stock meanwhile (online it is refused once the product has stock), recorded as a `counter_fill`
  stock movement under the cashier and an audit entry, and listed in the owner's notices.
- Accepted on a shift the same cashier has closed meanwhile; the EOD page refuses to close a shift
  while offline work is still waiting, so this is only a fallback.

## When the server refuses an operation

A business-rule refusal (e.g. another device already paid the note, the plate got an open note
elsewhere) is stored as failed and shown on the station: "N perubahan ditolak server, perlu dicek",
with *Coba lagi* (sent again under a new id) or *Buang*. Server errors and network errors are not
refusals: the batch stops and is retried in order later.

## Things the shop must know

- **Open the station once online** on each PC (and after a long time away) so it downloads its
  data. The bar shows "Data barang & member per HH:MM".
- **Open the cashier shift while online.** Without a stored shift the station cannot take cash
  offline.
- **Do not clear browser data or use a private window** on the cashier PC: unsent work lives in
  IndexedDB. The app asks the browser for persistent storage.
- Work recorded by one account is sent only by that account; signing in as someone else shows a
  warning until the original user signs in again.

## Fixed along the way

- Quick-cashier offline sales were never sent: `synced` was a boolean, which IndexedDB cannot
  index, so the "not sent yet" query always came back empty. It is now 0/1 (Dexie v2 migrates old
  rows), sales carry their shift, and they are no longer dropped after five stock refusals.
- The service worker was registered inside a `load` listener added after `load` had fired, so it
  usually never registered and no page was cached for offline use.
