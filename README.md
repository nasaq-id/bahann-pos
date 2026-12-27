# Laku POS

Laku POS is a multi-tenant point-of-sale system for small shops in Indonesia: retail stores, food and drink outlets,
and motorbike workshops (bengkel). One deployment serves many stores. Each store has its own catalogue, outlets,
staff, cash shifts and reports, and can also run on its own domain with its own name and logo.

It is built with Next.js 16 (App Router), React 19, tRPC 11, Supabase (PostgreSQL) and Redis, and follows a
clean-architecture layout. The money and stock rules run inside database functions, one transaction each.

> Working on the code with an AI assistant? [CLAUDE.md](CLAUDE.md) is the detailed engineering guide: the rules
> per layer, the history of every migration and the conventions this README only summarises.

## Contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Getting started](#getting-started)
- [Commands](#commands)
- [Environment variables](#environment-variables)
- [Database and migrations](#database-and-migrations)
- [Testing](#testing)
- [CI and deployment](#ci-and-deployment)
- [Documentation](#documentation)
- [License](#license)

## Features

**Selling**
- Quick cashier (`/pos/sales`): word-by-word search on name, SKU and barcode; USB/laser barcode scanners and the
  camera; categories; a cart that survives a reload; an undo after clearing the cart; and stock limits checked on
  the screen and on the server.
- Payments: cash, card, bank transfer, e-wallet and static QRIS. The store's own QRIS image is read in the
  browser, and each sale's amount is filled in. A QRIS, transfer or e-wallet sale holds its stock while it waits for
  the money and gives the stock back if it is cancelled or expires.
- Promotions, vouchers, members with stamp cards, and manual discounts that need a reason.
- Receipts printed or sent from the cashier's own WhatsApp.
- Corrections: voids, item refunds, amount refunds and exchanges. The owner approves them with a PIN, or the store
  lets cashiers make them directly and the owner gets a copy of each one.

**Workshop module** (bengkel, [docs/BENGKEL_MODULE.md](docs/BENGKEL_MODULE.md))
- Service notes per number plate, with labour and parts lines, agreed labour prices and one open note per plate.
- Service reminders by mileage or by the motor's own rhythm, sent by hand through WhatsApp.
- Shelf and price labels on A4 sheets, and bulk barcodes for items that have none.

**Stock**
- Every stock change (sale, void, refund, goods received, adjustment, transfer) goes through one database function
  under a per-product lock and is written to the stock history with its reason.
- Low-stock alerts, reorder settings, and a catalogue import from a shop's own Excel file.

**Offline** ([docs/OFFLINE_MODE.md](docs/OFFLINE_MODE.md))
- PWA with a service worker. The quick cashier keeps offline sales in IndexedDB (Dexie) and syncs them every
  30 seconds once it is back online.
- The workshop station is local-first: cached data plus an outbox of operations, pushed idempotently by op id.
- The server bounds the stock an offline sale may take below zero by what the device could have seen while offline
  (stock at the start of its shift, plus goods in, minus its own sales). The offline flag alone never skips the
  stock check.

**Store operations**
- Cash shifts opened and closed from the top bar, with a blind count. The owner checks any difference.
- Expenses; a dashboard and reports (sales, best sellers, manual discounts, refunds).
- Excel (.xlsx, with the store's letterhead) and PDF exports of lists and reports.
- WhatsApp Cloud API notifications to the owner for corrections and receipts to customers (optional,
  [docs/WHATSAPP.md](docs/WHATSAPP.md)).
- A setup guide that tells a new owner the next step.

**Roles and access**
- Owner/admin, store manager (Kepala Toko) and cashier (Kasir). Page access is decided in
  `src/lib/rbac/routes.ts` and enforced on the server with database permission grants.
- A superadmin panel for tenants, plans, trials, store domains, reconciliation and failed audit entries.
- Superadmin impersonation: enter a store as its owner, store manager or a cashier, with that person's role, grants
  and outlets. The session is time-boxed and refused once it ends.

**Integrity and security**
- JWT in httpOnly cookies, refresh tokens, Redis sessions, logout that revokes the access token at once, and rate
  limits on login and the API.
- An append-only history of every sale (`transaction_events`), CHECK constraints and same-tenant triggers.
- A nightly reconciliation of sales, stock, payments and refunds.
- An audit log of every mutation, including refused ones and exports.

## Tech stack

| Area | Tools |
|---|---|
| Framework | Next.js 16 (App Router, React Compiler), React 19, TypeScript 5 |
| API | tRPC 11, React Query, Zod 4 |
| Database | Supabase (PostgreSQL, Storage), SQL migrations with database functions for sales and stock |
| Sessions and cache | Redis: ioredis locally, Upstash in production |
| UI | Tailwind CSS 4 with design tokens in `src/app/globals.css`, Recharts (lazy-loaded) |
| Offline | Service worker (`public/sw.js`), Dexie (IndexedDB) |
| Exports | ExcelJS, PDF through `src/lib/exporters/sheet.ts` |
| Monitoring | Sentry |
| Tests | Jest, Testing Library, Playwright |
| Hosting | Vercel (region `sin1`), Vercel Cron |

## Architecture

Dependencies point one way:

```
domain → use-cases → infra → server (tRPC) → app (pages and components)
```

| Layer | Path | Holds |
|---|---|---|
| Domain | `src/domain/` | Entities, value objects (`BusinessType`, `ItemType`, `StockBehavior`, `PricingModel`), repository interfaces and pure services (stock, pricing, setup guide, service reminders, offline stock allowance). No framework code |
| Use cases | `src/use-cases/` | Application logic per area (transaction, sale, stock, product, auth, workshop, …), depending only on domain interfaces |
| Infra | `src/infra/` | Supabase repositories, the DI container `container.ts`, generated `database.types.ts` |
| Server | `src/server/` | `trpc.ts` (context, `protectedProcedure`, `adminProcedure`, `staffProcedure`, `requirePermission`), the routers in `routers/`, and server helpers in `lib/` |
| App | `src/app/` | Pages; signed-in pages under `(app)/`, API routes under `api/` (`trpc`, `health`, `cron`) |
| Lib | `src/lib/` | JWT, cookies, Redis, audit, payment and QRIS, offline, exporters, i18n, RBAC, impersonation |
| Shared | `src/shared/` | `AppError`, Zod schemas, validation helpers |

**tRPC routers** (`src/server/routers/_app.ts`): auth, users, outlets, outletGroups, products, stock, stockAlerts,
sales, transactions, transactionApprovals, payments, paymentRequests, promotions, cashSessions, shifts, expenses,
dashboard, notices, audit, businessProfile, posDevices, whatsapp, workshop, workshopOffline, impersonation, admin,
superAdmin, contact.

**Signed-in pages** (`src/app/(app)/`): dashboard, pos, products, warehouse, transactions, payments, approvals,
promotions, members, expenses, alerts, notices, reports, outlets, eod, settings, setup, profile, help, about, admin.

**Business types**: a store picks Retail, Food and drink, Service or Hybrid at `/setup`. A product is a product,
menu item, service or package, and its stock is tracked, untracked or consumed. Invalid combinations are refused by
`ItemFactory.validateCombo()`. See [docs/MODULAR_POS_ARCHITECTURE.md](docs/MODULAR_POS_ARCHITECTURE.md).

**Language**: code, comments and errors are in English. The UI text lives in `src/locales/id.json` and
`src/locales/en.json`, read through `useLanguage().t(...)`.

## Getting started

Requirements: Node.js 22, pnpm 11, the [Supabase CLI](https://supabase.com/docs/guides/cli) with Docker (for a local
database), and `psql`. Redis is optional locally: without it, features that need it are turned off.

```bash
git clone <repository-url> laku-pos
cd laku-pos
pnpm install
```

### Local database

The same throwaway database CI uses: production's schema at the baseline migration, the reference rows, and every
later migration.

```bash
supabase start          # local Postgres, API and Studio (ports 54321-54323)
scripts/ci-db.sh        # load the schema, reference data and newer migrations
supabase status -o env  # the URL and keys for .env.local
```

To start over, run `supabase db reset --local` and then `scripts/ci-db.sh` again.

### Environment

Copy `.env.example` to `.env.local` and fill in at least the following:

```env
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<ANON_KEY from supabase status>
SUPABASE_SERVICE_ROLE_KEY=<SERVICE_ROLE_KEY from supabase status>
JWT_SECRET=<any long random string>
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

Do not point a development machine at the production database. Keep that `.env.local` out of any checkout you use
for tests.

### Run

```bash
pnpm dev                # http://localhost:3000
```

Register an account, then pick the business type at `/setup`. `node scripts/set-super-admin.js` makes the user
whose email is in `SUPER_ADMIN_EMAIL` (read from `.env.local`) the superadmin.

## Commands

```bash
pnpm dev                # development server
pnpm build              # production build
pnpm start              # serve the build
pnpm lint               # ESLint (also flags hex colours, tiny text and dark: classes outside the tokens)
pnpm format             # Prettier: single quotes, no semicolons, 120 columns (CI runs format:check)
pnpm exec tsc --noEmit  # type check
pnpm test               # Jest; one file: pnpm test -- path/to/file.test.ts
pnpm test:coverage
pnpm test:e2e           # Playwright
pnpm test:e2e:workshop  # the workshop and cashier browser suite (e2e/workshop)
pnpm gen:types          # regenerate src/infra/database.types.ts from Supabase
pnpm analyze            # bundle analysis
```

On a machine with little memory, run one heavy job at a time (dev server, build, type check or E2E), and keep
Playwright to `--workers=1`.

## Environment variables

| Variable | Needed for |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Database and storage (required) |
| `JWT_SECRET` | Signing sessions (required) |
| `NEXT_PUBLIC_APP_URL` | Links in emails and messages (required) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Redis in production (Upstash) |
| `REDIS_URL` or `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | Redis through ioredis |
| `CRON_SECRET` | Authorises the cron routes |
| `SUPER_ADMIN_EMAIL`, `NEXT_PUBLIC_SUPER_ADMIN_EMAIL` | The superadmin account |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp Cloud API; when these are empty, messages are queued and not sent |
| `VERCEL_API_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID` | Attaching a store's own domain to the Vercel project |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `FROM_EMAIL` | Email |
| `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` | Error tracking |
| `NEXT_PUBLIC_SUPPORT_WA`, `NEXT_PUBLIC_BANK_*` | Contact and payment details shown on the upgrade page |

The full list is in [deployment/ENV_VARIABLES.md](deployment/ENV_VARIABLES.md).

## Database and migrations

- The migrations are in `supabase/migrations/` (`001_…` to `085_…`). Most of the sale, payment, refund and stock
  logic lives in database functions such as `pos_checkout`, `pos_refund_sale`, `pos_exchange_sale` and
  `stock_apply`. Every stock change goes through `stock_apply`, so the app never writes `daily_stock` for a sale.
- Production applies migrations by hand
  (`supabase db query --linked --project-ref <ref> -f supabase/migrations/<file>.sql`) and records each filename in
  `public._migrations`.
- CI tries every migration after the baseline on a production-shaped database before it reaches production
  (`supabase/ci/`, `scripts/ci-db.sh`).
- Never add a second foreign key between two tables the API embeds. PostgREST embeds become ambiguous and every read
  of a sale with its items fails.
- New columns get English names.

## Testing

- **Unit and integration**: Jest, with tests next to the code in `__tests__/` folders (domain services, use cases,
  routers, components).
- **Browser and API flows**: Playwright. The workshop and cashier suite in `e2e/workshop/` covers walk-ins,
  members and vouchers, offline sales and sync, catalogue import, manual discounts, role access, shifts, reminders,
  WhatsApp receipts and barcode scanning. See [e2e/workshop/README.md](e2e/workshop/README.md) for its setup and
  variables.
- To run the suite against a local database, use a checkout without a production `.env.local`, then:

  ```bash
  supabase start && scripts/ci-db.sh && scripts/ci-e2e.sh
  ```

- Every end-to-end run is written up in [docs/testing/WORKSHOP_E2E_LOG.md](docs/testing/WORKSHOP_E2E_LOG.md): the
  environment, the steps, expected and actual results, the evidence, and any bugs with their fix commits.

## CI and deployment

- **CI** (`.github/workflows/ci.yml`) runs lint, format check, type check, Jest, build, and the workshop E2E suite on
  a throwaway Supabase database.
- **Deployment**: Vercel builds `main` (region `sin1`). Health checks are at `/api/health`, `/api/health/database`
  and `/api/health/redis` (`scripts/health-check.sh <url>`).
- **Cron jobs** (`vercel.json`): `expire-trials`, `reconcile` (nightly reconciliation), `whatsapp` (message retries)
  and `audit-retry` (audit entries the database refused earlier).
- **Operations guides** in [deployment/](deployment/): [pre-deployment checklist](deployment/PRE_DEPLOYMENT_CHECKLIST.md),
  [runbook](deployment/RUNBOOK.md), [monitoring](deployment/MONITORING_SETUP.md), [security](deployment/SECURITY.md),
  and backups (`scripts/backup-database.sh`).

## Documentation

| Document | About |
|---|---|
| [CLAUDE.md](CLAUDE.md) | Engineering guide: layers, access rules, every migration and its reason |
| [docs/MODULAR_POS_ARCHITECTURE.md](docs/MODULAR_POS_ARCHITECTURE.md) | Business types, item types, stock behaviour, pricing |
| [docs/BENGKEL_MODULE.md](docs/BENGKEL_MODULE.md) | Workshop module: service notes, members, vouchers, reminders, manual discounts |
| [docs/OFFLINE_MODE.md](docs/OFFLINE_MODE.md) | Offline sales, the workshop outbox and sync rules |
| [docs/WHATSAPP.md](docs/WHATSAPP.md) | WhatsApp Cloud API setup and the message outbox |
| [docs/AUDIT_LOGGING.md](docs/AUDIT_LOGGING.md) | Audit log |
| [docs/REFRESH_TOKEN.md](docs/REFRESH_TOKEN.md) | Sessions and refresh tokens |
| [docs/UX_POLISH_PLAN_2026-12-06.md](docs/UX_POLISH_PLAN_2026-12-06.md) | UI contract: page layout, dialogs, tokens, cashier sizes |
| [docs/NAMING_CONVENTIONS.md](docs/NAMING_CONVENTIONS.md) | Naming conventions |

## License

[MIT](LICENSE) © 2025-2026 nohypelabs
