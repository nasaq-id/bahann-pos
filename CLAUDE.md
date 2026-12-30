# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
pnpm dev              # Start dev server on :3000
pnpm build            # Production build
pnpm lint             # ESLint
pnpm format           # Prettier (single quotes, no semicolons, 120 columns; CI runs pnpm format:check)
pnpm test             # Jest (unit/integration)
pnpm test:watch       # Jest in watch mode
pnpm test:coverage    # Jest with coverage
pnpm test:e2e         # Playwright E2E
pnpm test:e2e:ui      # Playwright with UI
ANALYZE=true pnpm build  # Bundle analysis

# Run a single test file
pnpm test -- src/components/ui/__tests__/Button.test.tsx

# Regenerate Supabase TypeScript types (outputs to src/infra/database.types.ts)
pnpm gen:types
```

### Memory on the dev machine (required)

Since 19 Dec 2026 the dev machine is a MacBook Pro M2 (macOS) with **8 GB RAM**; the old Dell Latitude 5420
(Linux, 11G + zram, systemd-oomd, `qa-dev` / `qa-scope` scripts) is retired and those scripts do not exist here.
macOS has no cgroup limits, so keep memory in check by hand:

- Run only one heavy thing at a time. Stop `next dev` before `pnpm build`, `pnpm exec tsc --noEmit` or a full E2E
  run that starts its own server; do not leave `next dev` running when the work is done.
- Start the dev server in the background (Bash `run_in_background`), not in the foreground:
  `node_modules/.bin/next dev -p 3123` (the port the workshop E2E expects). Stop it with
  `lsof -ti :3123 | xargs kill`.
- Keep Playwright to 1–2 workers locally (`--workers=1`) and headless; check pressure with
  `memory_pressure` or `vm_stat` if things slow down.

## Architecture

This is a **Clean Architecture / DDD** Next.js app (App Router). Dependency flow:

```
domain → use-cases → infra → server (tRPC) → app (pages/components)
```

### Layer Responsibilities

| Layer | Path | Purpose |
|---|---|---|
| **Domain** | `src/domain/` | Pure entities (`User`, `Product`, `DailySale`, `DailyStock`, `BusinessProfile`) and repository interfaces — no framework deps |
| **Domain Catalog** | `src/domain/catalog/value-objects/` | Enums: `BusinessType`, `ItemType`, `StockBehavior`, `PricingModel` |
| **Domain Services** | `src/domain/services/` | `StockService`, `PricingService`, `ItemFactory`, `BusinessTypeStrategy` — pure business logic |
| **Domain Errors** | `src/domain/errors/` | `DomainException` with machine-readable error codes |
| **Use Cases** | `src/use-cases/` | Application logic (`RecordDailySaleUseCase`, `LoginUserUseCase`, etc.) — depend only on domain interfaces |
| **Infra** | `src/infra/` | Supabase repository implementations; DI container at `container.ts` |
| **Server** | `src/server/` | tRPC routers that call use-cases/infra; `trpc.ts` defines context + procedure types |
| **App** | `src/app/` | Next.js App Router pages; authenticated routes under `(app)/` |
| **Lib** | `src/lib/` | Cross-cutting utilities: JWT, Redis, cookies, audit, payment, i18n, tRPC client |
| **Shared** | `src/shared/` | `AppError`, Zod v4 schemas, validation helpers |

There is also `src/interfaces/` (api, controllers, presenters) which mirrors an MVC adapter layer on top of the use cases, though tRPC routers are the primary API surface.

### tRPC

Router mounted at `src/app/api/trpc/[trpc]/`. All sub-routers combined in `src/server/routers/_app.ts`:

```
auth, stock, sales, products, outlets, dashboard, transactions,
cashSessions, promotions, stockAlerts, users, audit, businessProfile
```

Three procedure types in `src/server/trpc.ts`:
- `publicProcedure` — unauthenticated
- `protectedProcedure` — requires valid JWT session
- `adminProcedure` — requires `role === 'admin'`
- `requirePermission(key)` — granular permission middleware (admins bypass; others checked against `users.permissions` JSONB column)

tRPC client is at `src/lib/trpc/client.ts`; React provider at `src/lib/trpc/Provider.tsx`.

### Authentication

- JWT stored in **httpOnly cookie** (`auth_token`, refresh token in `refresh_token`); Authorization header accepted as fallback.
- Sessions written to **Redis** (`session:<userId>`, 7-day TTL): `src/lib/redis.ts` (local ioredis) or `src/lib/redis-upstash.ts` (Upstash in production).
- Route middleware at `src/middleware/auth.ts` (Supabase session helper).
- Refresh tokens: `src/lib/refreshToken.ts` + DB table via `supabase/migrations/006_refresh_tokens.sql`.

### Dependency Injection

`src/infra/container.ts` is a simple factory — instantiate use cases with Supabase repo implementations. Import `container` in tRPC routers rather than constructing directly.

### Localization

All **code elements** (variables, functions, comments, errors) must be **English only**. UI text uses i18n:

```tsx
import { useLanguage } from '@/lib/i18n/LanguageContext'
const { t } = useLanguage()
// t('dashboard.title')
```

String tables: `src/locales/en.json` and `src/locales/id.json`. Never hardcode Indonesian strings in JSX.

### Modular POS Architecture (Multi-Business Type)

Laku POS supports multiple business types (Retail, FnB, Service, Hybrid) with flexible item types and pricing. See `docs/MODULAR_POS_ARCHITECTURE.md` for full documentation.

**Key concepts:**
- `BusinessType`: FNB | RETAIL | SERVICE | HYBRID — configured per tenant via `business_profiles` table
- `ItemType`: PRODUCT | MENU | SERVICE | PACKAGE — configured per product
- `StockBehavior`: TRACKED | UNTRACKED | CONSUMED — controls stock deduction
- `PricingModel`: FIXED | TIERED | TIME_BASED — controls price calculation

**Critical rules:**
- UNTRACKED items skip stock deduction in `transactions.create`
- Invalid combos (SERVICE+TRACKED, PRODUCT+CONSUMED, etc.) throw `DomainException` via `ItemFactory.validateCombo()`
- New users must complete `/setup` to select business type before accessing the app
- Stock page only shows TRACKED products

**Key files:**
- Value objects: `src/domain/catalog/value-objects/`
- Domain services: `src/domain/services/` (StockService, PricingService, ItemFactory)
- Setup page: `src/app/(app)/setup/page.tsx`
- Migration: `supabase/migrations/030_modular_product_types.sql`

### Key Patterns

- **Zod v4** for all validation — schemas in `src/shared/schemas/`.
- **Recharts** charts lazy-loaded via wrapper components in `src/components/charts/`.
- **PWA / Offline**: service worker at `public/sw.js`; offline DB via Dexie in `src/lib/offline/`; `SyncManager` auto-syncs quick-cashier sales every 30 seconds when online. The workshop station (`/pos/notes`) is local-first: cached data + an outbox of operations sent to `workshop.offline.push` (idempotent per op id). See `docs/OFFLINE_MODE.md`.
- **Payment**: `src/lib/payment/` — supports `cash`, `qris` (static QRIS), `bank_transfer`, `debit`, `credit_card`; QRIS generation via `qris-generator.ts`.
- **Owner setup guide**: `src/domain/services/SetupGuide.ts` decides the store's phase and next step from what it has (read by `SupabaseSetupFactsRepository`, served by `businessProfile.setupGuide`, owners and admins only). `src/components/setup/` shows it: the sidebar logo (progress ring, steps-left badge, phase under the store name), a top-bar button on phones, the guide panel, and a banner on the page a step leads to. A step is never ticked by hand; optional steps (QRIS/transfer, cashier accounts) never hold a store back.
- **Exports**: Excel (.xlsx, written with ExcelJS: letterhead with the store's logo or the Laku POS mark, a teal heading row, a hairline grid, Plus Jakarta Sans 12) and PDF through `src/lib/exporters/sheet.ts` (`downloadXlsx`, `downloadPdf`: real numbers and WIB dates, totals rows, page footer; `fetchAllPages` reads a list 500 at a time, the database returns at most 1000 rows per request). No CSV: Excel in Indonesian locale reads a comma CSV as one column. Tables use `src/components/ui/DataTable.tsx` (the stock-history look, phone cards, totals row).
- **UI contract** (docs/UX_POLISH_PLAN_2026-12-06.md §3): every page is `PageTabs` (tabbed groups) → `PageHeader` (the only title; one filled primary, ≤ 3 outline, Export always outline) → banner only when something is wrong → `FilterRow` → `DataTable`/cards; dialogs are `Modal` (portal, Escape closes the top one) with `footer={<ModalFooter>}` (Batal first, primary second), `ConfirmModal` instead of `window.confirm`, `Banner` for form errors, `ErrorState` for failed lists; colours through the tokens in `globals.css` (`bg-primary`, `text-fg`, `text-muted`, `border-border`…), a lint warning flags hex colours, 9–11px text and `dark:`. Cashier surfaces use 48px controls and a 56px pay button.
- **Store manager access** (role `manager` → STORE_MANAGER): every page but the store's settings, payment details, team, billing and outlets (`MANAGER_BLOCKED` in `src/lib/rbac/routes.ts`); on the server, catalogue, promotions, shift checks, stock alerts and expense voids use `staffProcedure('<permission>')` (`src/server/trpc.ts`: admin role, impersonation or the database grant) instead of `adminProcedure`, which stays for settings, users and outlets. Products are saved with `owner_id` = the store, whoever adds them.
- **Cashier access** (role `user` → CASHIER): pages in `src/lib/rbac/routes.ts` (`canOpenRoute`, `homeRoute`); the app layout sends a cashier elsewhere to `/pos/sales` without rendering the page, and the sidebar and top bar follow the same list. On the server, money figures go through `canViewReports` / `assertCanViewReports` (`src/server/lib/tenant.ts`: admin role, impersonation or `report.outlet.view`); product rows drop `cost_price` for others. The database grants (`user_has_permission`, migration 035) decide on the server; `src/lib/rbac/permissions.ts` mirrors them for the UI.
- **Superadmin impersonation** (`impersonation.*`, `src/server/trpc.ts` createContext): the superadmin picks whom to enter a store as (owner/admin, store manager or cashier, `impersonation.candidates`); the session gets that person's role, grants and outlets read from the database on every request, and only an admin session holds the whole store (`impersonatingAsTenantAdmin` in `src/lib/impersonation/requestContext.ts`). Own credentials (`auth.revokeAllSessions`, `auth.updateProfile`, `auth.resendVerification`, `users.setPin`) are refused while impersonating. A session that is over (60 minutes, ended elsewhere, target suspended) is refused with 412 `IMPERSONATION_ENDED` while the cookie lingers (12 h grace), and `src/components/layout/ImpersonationGuard.tsx` leaves the store at once, never showing the store over the superadmin's own account.
- **Rate limiting**: `src/lib/security/rateLimiter.ts` — presets `LOGIN` (5/15 min), `API` (100/min), `SENSITIVE` (10/min).
- **Audit logging**: `src/lib/audit.ts`; DB table via `supabase/migrations/005_audit_logs.sql`. Every mutation by a signed-in user is logged by the tRPC middleware `recordActivity` (`src/server/lib/activityLog.ts`): one entry (area = router, `metadata.procedure`, input with secrets hidden) unless the procedure wrote its own entry, and a `FAILED` entry with the reason when a change is refused; device heartbeats and sync reports are skipped. Excel/PDF exports are recorded through `audit.recordExport` from `src/lib/exporters/sheet.ts`.
- **Sentry**: configured via `withSentryConfig` in `next.config.ts`; per-runtime configs in `sentry.client/server/edge.config.ts`.
- **React Compiler** (`babel-plugin-react-compiler`) is enabled — avoid manual `useMemo`/`useCallback` where the compiler can handle it.

### Authenticated App Routes (`src/app/(app)/`)

```
setup, dashboard, pos, products, transactions, payments, stock (warehouse),
outlets, promotions, alerts, eod, settings, profile, reports, help
```

Note: `/setup` is the first page new users see — business type selection (redirects to `/dashboard` if profile exists).

### Environment Variables

Required locally (copy from `.env.example`):

```
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
JWT_SECRET
REDIS_HOST / REDIS_PORT / REDIS_PASSWORD   # local Redis
REDIS_URL / REDIS_TOKEN                    # Upstash (production)
NEXT_PUBLIC_APP_URL
```

Full list including optional Sentry/GA vars: `deployment/ENV_VARIABLES.md`.

### Database Migrations

Supabase migrations live in `supabase/migrations/`. Run via Supabase CLI. When adding new DB columns, use English names (existing mixed-language columns are kept stable to avoid breaking changes).

**Latest migration:** `091_opname_waiting_checkouts.sql` (a note waiting for its QRIS / transfer / e-wallet money has taken its stock already (083), so the count no longer adds its parts back: `opname_owed_by_notes` gives per product the open notes' units less those of their checkouts waiting with `stock_reserved`, used by the count's trigger and by `stockOpname.get`; found by an audit, `e2e/workshop/26-stock-opname.spec.ts`). Before it, `090_opname_pending_stock.sql` (a count no longer takes twice what left the shelf before it: each line keeps `reserved_at_count`, the units on the outlet's open service notes when it was counted (parts on motors, stock taken when the note is paid), and posting adds them back; a sale movement recorded after the count is left out when the sale was made before it (an offline sale arriving late), unless the part was on its note at the count. The count screen shows the parts on open notes per product and warns when a device at the outlet still holds offline sales or note operations (`device_sync_status`); found by an audit, `e2e/workshop/26-stock-opname.spec.ts`). Before it, `089_stock_opname.sql` (stock opname per outlet: `stock_opnames` (one open count per outlet; counting → posted | cancelled, once) and `stock_opname_lines` (the quantity counted per product, the level shown then, stamped by the database clock; frozen once the count is closed); `stock_opname_post` sets each counted product to what was counted plus whatever moved after it was counted, so a sale made after the shelf was counted stays, through `stock_apply` as reference_type `opname` with the count's id (shown as "Stock opname" in the stock history); products not counted keep their stock, a product never counted at the outlet gets its first row. `stockOpname.*` (`src/server/routers/stockOpname.ts`) needs `inventory.opname` at the outlet: owner, admin, area and store managers, not cashiers; page Stok → Stock Opname (`/warehouse/opname`): scan or search, type the count, Enter; result table and Excel export). Before it, `088_counter_fill_once.sql` (an offline stock fill counts once: its id goes to `stock_record_movement` as `p_reference_id`, a repeated id returns the movement already recorded, and a unique index on `stock_movements (tenant_id, reference_id)` for `counter_fill` refuses a second; F12 in `docs/ACID_AUDIT_REPORT.md`). Before it, `087_product_price_history.sql` (`product_price_history`, append-only like `transaction_events`: a BEFORE UPDATE trigger on `products` keeps every selling price and cost change in the same transaction; the app passes who / the real person behind an impersonation / why / where (`product_form` or `catalog_import`) / the import's batch id in the helper columns `products.price_change_*` of the same UPDATE (`priceChangeColumns` in `SupabaseProductRepository.ts`), which the trigger clears. `products.update` refuses a change of an amount already set without `priceReason` (`PRICE_REASON_REQUIRED`, `src/domain/catalog/priceChange.ts`); an Excel import sends one `importId` for all its batches, reason "Import Excel". The owner's notices merge `price_change_notices` (one line per form change, one per import) and `price_change_notices_unread`). Before it, `086_counter_stock_fill.sql` (`stock_record_movement` also takes reference_type `counter_fill`, goods in only: stock filled in from the cashier screen by any cashier who may sell at the outlet, `stock.fillAtCounter` / the station's `stock.fill` operation, `src/server/lib/counterFill.ts`; 1–999 units, refused online once the product has stock, once per id offline; an audit entry and a line in the owner's notices (`notices.list` / `unread` merge the `counter_fill` movements). Since then a tracked product never counted at the outlet counts as none in stock in `CreateTransactionUseCase`, online and offline; the cashier screens open "Isi stok dulu" for it, `src/components/pos/StockFillModal.tsx`, and refuse a product with no price). Before it, `085_revoked_access_tokens.sql` (logout ends the access token at once: `auth.logout` records its sha-256 in `revoked_access_tokens` until the token expires and `createContext` refuses it, see `src/server/lib/accessTokenRevocation.ts`; checked at most every 10 s per server instance and accepted when the table cannot be read, so an unreachable store never locks users out). Before it, `084_note_edit_guard.sql` (found by the 20 Dec 2026 production bug hunt, see `docs/testing/WORKSHOP_E2E_LOG.md`: a service note's lines can only change while it is open, the edit waits for a payment's lock on the note (trigger `service_order_lines_guard`), a paid note's discount is frozen (`service_order_paid_guard`), and `pos_checkout` refuses a note that changed since the app read it with `SERVICE_ORDER_CHANGED` (the cashier sees the new total and pays again); `stock_apply` only checks for shortage when something goes out, so goods can be received for a product below zero). Before it, `083_checkout_holds.sql` (found by the 19 Dec 2026 load tests, see `docs/testing/WORKSHOP_E2E_LOG.md`: a QRIS / transfer / e-wallet checkout waiting for its money takes its stock at once (`transactions.stock_reserved`, `pos_reserve_sale_stock`; confirming it then only records the day's sales), and gives it back when cancelled (`pos_cancel_checkout`, `payments.cancelCheckout`, called by the cashier screen when a waiting payment is abandoned), voided, or past its expiry (`pos_expire_checkouts`, before each waiting checkout and in the nightly reconcile cron); pending sales from before it keep the old way. The QRIS unique code is picked under a per-store lock among every waiting QRIS (`pos_assign_qris_code`). Item refunds are whole rupiah; a cash refund or an exchange needs an open shift at the outlet (`REFUND_NEEDS_OPEN_SHIFT`); confirming a paid QRIS with another reference is refused (`QRIS_ALREADY_CONFIRMED:<ref>`); `reconcile_tenant` (the 068 checks, kept as `reconcile_tenant_068`) also reports `negative_stock`, `qris_amount_twice` and `refund_no_shift`). Before it, `082_audit_log_failures.sql` (audit entries the database refuses are no longer lost: `createAuditLog` in `src/lib/audit.ts` gives each entry its id, tries a transient failure up to three times (a duplicate id counts as written), moves an entity reference that is not a uuid ('bulk', 'batch', 'all') to `metadata.entityRef`, and keeps an entry still refused whole in `audit_log_failures`; `retryFailedAuditLogs` writes them again from the nightly cron `/api/cron/audit-retry` and the superadmin panel's card, which shows only while some wait (`superAdmin.auditFailures` / `retryAuditFailures`); service role only). Before it, `081_store_home.sql` (`tenants.store_home_enabled`, default false: a store's own home page at the root of its domain, the Laku POS landing page as it was before 7 Dec 2026 with the store's name and logo, `src/app/beranda/`; `src/proxy.ts` rewrites the store domain's `/` to `/beranda` for visitors without a session, and `/beranda` sends them to `/login` while the switch is off; the superadmin turns it on and previews it (`/beranda?toko=<domain>`) from the tenant page's Domain toko card, `superAdmin.setStoreHome` / `storeHomePreview`). Before it, `080_service_reminders.sql` (service reminders sent by hand from the cashier's WhatsApp: `tenants.service_reminder_days/km/message`, `customers.service_reminders_off`, `service_reminders` (sent / snoozed / skipped per visit); when a motor is due is `src/domain/services/ServiceReminder.ts` (its mileage, else its own rhythm, else the store's 60 days), the list `src/server/lib/serviceReminders.ts`, `workshop.reminders.*`, page Member → Pengingat Servis, top-bar count, settings on Pengaturan → Bengkel; see docs/BENGKEL_MODULE.md). Before it, `079_shift_cash_presets.sql` (`tenants.shift_cash_presets`, 1–8 one-tap opening cash amounts per store, default 50rb/100rb/200rb/500rb/1jt; `shifts.cashPresets`, `shifts.setCashPresets` for shift.approve, edited from the shift modal). Before it, `078_store_manager_grants.sql` (STORE_MANAGER also gets `pos.transaction.void.request`, `pos.refund.request`, `product.manage`, `price.manage`, `inventory.transfer`: a Kepala Toko runs the store as Square's Manager role; nothing taken away). Before it, `077_one_open_shift_index.sql` (the unique index allows one *open* shift per cashier and outlet; before, a close waiting for the owner counted as active). Before it, `076_shift_close_never_blocks.sql` (`submit_shift` always ends the shift, `closed_at = now()`; a count that does not match keeps status `pending_approval`, meaning the owner has not checked the difference yet; `approve_shift` marks it checked and keeps the expected cash recorded at the count. The shift is opened and closed from the top bar's Shift button and modal, `src/components/shift/`, a blind count; `/eod` redirects to `?shift=open`). Before it, `075_stock_movement_reason.sql` (`stock_record_movement` takes `p_reference_type` ('receive' | 'adjustment') and `p_reason`, kept on `stock_movements`, so the stock page's goods in and adjustments show why in the stock history; the six-argument version is dropped in the same transaction so the API call is not ambiguous; the warehouse filter of the history counts both types and untyped older rows). Before it, `074_qris_tracking.sql` (static QRIS tracked without a payment gateway: the owner's QRIS image is read in the browser and its text kept in `payment_methods.account_details.qrisPayload`; checkout shows that QRIS with the sale's amount filled in (`src/lib/payment/qrisPayload.ts`: tag 01 = 12, tag 54, CRC recomputed); `payments.unique_code` adds a few rupiah only when another QRIS payment of the same amount is still waiting (the sale and the payment amount stay at the total); `pos_confirm_qris` confirms with the reference typed from the payment notification, required and usable for one sale only (`payments.reference_code`); `owner_notices` lists QRIS confirmations as kind `qris`, not counted as unread). Before it, `073_whatsapp_notifications.sql` (WhatsApp messages through the Cloud API, see `docs/WHATSAPP.md`: `tenants.wa_owner_numbers` (up to 3, `62…`), `wa_notify_corrections`, `wa_send_receipts`; `whatsapp_outbox` is filled by a deferred trigger on `transaction_events` when a void, refund, exchange or paid sale commits, so nothing is queued for a rollback and the trigger never fails a sale; `whatsapp_claim` hands rows to one sender; `src/server/lib/whatsapp.ts` sends them right after each mutation (tRPC middleware with `after()`), from the daily cron `/api/cron/whatsapp` and from the settings card, retrying and giving up after 5 tries or 3 days; without `WHATSAPP_ACCESS_TOKEN`/`WHATSAPP_PHONE_NUMBER_ID` nothing is sent and Transaksi → Kirim WA opens the cashier's own WhatsApp with the receipt as text). Before it, `072_store_domains.sql` (`tenants.custom_domain`, lower case without www, unique: a store's own domain, set from the superadmin tenant page ("Domain toko"; any host that is not Laku POS's own counts as a store domain, see `src/lib/business/storeHosts.ts`; with `VERCEL_API_TOKEN` the server attaches it to the Vercel project); on it the proxy sends `/` to `/login` and `/register` to `/login`, and the login page shows the store's name and logo from the public `businessProfile.storeBranding`; a client workshop's domain was the first). Before it, `071_tenant_branding.sql` (`tenants.display_name` / `tenants.logo_url`, the store's name and logo in the sidebar, set by the owner or admin on Pengaturan → Jenis Usaha; public storage bucket `tenant-logos`, PNG/JPEG/WebP up to 512 KB, written by the server under `<tenant id>/`). Before it, `070_direct_corrections.sql` (`tenants.corrections_need_approval`, default true; false lets cashiers void, refund and exchange at once through `pos_apply_correction`, the request and its approval in one transaction marked `{"direct": true}`; `owner_notices` / `owner_notices_unread` read what cashiers did to sales from the append-only history for the owner's "Tembusan Kasir" page, top-bar badge and dashboard panel; `owner_notice_reads`). Before it, `069_exchanges.sql` (exchanges as in Square/Shopify POS: `pos_exchange_plan` / `pos_exchange_sale` refund the returned lines and make a new sale paid by them, only the difference changes hands; money back goes through `pos_request_approval('exchange')`; `transactions.exchange_credit` keeps the drawer to real cash; `transaction_exchanges` links them and has one foreign key only; an exchange sale is never voided; `stock_movements.created_at` defaults to `clock_timestamp()`). Before it, `068_reconciliation.sql` (`reconcile_tenant` / `reconcile_all`: daily sales, stock chain and level, payments, history and refunds checked against the sales, results in `reconciliation_runs`; nightly cron `/api/cron/reconcile` and "Cek sekarang" in the superadmin panel; read-only). Before it, `067_device_sync_status.sql` (what each device last reported about its offline queues: pending and refused sales and service-note operations, last seen; shown to admins on the dashboard). Before it, `066_stock_ledger_trial_reset.sql` (`stock_apply` writes the `stock_movements` row for every stock change, sales/voids/refunds with `reference_type`/`reference_id` and the sale number; a paid offline sale may take stock below zero; `tenants.trial_store` and `pos_reset_trial_tenant`, the superadmin reset of a trial store in one transaction). Before it, `065_integrity_constraints.sql` (CHECKs on sale statuses, amounts, quantities and refunds; status only moves forward; finished sales, items, payments and refunds are not edited or deleted except a whole-tenant purge with `lakupos.ledger_purge`; same-tenant triggers on rows that hang off a sale). **Never add a second foreign key between two tables the API embeds** (e.g. a composite `(transaction_id, tenant_id)` next to `transaction_id`): PostgREST embeds become ambiguous and every read of a sale with its items fails; this took checkout down for 25 minutes on 29 Nov. Before it, `064_atomic_approvals_refunds.sql` (`pos_request_approval` / `pos_decide_approval`: one pending request per sale, decided once, the void or refund in the same transaction; `pos_refund_sale` for whole-sale, item (with or without restock) and amount refunds, several partial ones up to what is left, recorded in `transaction_refunds` / `transaction_refund_items`, cash out of the open shift; void only on the sale's day while its shift is open and never after a refund; report functions count refunds on their own day). Before it, `063_atomic_checkout.sql` (`pos_checkout` writes a whole checkout in one transaction (sale, items, note, voucher, promo, payment, and for instant payments completion, confirmation, note closed and stamp in a savepoint), `pos_confirm_payment` for transfers/QRIS, `pos_cancel_note_checkouts`, `promo_record_usage`; creates `promotion_usage`; a repeated sale number returns the stored checkout). Before it, `062_transaction_ledger.sql` (`transaction_events`, the append-only history of every sale, written by the sale functions in the same transaction: SALE_CREATED / SALE_COMPLETED / SALE_VOIDED / STOCK_SHORTAGE, one LEGACY_SNAPSHOT per older sale; a trigger refuses UPDATE/DELETE/TRUNCATE for every role, and only a delete with `SET LOCAL lakupos.ledger_purge = 'on'` as the table owner may purge a throwaway tenant). Before it, `061_atomic_sales.sql` (sales, payment completion, voids and warehouse stock changes each run in one database function and one transaction: `pos_create_sale`, `pos_finalize_sale`, `pos_void_sale`, `stock_record_movement`; every stock change goes through `stock_apply` under a per product/outlet lock and carries the latest row of any earlier day forward. Do not write `daily_stock` for sales or warehouse changes from the app; the catalog import writes the first row of products it has just created, which nothing else can touch yet). Before it, `060_contact_requests.sql` (messages from the landing page contact form; RLS on, no policies, service role only; read on `/admin/leads` by the superadmin). Before it, `059_tenant_isolation_hardening.sql` (drops the hand-made `stock_sales_monitor` view that let the anon key read every tenant's stock and revenue; unique `payment_requests.crypto_tx_hash`; see the tenant isolation audit in `docs/testing/WORKSHOP_E2E_LOG.md`). Before it, `058_manual_discounts.sql` (reasons for discounts a cashier gives by hand: `transactions.manual_discount/discount_reason/discount_note`, `transaction_items.list_price/discount_reason/discount_note`, and the same on open service notes; see "Manual discounts" in `docs/BENGKEL_MODULE.md`). Before it, `057_offline_ops.sql` (`offline_ops` idempotency for the workshop station's offline operations, `claim_offline_op`, `current_stock_levels`; see `docs/OFFLINE_MODE.md`), `056_daily_sales_accumulate.sql`, `055_product_codes.sql` and `054_workshop_module.sql` (workshop module, see `docs/BENGKEL_MODULE.md`). Production applies migrations by hand (`supabase db query --linked -f <file>`) and records each filename in `public._migrations`.

Applying one: `supabase db query --linked --project-ref <ref> -f supabase/migrations/<file>.sql`, then `insert into _migrations (filename) values ('<file>.sql')`. Migrations 045–091 were applied this way, and `_migrations` is the record of what production has.

### CI

GitHub Actions (`.github/workflows/ci.yml`: lint, format, typecheck, test, build, and E2E: the workshop suite on a throwaway
Supabase database with production's schema, see `e2e/workshop/README.md`; it also tries each migration after 082) runs on the mirror
**nasaq-id/bahann-pos**, not on nohypelabs/bahann-pos, whose account is locked by a GitHub billing issue so its jobs
never start. `origin` has two push URLs (nohypelabs, then nasaq-id), so `git push origin main` updates both; Vercel
deploys from nohypelabs. The mirror's build secrets are CI placeholders, not production values.

### Testing and the E2E log

Every end-to-end run (browser flows, API-driven flows, DB checks after a flow) is written up in
`docs/testing/WORKSHOP_E2E_LOG.md`: environment, steps, expected vs actual, evidence (transaction numbers, ids),
bugs found and their fix commits. Record failures too. The workshop test tenant and how to rerun are described there.

Browser suite for the workshop flows: `pnpm test:e2e:workshop` (`playwright.workshop.config.ts`, specs in
`e2e/workshop/`, setup and env vars in `e2e/workshop/README.md`). It changes data on the workshop test tenant only.
