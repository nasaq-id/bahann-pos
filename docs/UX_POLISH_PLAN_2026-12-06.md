# UX polish plan — one look, less noise, nothing removed

Written 6 Dec 2026 for the Mr Bengkel go-live (owner Pak Heri & Bu Mayang on a phone, cashiers with little POS
experience on a 1440×900 PC). Nothing in this document is built yet. It follows `docs/UI_POLISH_PLAN.md`
(27 Nov) and `docs/SIDEBAR_AUDIT_2026-12-04.md`; where it changes a decision from those it says so.

What the user asked for: simpler and easier to use, every page looking like the same product, buttons and fields in
the same places, less noise, and **no feature the customer asked for taken away**. Decisions below are taken from
proven POS apps (§1); none is left open for the owner.

Evidence: a code audit (counts in §2), and 93 screenshots of the workshop test tenant at 1440×900 and 390×844 as
owner, cashier and store manager (6 Dec, dev server on :3123, read-only). Screenshots are not committed.

---

## 0. Where we are against the 27 Nov plan

| 27 Nov item | Status 6 Dec |
|---|---|
| Sidebar too busy (U1–U6) | Done (9747955, RBAC commits): 4 groups, Laporan and Stok as tabbed pages |
| `PageTabs`, `DataTable` + `Pager`, `FilterRow` kit, `EmptyState`, `StatCard` | Built; used by 8 / 6 / 14 pages — the rest still hand-roll |
| Shift as a modal, cashier RBAC, receipt Kirim WA | Done (076–080) |
| Emoji icons | 110 → 5 left (3 files) |
| `text-[9–11px]` | 190 → 145 |
| Raw palette classes | still 2,376 `gray-*`, 469 green family, 394 `blue-*`, 174 purple/indigo; 837 hex literals (80 distinct) in 47 files |
| `alert()` / `confirm()` | 6 → 7 (products, outlets, pos/sales ×2, subscriptions, admin, PrintPreview) |
| `dark:` classes | 1,643 in 74 files (dead: `ThemeContext` forces light) |
| Tokens in `globals.css` | Defined (`--color-primary`, `--color-surface-*`, `--color-border*`, `--color-text-muted`, status colours) but used 40 times in total |
| framer-motion phase | Not started; **dropped by this plan** (§6) |

Decisions from 27 Nov that stand: light mode only; lucide only; every string through `t()`; one header per page.
Decision changed: radius scale (§3.3) — pills for actions and filters are already the house style (login, `Button`,
`FilterBar`, `PageTabs`), so they stay; the 27 Nov "10 px buttons" is withdrawn.

---

## 1. Research → rules we adopt

Sources were read on 6 Dec 2026. Each rule names the one or two sources it rests on.

| # | Rule | Source |
|---|---|---|
| R1 | **One primary action per page, at most three secondary**, in the page header, never at the bottom of the page. | Polaris Page: "Include no more than one primary action and 3 secondary actions per page… Don't include any actions at the bottom of the page" — https://shopify.dev/docs/api/app-home/latest/web-components/layout-and-structure/page.md |
| R2 | **Modal footer: Cancel on the left of the primary, both right-aligned; one primary only; verbs, never "OK/Ya".** | Polaris Modal (primary-action "Only accepts a single button"; labels are "specific action verbs… Avoid vague labels like 'Yes,' 'OK'") — https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal.md ; Material dialogs "end-aligned buttons", negative then positive — https://github.com/material-components/material-components-android/blob/master/docs/components/Dialog.md |
| R3 | **Touch targets 44–48 px on cashier screens and phones; 40 px for desk back-office controls; never below 24 px.** | Apple: "at least 44 points x 44 points" — https://developer.apple.com/design/tips ; Android: "at least 48dp", 8dp apart — https://support.google.com/accessibility/android/answer/7101858 ; WCAG 2.5.8 minimum 24 px — https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum ; NN/g 1 cm — https://www.nngroup.com/articles/touch-target-size/ |
| R4 | **Checkout: items left, cart always visible on the right (about 2:1); on a phone the cart is a separate sheet reached from a bottom bar with the total and "Bayar".** | Shopify POS split screen, cart "visible at all times" — https://changelog.shopify.com/posts/shopify-pos-split-screen-home-layout-for-tablet ; Square portrait "Review sale > Charge" — https://squareup.com/help/ie/article/5429 ; Square cart column ≈ 2:1 on iPad — https://sellercommunity.com/t5/Square-Feedback/Updated-iPad-checkout-screen-is-unreadable-and-unnecessary/m-p/376239 |
| R5 | **Cash tender: suggested amounts + exact amount, change shown at once; confirm = one button.** | Shopify "tap one of the suggested amounts… Accept cash" — https://help.shopify.com/en/manual/sell-in-person/shopify-pos/payment-management/cash-payments ; Square Cash → amount → Tender — https://squareup.com/help/us/en/article/5177-accept-cash-checks-and-other-tender |
| R6 | **After payment: receipt actions (print / send) are secondary; "Transaksi baru" is the way out.** | Square receipt screen then New Sale — https://squareup.com/help/us/en/article/8669-manage-receipt-settings-on-square-point-of-sale ; Lightspeed Finish Sale → receipt → New Sale — https://retail-support.lightspeedhq.com/hc/en-us/articles/360035206534-Understanding-the-Sales-screen |
| R7 | **Shift: open with opening cash (presets), blind count at close, difference shown after.** Already built (076–079); keep. | Loyverse shift (expected/actual/difference, blind count by permission) — https://help.loyverse.com/help/shift-management-loyverse-pos ; Square Start/End Drawer — https://squareup.com/help/us/en/article/8344-start-and-end-a-cash-drawer-session ; majoo Kas Awal — https://majoo.id/panduan-pengguna/detail/206 |
| R8 | **List pages: title → primary → (tabs) → one filter row → table → pager at the bottom; pagination only above 25 rows.** | Polaris resource index template — https://shopify.dev/docs/api/app-home/patterns/templates/resource-index ; index filters anatomy — https://shopify.dev/docs/apps/build/app-home/migrate-from-polaris-react/index-filters |
| R9 | **Modal for a short decision or one form; a page for anything with its own filters or history; never a modal in a modal.** | Polaris Modal "Use as a last resort… never nest" — https://shopify.dev/docs/api/app-home/latest/web-components/overlays/modal.md ; Material "purposefully interruptive… use sparingly", full-screen on phones — https://developer.android.com/develop/ui/views/components/dialogs |
| R10 | **Empty state = why it is empty + one action; a filter that matched nothing gets different wording.** | Polaris EmptyState — https://shopify.dev/docs/api/app-home/latest/web-components/feedback-and-status-indicators/empty-state.md |
| R11 | **Toasts for success only; field errors under the field; page or form errors as a banner that stays; an error state with retry when a list fails to load.** | Shopify alerts matrix ("Avoid toasts for error messages", inline "next to the source") — https://shopify.dev/docs/apps/design/user-experience/alerts ; skeleton guidance "A page that removes the skeleton but has no failure state isn't complete" — https://shopify.dev/docs/apps/build/app-home/migrate-from-polaris-react/skeleton-page |
| R12 | **Progressive disclosure: show the few things used daily; advanced settings behind one clearly labelled fold, two levels at most.** | NN/g — https://www.nngroup.com/articles/progressive-disclosure/ ; Square cart extras behind "…" — https://squareup.com/help/us/en/article/8238 |
| R13 | **Cashiers see fewer pages and fewer controls; owners see money.** Already built (routes.ts, 035/078); the UI must not show a cashier controls the server will refuse. | Shopify predefined POS roles — https://help.shopify.com/en/manual/your-account/users/roles/predefined-roles ; Loyverse Back Office vs POS app — https://help.loyverse.com/help/loyverse-back-office |
| R14 | **Offline: a banner at the top while offline or with unsent work; nothing when all is synced.** | Square offline banner with countdown — https://squareup.com/help/us/en/article/7777 |
| R15 | **Settings: one section per group with a heading and one sentence; save per section; a toast on save.** | Polaris settings template — https://shopify.dev/docs/api/app-home/patterns/templates/settings |

Not verified (fetch failed, so not relied on): Material 3 side-sheet page, Apple HIG Layout page, Pawoon / Olsera /
iReap shift docs, Square settings article 7161.

---

## 2. What the audit found (numbers)

Scope: `src/app` + `src/components`, `.tsx`, excluding `ui/`, tests, landing. 116 files, 44 app pages.

| Finding | Count |
|---|---|
| Raw `<button>` outside the kit vs `<Button>` | **271 in 63 files** vs 179 in 49 files |
| Raw `<input>` / `<select>` / `<textarea>` vs kit | 77 / 12 / 9 vs 70 / 8 / 7 |
| Hex colours in classNames | 837 (80 distinct; `#0F5F56` 158×, `#17201D` 74×, `#E4E6E7` 68×, `#5F675F` 68×; same colours in upper and lower case) |
| Token classes (`bg-primary`, `text-text-muted`…) | 40 |
| Radii in use | `rounded-lg` 246, `rounded-full` 232, `rounded-xl` 229, `rounded` 63, `rounded-2xl` 36, `rounded-md` 16 |
| Page title styles | 12 distinct `h1` class strings; `PageHeader` on 25 pages, own `h1` on 11, none on pos/sales |
| Ways a page starts | 9 (§2.1) |
| Filter row implementations | 7 |
| Modals | **46: 13 shared `<Modal>`, 33 hand-rolled**; 9 footer layouts; 9 title sizes; 4 "primary" colours (teal, two greens, blue) and 4 reds; 14 dialogs without an accessible name; 6 whose backdrop click is broken (`e.target === e.currentTarget` under an `absolute inset-0` child) |
| Cancel labels in modal footers | Batal, Kembali, Tutup, Nanti Saja, Close |
| `ErrorState`, `MetricCard`, `LazyModal` | 0 users each |
| Pages with 0 `t()` calls | expenses, promotions, settings/payments, reports/sales, reports/daily, profile, warehouse/stock (≈1); audit-logs and alerts are in English |
| `title=` tooltips | 116 |
| `globals.css` tablet block (768–1024 px) | forces `button`, `input` to **36 px** — the opposite of R3 on the one width where touch matters |

### 2.1 What looks different page to page (from the screenshots)

- **Two titles per page.** The top bar shows a route title, a badge ("Core POS", "Operations", "Workspace") and a
  sentence; the page repeats a title and another sentence (Nota Servis, Member, Laporan, Stok). Pages outside the
  seven mapped prefixes show "Laku POS · Workspace" instead. On a phone the top bar truncates to "L…" / "K…" because
  seven icons sit beside it, and `PageHeader` hides its `h1` below `md`, so most phone pages have **no title at all**
  (products starts with an "Export Excel" button, outlets with "Tambah Outlet").
- **The filled primary button means different things**: Export Excel (transactions, products, inventory, movements,
  history, labels), Tambah (members, users, outlets, notes), Tutup/Input Baru toggle (expenses), "– Tutup" (promotions).
  Products has two filled buttons; "Tambah" sits at the end of the filter row.
- **Counts shown three times**: products `(6)` in the title, "Total Produk 6" card, "6 produk" footer; outlets has
  three StatCards that all show `outlets.length`; Level Stok has four cards above a table that says the same.
- **Status chrome on every page**: a green "Tersinkroni" pill floats bottom-right even when everything is synced and
  collides with the phone scan FAB; Nota Servis adds a full-width "Online · Semua perubahan sudah tersimpan · Data
  barang & member per 16.11 · Sinkron sekarang" bar; the POS outlet bar repeats "Online" and "Shift aktif" next to a
  top-bar Shift button that already shows the state.
- **The setup guide panel opened by itself** over the dashboard on a fresh browser (the `seenKey` signature was new).
  On the cashier PC that is the first thing anyone sees.
- **Forms in three shapes**: modal (products, users, members, outlets), inline card that toggles from the header
  (expenses, promotions), a full-page form (Catat Stok). Expenses and promotions style their own inputs with a blue
  focus ring (`border-2 focus:border-blue-400`); settings/business selects a tile in blue; profile uses black buttons.
- **Transactions** is called "Monitor Transaksi" (top bar), "Manajemen Transaksi" (page), "Transaksi" (table);
  dates show as `mm/dd/yyyy` placeholders; three labelled buttons per row (Refund · Tukar · Kirim WA) on 395 rows.
- **Approvals** has its own four-tab toggle, own history cards, English "Pending"; **alerts** is English with three
  zero cards; **audit log** is English with a `text-4xl` title and its own pager.
- Phone: `settings/subscriptions` and `expenses` grids do not collapse; the audit-log stat numbers are smaller than
  their labels; the product form sheet puts "Simpan produk" above "Batal" while every other sheet puts it to the right.

---

## 3. The UI contract

Everything below is a rule every page follows after this work; the kit enforces most of it so pages cannot drift.

### 3.1 Page anatomy (every page under `(app)`, pos/sales excepted — §4)

```
[top bar: menu (phone) · quick switch Kasir ⇄ Nota Servis (lg+) · setup · Shift · attention icons · gear]
<PageTabs>            only on tabbed groups (Member, Stok, Laporan), above the title
<PageHeader>          h1 + optional one line + actions: ONE primary (filled), ≤3 secondary (outline), right-aligned;
                      phone: title row, actions wrap under it full width, primary first
[banner]              only when something is wrong or pending (offline, unsent, PIN not set); never decorative
<FilterRow>           one row of 40 px controls: search (md:flex-1) · selects · date range; stacked on phone
<DataTable>           title (with count) · rows · totals · footer count · <Pager> (>25 rows)
                      or <SectionCard> grid for card lists (open notes, reminders, outlets)
```

- The top bar loses the route title, badge and description (`AppLayout.tsx` `ROUTE_META`): the title lives in
  `PageHeader` only, which is **shown on phones too** (`text-xl md:text-2xl font-bold tracking-tight`).
- No StatCards on list pages. Counts live in the table title ("Daftar produk (6)") and footer. StatCards stay on
  Dasbor and Laporan only.
- One subtitle sentence only when it says something the title does not ("Penjualan mengurangi stok otomatis" stays;
  "Kelola katalog produk kamu" goes).
- Secondary actions never go into an overflow menu (none exists in the kit; a cashier should not hunt). Three is the cap.
- Create flows open a modal (products, users, members, outlets, **expenses, promotions**); Catat Stok stays a page
  (it has its own history column and stepper).

### 3.2 Modal anatomy

```
<Modal title description? size>  header: h2 text-lg font-bold · X (aria-label t('common.close')) · Esc · backdrop
  body: form fields (kit <Input>/<Select>/<Textarea>), inline <Alert role="alert"> for form errors
  <ModalFooter>  [extra left slot, e.g. "Total refund Rp 0" / "Hapus diskon"] … [Batal] [Primary]
                 desktop: justify-end, auto width; phone: both full width in one row, primary on the right
```

- Button order in the DOM is always cancel → primary, so Tab reaches the primary last and the e2e `getByRole('button',
  { name: 'Batal' })` keeps working.
- Cancel label: `t('common.cancel')` "Batal". The one exception: when the primary itself is "Batalkan …" (cancel a
  note, void a voucher), the dismiss button is `t('common.back')` "Kembali". "Tutup", "Nanti Saja", "Close" go.
- Primary: `Button variant="primary"`; destructive confirmations `variant="danger"`. Raw green/blue/red buttons go.
- Sizes: `sm` (confirm, PIN, cancel-with-reason), `md` (one-column form), `lg` (two-column form, exchange), `xl`
  (import preview, labels preview). Phone: every size is a bottom sheet (`rounded-t-2xl`, `max-h-[95vh]`); `size="full"`
  only for the service-note editor (`data-testid="note-modal"`, which is a workspace, R9).
- Never two top-level dialogs at once (several specs use an unscoped `getByRole('dialog')`). The note editor's own
  confirm dialogs stay nested as today, because they are already tested that way.
- Every dialog has a name (`title` → `aria-labelledby`, or `aria-label`). Dialog names the tests depend on do not
  change: "Preview Struk", `workshop.offline.payTitle`, `transactions.sendReceipt.title`.

### 3.3 Tokens

Colour — use the tokens already in `globals.css` `@theme`; add four aliases so class names read well:
`--color-muted` (= `--text-muted`), `--color-muted-soft: #8A9188`, `--color-accent: #C98A16` (gold, stamps/vouchers),
`--color-fg-strong: #0B1F1A` (dark panel text). Mapping used when a file is migrated:

| Today | Token class |
|---|---|
| `#0F5F56` / `#0f5f56`, `bg-green-600/500`, `bg-emerald-*` as a button | `bg-primary` / `text-primary` |
| `#0B4E48` / `#0b4e48` / `#0C4D46` | `primary-hover` |
| `#E5F3EF`, `#E8F3F0`, `#E7F5EE`, `bg-emerald-50`, `bg-green-50` | `bg-primary-soft` |
| `#17201D` / `#17201d`, `gray-900`, `neutral-950` | `text-fg` |
| `#2F3A35`, `#5F675F`, `gray-700/600`, `neutral-700` | `text-muted` |
| `#8A9188`, `#6f776f`, `gray-500/400` | `text-muted-soft` |
| `#E4E6E7`, `gray-200/100`, `neutral-200` | `border-border` |
| `#CDD1D3` | `border-border-strong` |
| `#F4F5F5`, `#F3F4F4`, `gray-50`, `neutral-100` | `bg-surface-soft` |
| `#EDEEEE` | `bg-surface-muted` |
| `#B42318`, `#D92D20`, `red-500/600/700` | `danger` (+ `danger-bg`) |
| `amber-*` warnings, `#F6C979` backgrounds | `warning` (+ `warning-bg`); `accent` for gold decoration |
| `blue-*` as a selection/primary colour | `primary` (blue stays only for `info`) |
| `purple/indigo/*` | none — remove |

Radius — `rounded-full` for text buttons, filter controls, tabs, chips; `rounded-lg` (8 px) for inputs, icon buttons
(40 px squares), table wrappers inside cards; `rounded-xl` (12 px) for cards and panels; `rounded-2xl` (16 px) for
modals and sheets only. `rounded`, `rounded-md`, `rounded-[32px]`/`[40px]` literals go (Button uses `rounded-full`).

Spacing — 4 px grid. Page `space-y-4 md:space-y-6`; card padding stays `SectionCard`'s (`px-4 py-4 md:px-6 md:py-5`);
gap between filter controls 8 px; between buttons 8 px; grids `gap-3 md:gap-4`. Pages do not add their own outer
padding (`AppLayout` already pads: `px-3 sm:px-4 lg:px-6`), so `settings/payments`' `p-3 md:p-6 max-w-2xl` and
`warehouse/movements`' inner `overflow-y-auto p-4 md:p-6` go.

Type — page title `text-xl md:text-2xl`; card/section title `text-base font-semibold`; modal title `text-lg`; body
`text-sm`; meta `text-xs`; stat numbers `text-2xl tabular-nums`; money in tables `tabular-nums`. `text-[9–11px]` →
`text-xs` (10 px tracking eyebrows are removed, not shrunk). `text-3xl/4xl` only on auth/landing.

### 3.4 Button hierarchy

| Variant | Use | Per view |
|---|---|---|
| `primary` (filled teal) | the one thing the page/modal is for: Tambah, Nota baru, Catat, Simpan, Bayar, Buka/Tutup shift | 1 |
| `outline` | other actions: Export Excel, Export PDF, Import, Refund, Tukar, Kirim WA, Batal | ≤3 in a header |
| `secondary` (soft grey) | in-card actions and row actions in dark panels | — |
| `danger` | destructive confirmations only; **never** a row button on a list (row Hapus becomes `outline` with a red icon and goes through a confirm modal, no `confirm()`) | 1 |
| `ghost` (new) | text-only inline actions: "Lihat semua", "Ganti outlet", clear | — |
| `size="icon"` (new, 40 px desk / 44 px touch square, `aria-label` required) | search clear, scan, grid/list toggle, ± steppers | — |

`Button` gets `loading` (spinner + `aria-busy`, label kept so widths do not jump) and `iconLeft`. Export is never the
filled button again.

### 3.5 Control heights

| Context | Buttons / inputs | Rows / tiles |
|---|---|---|
| Back-office desk (lists, settings, filters) | 40 px (`h-10`, `size="md"`) | table rows 44 px |
| Cashier surfaces (pos/sales, pos/notes editor, payment, shift, member picker, receipt) at any width | 48 px (`size="lg"`), the pay/confirm button 56 px | product rows and tiles ≥ 48 px, ± steppers 40 px |
| Phone, every page | 44 px minimum (`min-h-11`) | 44 px |
| Icon-only | 40 px desk, 44 px touch | — |

The 768–1024 px block in `globals.css` that shrinks every `button`/`input` to 36 px is deleted; the kit's sizes apply
on tablets too.

### 3.6 States

- **Empty**: `EmptyState` with `title` + one sentence + at most one action. Two wordings per list: `*.empty` (nothing
  yet, action = create) and `*.emptyFiltered` ("Tidak ada yang cocok", action = "Hapus filter").
- **Loading**: `DataTable loading`, `Skeletons` matching the real layout; the title and filters render immediately as
  real text, never a full-page spinner (`layout.tsx`'s auth spinner stays).
- **Error**: `ErrorState` with `onRetry={refetch}` in place of the list when a query fails (today: 0 uses); inline
  `<p role="alert">` under the field for validation; a `Banner` (new, `tone` info/warning/danger, dismissable) at the
  top of a form/modal for a mutation error.
- **Toast**: success only (`t('*.saved')` "Produk disimpan"), 3 s, plus connection errors. `showToast(…, 'error')`
  for form mutations moves into the form's banner (60 call sites, migrated page by page).
- `alert()` / `confirm()` → `ConfirmModal` (`Modal size="sm"` + `ModalFooter`), 7 sites.

### 3.7 Phone behaviour

- `PageHeader` visible; title `text-xl`; actions wrap under it, full width, primary first.
- Top bar on phone: menu, setup button, Shift, attention icons **only when their count > 0** (max two shown; the rest
  are in the sidebar), no gear (it is in "Pengaturan & Bantuan"). The title is no longer there, so nothing truncates.
- Tables become cards (`DataTable mobile`), one action row per card, 44 px buttons.
- Floating things: one at a time. The scan FAB stays bottom-right on phones; the sync pill becomes a top banner (§4.1),
  so they no longer overlap. Toasts bottom-centre.
- Grids declare their phone columns: `grid-cols-1 sm:grid-cols-2 …`; no `grid-cols-3/4` without a phone fallback.

---

## 4. Noise reduction, page by page

Every row names where the feature lives afterwards. **Customer-requested features stay one tap away**: service notes
and plates, member + WhatsApp number, service reminders, receipt print + Kirim WA, shift open/close with cash presets,
manual discounts with reasons, QRIS, cash drawer, offline mode, expenses, approvals / Tembusan Kasir, stock in /
adjust, reports, Excel / PDF export.

### 4.1 Shell (`AppLayout.tsx`, `Sidebar.tsx`, `OfflineIndicator.tsx`, `SetupGuidePanel.tsx`)

| Remove / hide | Why | Where it lives after |
|---|---|---|
| Top-bar route title, badge ("Core POS", "Operations"…), description | second header on every page; English badges | `PageHeader` on the page (phone too) |
| Top-bar quick links "Dashboard", "Gudang" | duplicate the sidebar; "Gudang" even goes to a different page than the sidebar's "Stok" | sidebar. Kept: a two-segment switch **Kasir ⇄ Nota Servis** (lg+) because a bengkel cashier flips between them all day; spec 15 asserts `header a[href="/dashboard"]` is absent for cashiers, which still holds |
| Floating "Tersinkroni" pill when everything is synced | permanent chrome, overlaps the scan FAB and the last table row | **Banner under the top bar** shown only while offline, syncing, with pending or refused items (R14), same texts and `role`/`aria` as today; refused-items dialog unchanged |
| Setup guide auto-opening over the dashboard | covered the whole dashboard on a fresh browser | opens itself only once per account (first visit after `/setup`); afterwards the sidebar ring / phone top-bar button, the steps-left badge and the page banner still show it |
| Gear icon → `/settings/payments` on phone | one of seven icons that push the title out | sidebar "Pengaturan & Bantuan"; desktop keeps the gear |
| Attention icons with count 0 on phone | same | shown as soon as the count is > 0; always in the sidebar |
| `MobileScanFab` on pages where scanning adds nothing (settings/*, profile, help, about, reports) | floating button with no job there | kept on dashboard, products, stok, nota servis, member, transaksi |

### 4.2 Kasir Cepat `/pos/sales` (owner and cashier)

| Remove / hide | Where after |
|---|---|
| Outlet bar when the store has one outlet (Mr Bengkel has one) | outlet name is the store name in the sidebar; with >1 outlet the bar stays with "Ganti outlet" |
| "Online" pill, "Shift aktif / belum dibuka" pill in the outlet bar | offline → top banner; shift state → the top-bar Shift button (already there, `data-testid="shift-button"`); `needsShift` still turns the pay button into "Buka Shift" |
| Eyebrow "CHECKOUT" + "Ringkasan pembayaran" | panel title "Keranjang (n)" with the total; one line |
| Pay button reading "Keranjang kosong" when empty | always "Bayar Rp 0" disabled; wording `pos.checkout.pay` |
| Quota / pending / held pills in the bar | held carts → the "Tertahan (n)" button already in the panel; pending → offline banner; quota → the upgrade modal is opened from a small line in the panel only when the limit is near |
| Shortcut legend (F2 / Enter / F8 / Esc) as a box | one muted line at the panel bottom (desktop only) |
| "Transaksi terbaru" list of 5+ rows under the panel | 3 rows + "Lihat semua" → `/transactions`; a row still re-adds the item (`pos.recent.addAgain`) |
| Hand-rolled square buttons in the dark panel (`Tahan`, `Tertahan`, ±, ×), promo input | kit buttons on dark (`variant="secondary"` dark-aware), `size="icon"` steppers 40 px |
| Hard-coded strings ("Cari produk", "Keranjang kosong", "Kosongkan", "Pilih outlet", "Diskon") | `t('pos.*')` keys |
| `window.confirm` for dropping a held cart | `ConfirmModal` |

Kept exactly: product search + scan + list/grid toggle + category chips + quick picks (`data-testid="quick-picks"`),
member row (`data-testid="sale-member"`, button `pos.member.pick`), per-line price override (`discount.line.button`),
cart discount (`discount.total.button`), promo code, hold/resume (`hold-cart`, `held-list`), F-keys, phone sticky bar
(`Keranjang` + `Bayar`), cart drawer heading "Keranjang".

### 4.3 Nota Servis `/pos/notes` + editor + new-note modal

| Remove / hide | Where after |
|---|---|
| Page title + subtitle under a top bar saying the same | one `PageHeader` "Nota Servis" (top bar no longer titles) |
| `SyncStatusBar` strip when online and all sent | shown only offline / waiting / failed / foreign notes (texts unchanged); "Sinkron sekarang" becomes an outline icon button in the header (`aria-label` kept) and the "data per 16.11" time its tooltip |
| Second underlined "Batal" link inside `NewServiceNoteModal` (line 204) | the footer "Batal" |
| Three hint paragraphs in the new-note modal (newVehicle / orWalkIn / recent) | one line under the plate field; "recent" stays as the list it already is |
| Editor: `Simpan` button inside the details card plus Diskon / Batalkan nota / Bayar at the bottom | details auto-save on blur (same mutation), footer keeps **Diskon · Batalkan nota · Bayar** (`workshop.note.pay` exact) |
| Raw ± / delete buttons on item lines | `size="icon"` 40 px kit buttons; the `+` keeps its accessible name `'+'` (spec 01) |

Kept: plate search + "Cek" (`workshop.newNote.check`), "Buka nota" (`workshop.newNote.open`), open-note guard
(`workshop.newNote.hasOpen`, `openExisting`), agreed price (`workshop.note.agreedPrice`), voucher select
(`workshop.note.useVoucher`), cancel with reason (`workshop.note.cancel*`), offline cash (`workshop.offline.payTitle`),
`data-testid="note-modal"`.

### 4.4 Payment, receipt, send

| Remove / hide | Where after |
|---|---|
| `PaymentModal` own overlay, raw blue/green buttons, "Pembayaran Berhasil" twice, 7-line e-wallet instructions always visible | shared `Modal size="lg"` + `ModalFooter`; one success heading; instructions in a collapsed "Cara bayar" fold |
| Cash step title "Pembayaran Tunai" + "Kembalian akan tampil di sini" placeholder | title "Tunai"; change line appears when an amount is typed; **quick amounts + "Uang Pas" stay** (spec selectors `'Uang Pas'`, `/^Konfirmasi/`, placeholder `'0'`) |
| `PrintPreviewModal` `z-[99999]`, `border-[3px]`, `text-2xl` title, "sendWaLater" hint under the footer | shared modal look; footer `Batal · Kirim WA · Print Struk` (names and `receipt-send-wa` unchanged); the hint becomes the Kirim WA button's tooltip |
| `SendReceiptModal` two helper paragraphs | one line ("Dikirim dari WhatsApp kasir"); phone field + "simpan nomor" checkbox + `openWa` button unchanged |

Kept: method chooser (`/^Cash/`), QRIS with amount, transfer/QRIS confirmation reference, receipt print, Kirim WA,
cash drawer open on print.

### 4.5 Shift (`ShiftModal`, `OpenShiftModal`)

Already shared `Modal`. Changes: `ModalFooter` (single full-width primary is allowed here — it is the only action);
preset editor's "Batal | Simpan" order stays; the three hint paragraphs (noShift, closeHint, presetsHint) become one
line each where the field is. Nothing else; specs 16/17 selectors (`shift-modal`, `shift-difference`,
`shift-presets-edit/-editor`, `shift.open/close/done`, `'50rb'`, `'75rb'`) untouched.

### 4.6 Transaksi `/transactions`

| Remove / hide | Where after |
|---|---|
| Three names (Monitor / Manajemen / Transaksi) | "Transaksi" everywhere |
| Export Excel as filled primary, Export PDF beside it | both `outline`; the page has no create action, so no filled button |
| Date inputs with `mm/dd/yyyy` placeholders | `FilterDateRange` with `lang="id"` and a "Hari ini / 7 hari" pill set (`PeriodPills`) so most days need no date typing |
| Row buttons Refund · Tukar · Kirim WA · Void at 40 px each | **kept** (customer asked for Kirim WA one tap away; specs 12/19 and contrast-qa STATES click them) but `size="sm" variant="outline"` grouped in one cell; Void shows only on the sale's day as today |
| Void modal built on `SectionCard` with a primary (not danger) button | `ConfirmModal` with reason field, `variant="danger"`, button text "Konfirmasi Void" and placeholder unchanged (spec 12) |

### 4.7 Member `/members`, `/members/[id]`, `/members/reminders`

| Remove / hide | Where after |
|---|---|
| Title + subtitle repeating the top bar and the "Member" tab | `PageHeader` "Member" (tab stays as the group switch) |
| Hand-rolled search `<input>` and CSS-grid table | `FilterSearch` + `DataTable` (phone cards: name, plate, last service, WA link) |
| Detail page's "back link + `<p text-2xl font-extrabold>`" | `PageHeader` with the customer name, "Pelanggan baru"-style primary = "Tambah motor"; voucher issue as outline in the card header |
| Reminders page title under a tab with the same label | tab + `PageHeader` "Pengingat Servis" with the count in the title; the two chips become the title count and a filter pill |

Kept: WhatsApp number on the customer (shown and editable), `wa.me` "Kirim WA" link per reminder (`reminder`,
`reminder-optout` test ids, `reminders.member.turnOn/Off`), stamps, vouchers, motors, "Pelanggan baru" modal.

### 4.8 Produk `/products`, `/products/labels`

| Remove / hide | Where after |
|---|---|
| Four StatCards (Total / Kategori / Ada harga / Tanpa harga) | count in the table title; "Tanpa harga" becomes a filter option in the category select |
| "Tambah" at the end of the filter row; Export as the filled header button | header: **Tambah** primary + `Import Excel`, `Buat barcode kosong`, `Export Excel` outline (exactly 1 + 3, R1). Button names unchanged for specs 06/11 |
| Blue batch toolbar banner | neutral toolbar in the table title row when rows are selected |
| `products.readOnly` paragraph + title tooltip | one banner only when the user is read-only |
| `confirm()` on delete | `ConfirmModal` |
| Labels page: long printer hint always visible | collapsed "Tips cetak" fold; the summary line "26 label · 2 lembar A4" stays (spec 05 reads it) |

### 4.9 Stok `/warehouse/stock`, `/warehouse/inventory`, `/warehouse/movements`

| Remove / hide | Where after |
|---|---|
| Catat Stok's "GUDANG" eyebrow, own `h1`, "Riwayat pergerakan" pill and the card's "Lihat semua" | `PageHeader` "Catat Stok"; the Riwayat **tab** is the one way to the history |
| Level Stok's four StatCards | "Perlu diisi ulang (n)" table title; "Stok rendah ≤ 10" stays a filter |
| Movements' own wrapper (`flex h-full` + inner scroll + double padding), hand-rolled filter div | normal page flow, `FilterRow` with the source pill group as a `SegmentedControl` |
| Catat Stok's 56 px full-width submit at the bottom | stays (it is the cashier/owner recording goods — R3 size), but the form is a `SectionCard` and the strings move to `t('stock.*')` |

Kept: barang datang / kurangi stok toggle, stepper with +1/+5/+10/+12/+24, reason field, "Baru dicatat" column, export.

### 4.10 Laporan `/reports/*` and Dasbor `/dashboard`

| Remove / hide | Where after |
|---|---|
| Ringkasan: four StatCards **and** four hand-coloured tiles with the same numbers; English "Total Revenue", "Tren Revenue", "Avg Item/Hari" | one `StatCard` row, Indonesian keys (`reports.*`) |
| Harian: hard-coded targets `5000000` / `150000000` and the "Pertahankan konsistensi…" tip | removed — they are placeholders, not the customer's figures; the chart and recent list stay |
| Title under a tab with the same label | tab + `PageHeader`; the tab is the switch, the header the title |
| Dasbor: own `<header>`, date·outlet line, "n transaksi hari ini" chip, five KPI footnotes, "Aksi cepat" tiles on desktop | `PageHeader` "Ringkasan toko" with `FilterBar` as its action; KPIs as `StatCard` with one sub-line; **Aksi cepat kept on phone only** (owner's phone), hidden `md+` where the sidebar has the same links |
| Dasbor raw `<table>` + separate phone `<ul>` | `DataTable` with `mobile` |

Kept: every chart, top customers, hourly sales, Excel/PDF export (`ReportExporter`), manual-discount section, period
pills and custom range, outlet filter.

### 4.11 Pengeluaran `/expenses`, Promosi `/promotions`, Outlet `/outlets`

| Remove / hide | Where after |
|---|---|
| Expenses inline form toggled by a header "Input Baru / – Tutup" button; three StatCards; raw inputs with blue focus | header primary **"Catat pengeluaran"** opens a `Modal size="md"` (category tiles 4×2 at 48 px, amount, date, note, photo); "Hari ini: Rp 0 · 0 item" in the list title; `DataTable` for the day's rows with the void action |
| Promotions inline form | same modal pattern, primary "Buat promosi" (lucide `Plus`, not a text "+") |
| Outlets: three StatCards all = `outlets.length`, hard-coded "AKTIF" chip, `confirm()` on delete | count in the header; chip only when an outlet is inactive; `ConfirmModal` |

### 4.12 Persetujuan `/approvals`, Tembusan Kasir `/notices`, Alert Stok `/alerts`

| Remove / hide | Where after |
|---|---|
| Approvals' own 4-button toggle, own history cards, English "Pending", amber pill in the header slot | `SegmentedControl` (Semua / Menunggu / Disetujui / Ditolak), `DataTable` for history, count in the title; `ApprovalCard` stays for pending items; PIN banner stays (it is an action: "Atur PIN") |
| Notices: plain-text loading/empty/error | `Skeletons` / `EmptyState` / `ErrorState`; list unchanged |
| Alerts: English title/buttons, three zero StatCards, raw enum badge | `PageHeader` "Alert Stok" + primary "Periksa stok"; `StatusBadge` with `t('alerts.type.*')` |

### 4.13 Pengaturan `/settings/*`, Profil

| Remove / hide | Where after |
|---|---|
| `settings/payments` own `hidden md:block` title, `border-2` accordions, blue QRIS how-to box, own "toast" banner | `PageHeader` "Pembayaran"; one `SectionCard` per method with the status badge in its title and a collapsed "Cara pakai" fold; save button bottom-right of each card (R15) |
| `settings/business`: five cards with ~8 hint paragraphs; save buttons in three different spots; blue selection tile | `PageHeader` "Toko" (sidebar label `sidebar.settings.business` → "Toko", the page holds branding, modules, approvals, WhatsApp — the audit of 4 Dec already flagged the narrow name); cards: Tampilan toko · Jenis usaha · Persetujuan koreksi · WhatsApp · **"Lanjutan"** fold (modules, reset link); one hint line per field; save bottom-right per card; selected tile in `primary` |
| `settings/users` add/edit modals: primary-first footers, unequal widths, blue selection cards, invite box | `ModalFooter` order; role cards in `primary-soft`; one line about the invite e-mail |
| `settings/audit-logs`: English page, `text-4xl`, own pager, `Card` stats smaller than labels on phone | `PageHeader` "Audit Log", `t('audit.*')`, `DataTable serverPage` + `Pager`, stats removed (the count is in the footer) |
| `settings/subscriptions`: 14 raw buttons, two modals with broken backdrop close and 6+ helper lines | kit buttons; `Modal` + `ModalFooter`; crypto/bank/QRIS notes in a fold; grids `grid-cols-1 sm:grid-cols-3` |
| Profile: black raw buttons, blue two-paragraph PIN banner, subtitle promising "informasi akun" the page lacks | `Button`s; one sentence; subtitle "PIN persetujuan void/refund" |

### 4.14 Things that stay as they are (noise we keep on purpose)

- The top-bar **Shift** button and the attention icons with counts (approvals, notices, reminders, alerts): they are
  the cashier's and owner's inbox (R13).
- Receipt row buttons on Transaksi (Kirim WA one tap away).
- The product form's four "Jenis" tiles and the users' role cards: they decide server behaviour; a select would hide
  the explanation.
- Offline mode banners, refused-items dialog, the note editor's "belum terkirim" marks.

---

## 5. Cashier screen specifics

### 5.1 Desktop 1440×900 (the Mr Bengkel cashier PC)

Sidebar 256 px (collapsible to 72) · top bar 64 px · work area ≈ 1184×836 with the sidebar open.

**Kasir Cepat**
- Left (flex-1, ≈ 800 px): search row (48 px: search `md:flex-1`, scan icon 48, list/grid toggle), category chips
  (40 px pills), quick picks (one row), product list rows **56 px** (name + SKU/stock, price, `+` 44 px) or grid tiles
  4-up ≥ 96 px tall. Pager under the list.
- Right (fixed **22 rem ≈ 352 px**, dark panel, ratio ≈ 2.3:1, R4): title "Keranjang (n)" + "Tertahan (n)"; member row;
  cart lines 40 px with ± 32 px and name click = price override; totals; Diskon / promo as two outline rows; **Bayar
  Rp X** 56 px full width; one muted shortcut line. "Transaksi terbaru" (3) under the panel.
- Payment modal `size="lg"` (max-w-2xl): method tiles 64 px; cash step: amount field 56 px with `inputmode="numeric"`,
  quick amounts 2×4 at 48 px incl. "Uang Pas", change line, footer `Batal · Konfirmasi · Kembalian Rp X`.
- Receipt dialog: receipt preview, footer `Batal · Kirim WA · Print Struk`; Esc returns to an empty cart ("Transaksi
  baru" is the dismiss, R6 — the `Batal` name stays for the specs, its label key reads "Transaksi baru" in id.json
  only if spec 07/10/12 are updated in the same commit; otherwise the label stays "Batal". Decision: keep "Batal"
  until the specs are touched in phase 2, then rename both together).

**Nota Servis**: open-note cards 3-up, each ≥ 120 px with plate as the title, "Buka nota" 44 px; "Nota baru" primary
in the header. Editor modal `size="full"` (max-w-5xl, 92 vh): details card, items card with search 48 px and lines 48 px,
summary card with footer `Diskon · Batalkan nota · Bayar` (Bayar 56 px).

### 5.2 Tablet (768–1024 px, landscape)

- Same split as desktop with the sidebar collapsed to icons by default below `lg`; the right panel shrinks to 20 rem,
  the product grid to 3-up. Delete the 36 px tablet override so every control stays 44–48 px.
- Payment and receipt modals centred, `max-w-2xl` fits.

### 5.3 Phone (390 px)

- Kasir: search row, chips, product rows 56 px; **sticky bottom bar** (total + "Keranjang" + "Bayar", 56 px, above the
  safe area); cart drawer = full-height sheet with heading "Keranjang", lines 48 px, Bayar 56 px at the bottom.
- Nota Servis: cards 1-up; the editor opens as a full-screen sheet; the summary footer sticks to the bottom.
- Payment/receipt/shift: bottom sheets, footer buttons full width in one row (Batal left, primary right).
- The owner's phone sees the same pages plus Dasbor with "Aksi cepat".

---

## 6. Phased rollout

Rules for every phase: one commit per page or component; English code; every new string in `src/locales/en.json` and
`id.json`; no manual `useMemo`/`useCallback`; no new dependency. Gates for every phase (all through `qa-scope` on the
laptop, `qa-dev stop` before `pnpm build`):

```
qa-scope pnpm lint && qa-scope pnpm exec tsc --noEmit && qa-scope pnpm test
qa-dev start -- node_modules/.bin/next dev -p 3123
QA_EMAIL=<test owner> QA_PASSWORD=… CHROMIUM_PATH=/usr/bin/chromium qa-scope pnpm qa:contrast desk http://localhost:3123   # must print 0
… qa:contrast phone …                                                                                                   # must print 0
set -a; . e2e/.env.workshop; set +a; qa-scope pnpm test:e2e:workshop -- <specs of the phase>
qa-dev stop
```

Screenshots at 1440×900 and 390×844 of every touched page are looked at before the commit (memory rule). Each phase
gets an entry in `docs/testing/WORKSHOP_E2E_LOG.md`.

### Phase 0 — kit and tokens (no page changes)

Files: `src/app/globals.css` (token aliases; delete the 768–1024 px override block, lines ≈ 178–297; keep `.btn-mobile`
/ `.input-mobile` until phase 6), `src/components/ui/Button.tsx` (`ghost`, `size="icon"`, `loading`, `rounded-full`,
token classes), `Modal.tsx` (`description`, `size="full"`, title `text-lg`, X `aria-label={t('common.close')}`),
new `ModalFooter.tsx`, new `ConfirmModal.tsx`, new `Banner.tsx`, new `SegmentedControl.tsx` (extracted from
`PeriodPills`' pill group), `PageHeader.tsx` (visible on phone, `secondaryActions`), `SectionCard.tsx` (`collapsible`,
`defaultOpen`), `EmptyState.tsx` (`variant="filtered"`), `DataTable.tsx` (44 px rows, `tabular-nums` on right-aligned
cells), `ErrorState.tsx` (strings through `t()`), `Input.tsx` (token classes), `eslint.config.*` (a `no-restricted-syntax`
rule that warns on `\[#[0-9A-Fa-f]{3,8}\]`, `-(gray|neutral|slate|zinc|stone|blue|purple|indigo|violet|emerald|teal)-\d`,
`text-\[(9|10|11)px\]`, `dark:` inside JSX `className` literals under `src/app` and `src/components` — **warn** in
this phase). Unit tests in `src/components/ui/__tests__/` for `ModalFooter` order, `ConfirmModal`, `Button` sizes.
Risk: low (additive). Gates: lint/tsc/jest; contrast desk+phone 0 (Button colour change touches every page);
e2e: `16-shift-modal`, `12-manual-discount` (shared Modal consumers). Selectors: `Batal` still first in the DOM;
`modal-title` id kept.

### Phase 1 — shell

Files: `src/components/layout/AppLayout.tsx` (drop `ROUTE_META` title/badge/description; Kasir ⇄ Nota Servis switch;
phone icon rules; gear desktop-only), `Sidebar.tsx` (eyebrows → `text-xs`, tokens), `OfflineIndicator.tsx` (banner
mode, hidden when synced), `src/components/workshop/station/SyncStatusBar.tsx` (quiet when online + all sent),
`src/components/setup/SetupGuideContext.tsx` (auto-open once per account), `MobileScanFab.tsx` (route allow-list),
`src/locales/*.json`. Risk: medium (every page's header area moves up; the top-bar `h1` disappears — `PageHeader`
takes over in phase 0, so no page is title-less in between). Gates: contrast desk+phone 0; e2e `14-sidebar-links`,
`15-cashier-access` (`header a[href="/dashboard"]` count 0 for cashiers; `shift-button`), `07-offline`,
`09-offline-reload`, `10-pos-offline` (offline texts, `getByRole('status')`). Selectors kept: `shift-button`,
`page-tabs`, every `t('offline.*')` / `t('workshop.offline.*')` string, `role="status"` on the sync element.

### Phase 2 — cashier surfaces

Commits, in order: (a) `src/app/(app)/pos/sales/page.tsx` outlet bar + panel header + pay button + strings;
(b) same file: dark-panel controls to kit, recent list to 3, `ConfirmModal` for held carts, member/held sheets get
Esc; (c) `src/components/payment/PaymentModal.tsx`, `CashPaymentDisplay.tsx`, `PaymentMethodSelector`, `QRIS*`,
`BankTransferDisplay.tsx`, `EWalletDisplay.tsx` → shared `Modal` + `ModalFooter` + `t('payment.*')`;
(d) `src/components/print/PrintPreviewModal.tsx`, `src/components/transactions/SendReceiptModal.tsx`;
(e) `src/app/(app)/pos/notes/page.tsx`, `src/components/workshop/NewServiceNoteModal.tsx`,
`src/components/workshop/station/NoteEditor.tsx`, `OfflineCashModal.tsx`; (f) `src/components/shift/*` hints and
footer; (g) `src/components/discount/*` footers. Delete `src/app/(app)/pos/sales/page.tsx.backup-ux`.
Risk: high (the money path). Gates: full workshop suite `01`–`04`, `07`, `09`, `10`, `12`, `13`, `16`, `17`, `19`;
contrast desk+phone 0 including STATES `Buka Shift`, `Pilih member`, `Keranjang`, `Nota baru`, `Kirim WA`;
smoke checkout on the test tenant by hand after deploy (memory rule). Selectors that must not change: `quick-picks`,
`sale-member`, `member-modal`, `held-modal`, `hold-cart`, `held-list`, `note-modal`, `receipt-send-wa`, `shift-*`;
button names `/^Keranjang/`, `/Bayar/`, `/^Cash/`, `'Uang Pas'`, `/^Konfirmasi/`, `'Batal'` (receipt), `'+'`,
`t('workshop.note.pay')`, `t('workshop.newNote.check|open|openExisting')`, `t('workshop.note.cancel|cancelConfirm')`,
`t('discount.*')` buttons/labels/radios, heading `/Keranjang/`; dialog names `'Preview Struk'`,
`t('workshop.offline.payTitle')`, `t('transactions.sendReceipt.title')`; placeholders `'0'`, `t('workshop.note.searchItem')`.

### Phase 3 — owner list pages

One commit each: `transactions` (names, outline exports, `PeriodPills`, void `ConfirmModal`, row buttons `sm`),
`products` (+ `BulkImportModal.tsx` footer, labels page fold), `members` + `members/[id]` + `members/reminders`,
`warehouse/inventory`, `warehouse/movements`, `warehouse/stock`, `expenses` (modal form, `DataTable`, i18n),
`promotions`, `outlets`, `approvals`, `notices`, `alerts`. Risk: medium (forms move into modals on expenses and
promotions; the same tRPC calls). Gates: contrast desk+phone 0 incl. STATES `Tambah`, `Import Excel`, `Tambah Outlet`,
`Pelanggan baru`, `Refund`, `Tukar`; e2e `05-labels`, `06-bulk-barcodes`, `11-catalog-import`, `12` (void from the
transactions row: `{ name: 'Void' }`, `'Konfirmasi Void'`, its placeholder, `'Setuju'`, PIN `/Verifikasi & Setujui/`),
`13`, `18-service-reminders` (`reminder`, `reminder-optout`, `turnOn/turnOff`), `14`. Keep `products.labels.*` labels,
`'26 label · 2 lembar A4'` text, `products.codes.assignAll`, `'Import Excel'`, `/^Impor \d+ baris$/`,
`products.import.*` labels, `sidebar.group.customers` button name.

### Phase 4 — dashboard and reports

Files: `src/app/(app)/dashboard/page.tsx` (+ `src/components/dashboard/*`), `reports/sales`, `reports/daily`,
`reports/history`, `src/components/reports/ReportExporter*`, `src/components/charts/*` (token colours only).
Risk: low–medium (read-only pages). Gates: contrast desk+phone 0; e2e `14`, `17-manager-access` (manager reads reports
and the dashboard); unit tests for any moved formatting helper.

### Phase 5 — settings, profile, subscriptions, audit log

Files: `settings/business`, `settings/payments` (+ `src/components/settings/*`), `settings/users`, `settings/workshop`,
`settings/audit-logs`, `settings/subscriptions` (+ `UpgradeModal.tsx`), `profile`, `src/components/ui/PinConfirmModal.tsx`
(kit primary instead of `bg-green-600`; name `/Verifikasi & Setujui/` kept), `Sidebar.tsx` logout modal,
`src/components/layout/useInventoryAccess.tsx`. Risk: low–medium. Gates: contrast desk+phone 0 incl. STATE
`Tambah Pengguna`; e2e `15`, `17` (users/settings refused for cashier and manager; `shift-presets-*`), `12` (PIN dialog).

### Phase 6 — enforcement and clean-up

Turn the phase-0 lint rule to **error** for `src/app/(app)` and `src/components` (admin/* allow-listed); remove
`.btn-mobile` / `.input-mobile` / `.card-mobile` and the `text-mobile-*` classes once no file uses them; remove the
remaining `dark:` classes in touched files (the rule already errors on new ones); delete `LazyModal.tsx`,
`MetricCard.tsx`, `components/examples/*`, `components/modals/ExampleProductFormModal.tsx` if still unused; run
`pnpm test:coverage`. Gates: everything above, full workshop suite, both contrast runs 0, build on the nasaq CI.

Order of delivery for Mr Bengkel: phases 0–2 before cashier training (they change what the cashier sees every
minute), 3–5 may follow after go-live, 6 last.

---

## 7. Out of scope / not doing

| Not doing | Why |
|---|---|
| Dark mode | decided 27 Nov: light only; the app forces light. `dark:` classes are removed, not maintained |
| framer-motion phase of the 27 Nov plan | motion does not make the cashier faster and adds bundle and test surface; existing landing/dashboard motion stays, nothing new |
| Overflow "⋯ / Lainnya" menus | not in the kit; every page fits 1 primary + ≤3 secondary (R1), so no menu is needed; cashiers should not hunt |
| Redesigning Transaksi row actions into a detail drawer | would move Kirim WA / Refund two taps away and rewrite specs 12/19 and contrast STATES for no cashier gain |
| New icon set, new fonts, new UI library | lucide + Geist stay; nothing is installed |
| `admin/*` (superadmin) pages | internal; they get the lint allow-list and the shared `Modal` only when touched for another reason |
| Landing, `/help`, `/about` content | content pages; typography follows tokens when their files are touched |
| Route or name changes beyond the page titles above (`/warehouse/*`, `/reports/*` stay; `/eod` redirect stays) | spec 14 and old links depend on them |
| tRPC, database, RBAC changes | this is a presentation pass; the server already decides what each role may do |
| i18n of English admin pages | admin/* is out of scope |
| A `/dev/ui` story page (27 Nov §3) | screenshots per phase and `contrast-qa` do the job without another route to maintain |
