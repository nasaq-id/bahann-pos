# Audit integritas transaksi LakuPOS

Tanggal: 29 Nov 2026. Brief: `docs/ACID_AUDIT_BRIEF.md`.

**Status pengerjaan:**
- **Tahap 2b (ledger, migrasi 062):** selesai.
- **Tahap 3a (checkout atomik, migrasi 063):** selesai. F1, F2, F6, F7, dan F8 sudah diperbaiki dan diuji (log E2E entri 37–38). F4 sementara dimatikan untuk admin toko.
- **Tahap 3b (approval void/refund dan refund per item, migrasi 064):** selesai. F3 dan F5 sudah diperbaiki dan diuji, sesuai keputusan 1 dan 8 (log E2E entri 39).
- **Tahap 3c (constraint database, migrasi 065):** selesai. F9 sudah diperbaiki dan diuji (log E2E entri 40).
- **Tahap 4 (riwayat stok, stok minus offline, reset toko uji coba, migrasi 066):** selesai. F11 dan F4 sudah ditutup, sesuai keputusan 2, 6, dan 7 (log E2E entri 41).
- **Tahap 5 (offline: penjualan yang ditolak terlihat, status perangkat di dasbor, migrasi 067):** selesai. F10 dan backlog 2 sudah ditutup (log E2E entri 42).
- **Tahap 6 (rekonsiliasi terjadwal, migrasi 068):** selesai. Pengecekan malam hari dan manual dari panel superadmin; hasil pertama di produksi 0 selisih (log E2E entri 43).

Semua tahap rencana sudah selesai.
- **Temuan tambahan saat tahap 3a:**
  - `promotion_usage` tidak ada di produksi;
  - diskon promo dari klien diterima apa adanya;
  - hitungan pemakaian promo baca-lalu-tulis.

  Ketiganya sudah diperbaiki di 063.
 Kondisi kode: commit `30791d1` (sudah live), migrasi produksi sampai `061_atomic_sales.sql`.

Tahap ini hanya audit dan rencana. Tidak ada kode, migrasi, atau data yang diubah selama audit.

Label bukti di laporan ini:

- **[Kode]** dibaca langsung dari source code (path dan nomor baris sudah dicek).
- **[Skema]** dibaca dari dump skema produksi (`supabase db dump -s public`, tanpa data).
- **[Data]** hasil query read-only ke database produksi pada 29 Nov 2026.
- **[Uji]** dibuktikan dengan pengujian (rujukan entri log `docs/testing/WORKSHOP_E2E_LOG.md`).
- **[Dugaan]** risiko yang disimpulkan dari kode, belum dibuktikan dengan uji.

---

## 1. Executive summary

**Sudah atomik sejak commit `30791d1` (migrasi 061, [Uji] entri 36):**

- Inti penjualan (transaksi + item + stok + rekap harian), pelunasan transaksi pending, void, dan stok masuk/keluar gudang.
- Stok dikunci per produk per outlet. 80 penjualan bersamaan menghasilkan angka yang tepat, tanpa deadlock.

**Bagian brief yang sudah tidak berlaku:**

- Brief bagian 2 menggambarkan kode sebelum commit itu.
- File `create-transaction.use-case.ts` tidak ada. Yang ada `src/use-cases/transaction/CreateTransactionUseCase.ts`.
- Modul **royalty tidak ada** di kode maupun di migrasi [Kode].

**Yang belum atomik.** Satu checkout masih terdiri dari beberapa langkah database terpisah di sekitar inti penjualan:

- pembayaran (`payments`, `payment_confirmations`);
- tautan nota servis;
- klaim/rilis voucher;
- stempel loyalty;
- pemakaian promo;
- status approval;
- refund.

Dari situ muncul empat masalah berisiko tinggi (rincian di bagian 4):

1. **Pembayaran ganda saat checkout diulang** setelah timeout. Server memakai ulang penjualan yang sama, tetapi tetap menyisipkan baris pembayaran baru [Dugaan].
2. **Checkout nota servis yang diulang membatalkan penjualannya sendiri.** Ini bisa terjadi di sync offline bengkel [Dugaan].
3. **Persetujuan void/refund berpola cek-lalu-ubah.** Dua persetujuan bersamaan sama-sama lolos, dan refund yang disetujui setelah void mengubah status `voided` menjadi `refunded` [Dugaan].
4. **Fitur Reset data menghapus sebagian lalu berhenti diam-diam.** Akibatnya transaksi tertinggal tanpa item [Dugaan, bukti kuat dari kode dan skema].

**Kondisi data produksi saat ini bersih [Data]:**

- 0 penjualan selesai tanpa item;
- 0 pembayaran `paid` ganda;
- 0 transaksi pending basi;
- 0 selisih `daily_sales` terhadap transaksi (21 hari-produk);
- 0 baris `daily_stock` yang rumusnya rusak atau negatif (23 baris).

Ada satu ketidakkonsistenan: 14 penjualan selesai tidak punya baris di `payments`, yaitu yang masuk lewat `transactions.create` (sync offline Kasir Cepat).

**Immutable ledger belum ada.** `audit_logs` sudah append-only lewat trigger, tetapi ditulis *best-effort* di luar transaksi bisnis. Riwayat stok tidak bisa direkonstruksi, karena penjualan tidak menulis `stock_movements`.

---

## 2. ACID gap analysis per alur

Arti status: ✅ terpenuhi, ⚠️ sebagian, ❌ belum.

| Alur | A | C | I | D | Catatan |
|---|---|---|---|---|---|
| **Kasir Cepat online**: `payments.startCheckout`, metode cash/debit/kredit | ⚠️ | ⚠️ | ⚠️ | ✅ | Inti penjualan atomik di `pos_create_sale` dan `pos_finalize_sale`. Insert pembayaran, konfirmasi, dan pemakaian promo (dari klien) terpisah. Retry menambah baris pembayaran (F1) |
| **Kasir Cepat offline**: Dexie lalu `transactions.create` | ✅ server / ⚠️ klien | ⚠️ | ✅ | ✅ | Satu RPC, idempotent lewat `transaction_id`. Tidak membuat baris `payments` (F6). Promo dicatat terpisah. Setelah 5 kali gagal, penjualan berhenti dikirim (F10) |
| **Nota servis online**: `startCheckout` dengan `serviceOrderId` | ❌ | ⚠️ | ⚠️ | ✅ | Klaim voucher, transaksi pending, tautan nota, pembayaran, pelunasan, status nota, dan stempel adalah 6–7 langkah terpisah (F7). Retry membatalkan penjualan sendiri (F2) |
| **Nota servis offline**: outbox lalu `workshop.offline.push` | ⚠️ | ⚠️ | ✅ | ✅ | `claim_offline_op` mencegah pemrosesan ganda. Operasinya sendiri tidak atomik (F2, F12) |
| **QRIS/transfer**: `confirmCheckout` | ⚠️ | ⚠️ | ❌ | ✅ | Pola cek-lalu-ubah pada status pembayaran (F8). Pelunasan sendiri idempotent |
| **Void**: approval lalu `pos_void_sale` | ⚠️ | ✅ | ⚠️ | ✅ | Void atomik dan tidak dobel ([Uji] 36.6). Update status approval dan pembalikan loyalty/nota terpisah (F3) |
| **Refund**: approval lalu update `transactions` | ❌ | ❌ | ❌ | ✅ | Update tanpa syarat status. Tidak mengembalikan stok, tidak mengoreksi rekap. Refund atribusi ke shift asal (F3, F5) |
| **Gudang stok masuk/keluar**: `stock_record_movement` | ✅ | ✅ | ✅ | ✅ | [Uji] 36.7, 36.8, 36.11 |
| **Tutup shift**: `submit_shift` / `approve_shift` | ✅ | ⚠️ | ✅ | ✅ | Dihitung ulang dari `transactions` di dalam satu fungsi. Refund diatribusikan ke shift asal (F5) |
| **Reset data**: `admin.resetAllData` | ❌ | ❌ | ❌ | ✅ | Belasan delete terpisah tanpa cek error (F4) |
| **Import katalog** | ⚠️ | ✅ | ✅ | ✅ | Hanya mengisi baris stok awal untuk produk yang baru dibuat. Insert per chunk, tidak satu transaksi |

---

## 3. Peta dependency

### Jalur tulis transaksi

```
UI Kasir Cepat (src/app/(app)/pos/sales/page.tsx)
 ├─ online  → PaymentModal → payments.startCheckout → runCheckout (src/server/routers/payments.ts:114)
 │            ├─ CreateTransactionUseCase.execute (status pending) → RPC pos_create_sale          [061]
 │            ├─ payments.insert                                     (payments.ts:236)
 │            ├─ finalizePendingTransaction → RPC pos_finalize_sale   (payments.ts:271)           [061]
 │            ├─ payment_confirmations.insert                        (payments.ts:277)
 │            └─ promotions.recordUsage (dipanggil klien setelah sukses, page.tsx:542)
 └─ offline → Dexie offlineDb.transactions.add (page.tsx:505)
              → SyncManager.syncTransactions (src/lib/offline/sync-manager.ts:176)
              → transactions.create (src/server/routers/transactions.ts:260) → pos_create_sale (completed)
              → promotions.recordUsage (sync-manager.ts:190)

Nota servis (src/server/lib/workshopSale.ts)
 runCheckout + serviceOrderId:
  prepareNoteCheckout → cancelPendingNoteCheckouts (:107) → RPC claim_member_voucher (:123)
  → pos_create_sale → attachSaleToNote (payments.ts:225 → workshopSale.ts:148, UPDATE transactions + RPC link_voucher_to_sale)
  → payments.insert → pos_finalize_sale → completeWorkshopSale (:179, UPDATE service_orders + RPC loyalty_award_stamps)
 Offline: station outbox (src/lib/offline/workshop/station.ts:126) → workshop.offline.push
          (src/server/routers/workshopOffline.ts:225 claim_offline_op → op → :243 mark done)

Void/refund
 transactions.void/refund → createApprovalRequest (transactions.ts:46, INSERT transaction_approvals)
 transactionApprovals.approve (src/server/routers/transactionApprovals.ts:238–298)
   UPDATE approval → void: RPC pos_void_sale → reverseWorkshopSale (RPC loyalty_reverse_sale, UPDATE service_orders)
                  → refund: UPDATE transactions SET status='refunded' → reverseWorkshopSale

Gudang: stock.record → AdjustStockUseCase → RPC stock_record_movement                         [061]
Shift:  shifts.submit/approve → RPC submit_shift / approve_shift (SECURITY DEFINER, service_role only)
Reset:  admin.resetAllData → ResetAllDataUseCase → SupabaseAdminRepository.delete* (:60–102)
```

### Tabel

**Transaksi**

- `transactions`: status saat ini.
- `transaction_items`
- `payments`, `payment_confirmations`
- `transaction_approvals`

**Proyeksi**

- `daily_sales`
- `daily_stock`
- `shifts.cash_sales/expected_cash`: dihitung saat shift ditutup.

**Efek samping**

- `member_vouchers`, `loyalty_ledger` (sudah ada unique `loyalty_ledger_once_per_sale`)
- `service_orders`
- `promotion_usage` (lewat use case promo)
- `stock_movements`: hanya diisi gudang dan import.
- `offline_ops`
- `audit_logs`: trigger `trg_audit_logs_immutable`.

### Fungsi SQL atomik yang dipertahankan

| Fungsi | Asal migrasi |
|---|---|
| `add_daily_sale` | 056 |
| `claim_member_voucher`, `link_voucher_to_sale`, `release_member_voucher`, `loyalty_award_stamps`, `loyalty_reverse_sale` | 054 |
| `claim_offline_op` | 057 |
| `submit_shift`, `approve_shift` | — |
| `stock_apply`, `pos_*`, `stock_record_movement` | 061 |

Semua hanya bisa dipanggil `service_role`. Hak akses ini dicek di skema dan di produksi untuk fungsi 061 [Skema][Data].

---

## 4. Daftar temuan

### Ringkasan

| ID | Severity | Temuan | Bukti |
|---|---|---|---|
| F1 | High | Retry checkout menambah baris pembayaran | [Kode] [Dugaan] |
| F2 | High | Retry checkout nota servis mem-void penjualan sendiri | [Kode] [Dugaan] |
| F3 | High | Persetujuan void/refund cek-lalu-ubah; refund menimpa void | [Kode] [Dugaan] |
| F4 | High | Reset data berhenti setengah jalan tanpa memberi tahu | [Kode] [Skema] [Dugaan] |
| F5 | Medium | Refund tidak mengembalikan stok, tidak mengoreksi rekap, salah shift | [Kode] [Skema] |
| F6 | Medium | Penjualan offline Kasir Cepat tidak punya baris `payments` | [Kode] [Data] |
| F7 | Medium | Efek samping checkout di luar transaksi database | [Kode] [Dugaan] |
| F8 | Medium | `confirmCheckout` cek-lalu-ubah | [Kode] [Dugaan] |
| F9 | Medium | Constraint database kurang | [Skema] |
| F10 | Medium | Penjualan offline berhenti dikirim setelah 5 kali gagal | [Kode] |
| F11 | Medium | Riwayat stok tidak bisa direkonstruksi; ledger belum ada | [Kode] [Skema] |
| F12 | Low | Penandaan selesai operasi offline terpisah dari operasinya | [Kode] |
| F13 | Low | `audit_logs` best-effort | [Kode] |
| F14 | Low | GRANT ALL ke `anon`/`authenticated`, hanya dilindungi RLS | [Skema] |

### Rincian

**F1. Retry checkout menambah baris pembayaran** — High, [Kode] [Dugaan].

- **Bukti:**
  - `runCheckout` memanggil `execute` di `payments.ts:206`.
  - Hasil `replayed` tidak pernah dicek.
  - Baris pembayaran selalu dibuat dengan id baru di `payments.ts:232–262`, lalu konfirmasi di `:277`.
  - Tabel `payments` tidak punya unique constraint per transaksi [Skema].
- **Skenario:** kasir menekan Bayar, server sudah commit, tetapi respons hilang (timeout). PaymentModal mengulang dengan `transactionId` yang sama. Hasilnya dua baris `payments` berstatus `paid`, dua konfirmasi, dan dua audit. Stok dan rekap tetap aman karena `pos_finalize_sale` idempotent.
- **Dampak:** laporan pembayaran dan setoran bisa ganda.

**F2. Retry checkout nota servis mem-void penjualannya sendiri** — High, [Kode] [Dugaan].

- **Bukti:**
  - `prepareNoteCheckout` memanggil `cancelPendingNoteCheckouts` di `workshopSale.ts:107`. Fungsi itu mem-void semua transaksi pending milik nota (`:56–83`).
  - Sesudahnya `pos_create_sale` dengan `transaction_id` yang sama mengembalikan transaksi lama yang sudah `voided`.
  - `pos_finalize_sale` lalu menolak (`Cannot finalize transaction with status voided`).
- **Skenario:**
  1. Percobaan pertama gagal setelah penjualan pending dibuat, tetapi sebelum pelunasan, misalnya karena jaringan atau error pembayaran.
  2. Pada sync offline bengkel, operasi `note.payCash` dicoba ulang (`workshopOffline.ts:136`) dan berakhir `failed`.
  3. Hasilnya uang sudah diterima di stasiun, tetapi penjualan di server berstatus void.

**F3. Persetujuan void/refund berpola cek-lalu-ubah; refund menimpa void** — High, [Kode] [Dugaan].

- **Bukti:**
  - Status approval dibaca di `transactionApprovals.ts:238`, lalu di-update tanpa syarat `status='pending'` (`:251–262`).
  - Refund meng-update `transactions` tanpa syarat status (`:283–296`).
  - `createApprovalRequest` mencegah duplikat dengan pola cek-lalu-insert (`transactions.ts:83–110`). Tidak ada unique index untuk approval pending [Skema]. Keunikannya juga hanya per jenis aksi, jadi permintaan void dan refund bisa pending bersamaan.
- **Skenario:**
  - Dua manajer menyetujui permintaan refund yang sama secara bersamaan: keduanya berhasil, dengan audit dan pembalikan loyalty dobel.
  - Void disetujui, lalu refund disetujui: status berubah `voided` → `refunded`. Stok sudah dikembalikan oleh void, dan total shift ikut berubah karena `shift_cash_refunds` membaca status `refunded`.

**F4. Reset data berhenti setengah jalan tanpa memberi tahu** — High, [Kode] [Skema] [Dugaan].

- **Bukti:**
  - Urutan penghapusan di `ResetAllDataUseCase.ts:17–32`: audit, alert, cash session, item, transaksi, rekap, stok.
  - Setiap `delete` di `SupabaseAdminRepository.ts:60–102` tidak mengecek error.
  - FK `payments.transaction_id` dan `transaction_approvals.transaction_id` tidak punya `ON DELETE` [Skema], dan keduanya tidak ikut dihapus. Akibatnya penghapusan transaksi gagal.
  - Penghapusan `audit_logs` selalu ditolak oleh trigger.
- **Dampak:** item terhapus, transaksi tertinggal tanpa item, dan hitungan yang dilaporkan ke layar keliru, karena dihitung sebelum penghapusan.
- **Akses:** fitur ini terbuka untuk setiap admin tenant di produksi (`/settings/reset`). Fitur ini juga bertentangan dengan tujuan histori append-only.

**F5. Refund tidak mengembalikan stok, tidak mengoreksi rekap, dan dicatat di shift yang salah** — Medium, [Kode] [Skema].

- Refund hanya mengubah status dan `refund_amount`.
- Satu transaksi hanya bisa di-refund sekali, karena syaratnya status `completed` (`transactions.ts:65`). Refund sebagian yang kedua tidak mungkin.
- `shift_cash_refunds` menjumlah refund menurut `shift_id` penjualan asal. Refund sesudah shift asal ditutup tidak tercermin di laci kas shift yang sedang berjalan.
- `daily_sales` tetap menghitung penjualan yang sudah di-refund.
- Ini perilaku bisnis yang perlu diputuskan (bagian 12), bukan sekadar bug.

**F6. Penjualan offline Kasir Cepat tidak punya baris pembayaran** — Medium, [Kode] [Data].

- `transactions.create` (`transactions.ts:260`) tidak membuat baris `payments`.
- Di produksi ada 14 penjualan selesai tanpa baris `payments`.
- Sumber kebenaran pembayaran jadi ganda: `transactions.payment_method/amount_paid` lawan tabel `payments`.

**F7. Efek samping checkout di luar transaksi database** — Medium, [Kode] [Dugaan].

- Langkah-langkah yang terpisah:
  - klaim voucher (`workshopSale.ts:123`), dengan kompensasi rilis (`payments.ts:228`);
  - tautan nota (`:225`);
  - insert pembayaran `paid` sebelum pelunasan (`:236` lalu `:271`);
  - status nota dan stempel (`:286`, `workshopSale.ts:179`);
  - pemakaian promo dari klien (`page.tsx:542`, `sync-manager.ts:190`).
- **Jendela gagal:** pembayaran sudah `paid` tetapi transaksi masih `pending` kalau pelunasan gagal; penjualan selesai tanpa stempel; promo tidak tercatat. Di data saat ini: 0 pembayaran `paid` dengan transaksi `pending`.

**F8. `confirmCheckout` cek-lalu-ubah** — Medium, [Kode] [Dugaan].

- Status dibaca di `payments.ts:376`, lalu di-update tanpa syarat status (`:402–415`).
- Dua konfirmasi bersamaan menghasilkan dua baris konfirmasi dan stempel dipanggil dua kali. Stempel aman berkat unique index `loyalty_ledger_once_per_sale`.

**F9. Constraint database kurang** — Medium, [Skema].

- `transactions`: tidak ada CHECK untuk `status`, total ≥ 0, `amount_paid` ≥ 0, atau `refund_amount` ≤ `total_amount`.
- `transaction_items`: tidak ada CHECK `quantity > 0`, harga ≥ 0, atau `line_total = quantity × unit_price`.
- `payments`: tidak ada CHECK status/jumlah dan tidak ada unique per transaksi.
- `transaction_approvals`: tidak ada unique untuk approval pending per transaksi.
- **FK lintas-tenant:** semua FK satu kolom, misalnya `transaction_items.transaction_id → transactions.id` tanpa `tenant_id`. Database tidak mencegah item tenant A menunjuk transaksi tenant B. Di data saat ini: 0 kasus [Data].

**F10. Penjualan offline Kasir Cepat berhenti dikirim setelah 5 kali gagal** — Medium, [Kode].

- Lokasi: `sync-manager.ts:179`.
- Data tetap di IndexedDB, jadi tidak hilang, tetapi tidak dicoba lagi dan tidak ada layar untuk menyelesaikannya.
- Kegagalan permanen (misalnya produk dihapus) tidak dibedakan dari kegagalan sementara.

**F11. Riwayat stok tidak bisa direkonstruksi; ledger belum ada** — Medium, [Kode] [Skema].

- Penjualan dan void tidak menulis `stock_movements`.
- `daily_stock` adalah proyeksi yang bisa berubah.
- Selisih stok tidak bisa dilacak ke penyebabnya.

**F12. Penandaan selesai operasi offline terpisah dari operasinya** — Low, [Kode].

- Lokasi: `workshopOffline.ts:225–257`.
- Kalau proses mati setelah commit tetapi sebelum ditandai `done`, operasi diambil alih setelah 2 menit dan dijalankan ulang.
- Saat ini aman karena tiap operasi aman diulang, misalnya `payCash` mengecek nota sudah `paid` di `:121`. Pengecualiannya kasus F2.
- **Pembaruan 28 Des 2026:** isi stok offline (`stock.fill`, migrasi 086) ternyata tidak aman diulang: setelah diambil alih, barangnya tercatat masuk dua kali. Ditutup oleh migrasi 088: id isian dikirim ke `stock_record_movement` sebagai `reference_id`, isian dengan id yang sama mengembalikan hasil yang sudah tercatat, dan indeks unik menolak yang kedua. Penandaan `done` yang gagal kini dicatat di log, bukan diam. Operasi lain tetap aman diulang (dicek satu per satu).

**F13. `audit_logs` best-effort** — Low, [Kode].

- `audit.ts:78–120` menelan error. Ini wajar untuk audit, tetapi berarti tabel ini tidak bisa dipakai sebagai ledger.

**F14. GRANT ALL ke `anon`/`authenticated`, hanya dilindungi RLS** — Low, [Skema].

- Semua tabel transaksi memberi GRANT ALL ke `anon` dan `authenticated`, dan perlindungannya hanya RLS.
- Policy memakai `auth.uid()`, padahal aplikasi memakai JWT sendiri dan service role. Jadi RLS hanya lapisan cadangan, dan satu policy yang keliru langsung membuka akses.

### Fakta yang sudah benar

- **Tenant dari sesi:** `tenantId` diambil dari sesi terverifikasi (`ctx.session.tenantId`), bukan dari klien. Akses outlet dicek lewat `assertOutletAccessible`.
- **Fungsi `SECURITY DEFINER`:** semuanya `REVOKE FROM PUBLIC` dan hanya `service_role` [Skema][Data].
- **Endpoint testing:** tidak ditemukan endpoint testing selain Reset (F4).
- **Stasiun bengkel offline:** satu operasi adalah satu baris outbox (`station.ts:126`), jadi atomik di sisi IndexedDB.

---

## 5. Desain arsitektur target

1. **Satu operasi bisnis = satu fungsi PostgreSQL = satu transaksi database.**

   App (TypeScript) tetap menghitung harga, diskon, dan izin, karena aturan itu sudah teruji. Hasil hitungannya dikirim ke satu RPC yang menulis semuanya. Tidak ada request jaringan eksternal di dalam transaksi.

   | RPC | Isi |
   |---|---|
   | `pos_checkout` | Penjualan, item, pembayaran, konfirmasi, pelunasan, tautan nota, voucher, status nota, stempel, pemakaian promo, dan event ledger. Cash/debit/kredit selesai seketika; QRIS/transfer berhenti di `pending` |
   | `pos_confirm_payment` | `UPDATE payments … WHERE status='pending' RETURNING`, lalu pelunasan, efek samping, dan event ledger |
   | `pos_decide_approval` | `UPDATE transaction_approvals … WHERE status='pending' RETURNING`, lalu void atau refund dengan syarat status transaksi, pembalikan loyalty/nota, dan event ledger |
   | `pos_request_approval` | Insert dengan unique index parsial: satu approval pending per transaksi |

2. **Idempotency.**
   - Kunci operasi = `transaction_id` (nomor struk dari perangkat, sudah unik per tenant) plus `operation_id` untuk aksi lanjutan.
   - Replay mengembalikan hasil yang tersimpan, termasuk `payment_id` lama, dan tidak menulis apa pun lagi.
   - Ini memperbaiki F1 dan F2. `cancelPendingNoteCheckouts` tidak lagi menyentuh transaksi milik `transaction_id` yang sedang diproses.

3. **Concurrency.**
   - Tetap READ COMMITTED dengan kunci eksplisit; SERIALIZABLE tidak perlu.
   - Urutan kunci: baris transaksi (`FOR UPDATE`), lalu produk menurut id (advisory lock `stock_apply`, sudah ada).
   - Status yang berubah selalu pakai `UPDATE … WHERE status = <yang diharapkan>`.
   - Repository mengulang sekali-dua kali untuk SQLSTATE `40P01` (deadlock) dan `40001` (serialization failure).

4. **Ledger append-only `transaction_events`.**
   - Kolom:
     - `event_id` uuid (PK), `tenant_id`, `transaction_id`;
     - `seq`: urutan per transaksi, unique `(transaction_id, seq)`;
     - `event_type`, `operation_id`: unique per `(tenant_id, event_type, operation_id)`;
     - `actor_id`, `occurred_at` (waktu perangkat untuk offline), `recorded_at` (`now()` server), `schema_version`;
     - `snapshot` jsonb: item, kuantitas, harga, harga normal, alasan diskon, pajak, total, metode bayar;
     - `changes` jsonb, `reason`, `metadata`.
   - Event: `SALE_CREATED`, `PAYMENT_RECORDED`, `PAYMENT_CONFIRMED`, `SALE_COMPLETED`, `SALE_VOIDED`, `REFUND_ISSUED`, `APPROVAL_REQUESTED/DECIDED`, `STOCK_SHORTAGE_RECORDED` (penjualan offline yang melebihi stok).
   - Proteksi:
     - trigger menolak UPDATE/DELETE, dan berlaku juga untuk `service_role`;
     - `REVOKE UPDATE, DELETE, TRUNCATE` dari `anon`/`authenticated`/`service_role`;
     - RLS menyala tanpa policy untuk `anon`.
   - Hash chain per tenant (`prev_hash`, `hash`) opsional, sebagai tamper-evidence saja.
   - Data pribadi: snapshot cukup memuat id pelanggan/kendaraan, tanpa nama/telepon.

5. **Sumber kebenaran.**
   - Ledger = histori otoritatif.
   - `transactions` dan `transaction_items` = status saat ini, ditulis atomik bersama event-nya.
   - `daily_sales`, `daily_stock`, dan total shift = proyeksi yang bisa dibangun ulang.
   - Stok: `stock_movements` diisi untuk setiap perubahan, termasuk penjualan, void, refund, dan stok kurang offline. `daily_stock` menjadi proyeksinya.

6. **Offline.**
   - Mekanisme sekarang dipertahankan.
   - Kasir Cepat offline lewat `pos_checkout` juga, supaya ada baris pembayaran (F6).
   - Klien membedakan error permanen dari sementara: yang permanen masuk status `failed` yang terlihat, dengan tombol kirim ulang atau tandai selesai (F10). Ini sekaligus backlog 2.
   - **Batas ACID:** IndexedDB dan PostgreSQL tidak bisa satu transaksi. Jaminannya adalah *at-least-once* dari perangkat ditambah *exactly-once effect* di server lewat kunci idempotency. Transaksi yang belum pernah terkirim tidak diketahui server; untuk itu ada indikator *last-seen* per perangkat.

7. **Rekonsiliasi.** Query terjadwal (cron Vercel atau Supabase) yang melaporkan selisih ke superadmin:
   - `daily_sales` lawan transaksi;
   - `daily_stock` lawan `stock_movements`;
   - pembayaran lawan transaksi;
   - ledger lawan `transactions`.

   Contoh query sudah dipakai di audit ini (bagian 1).

---

## 6. Rencana migrasi database

Semua migrasi bersifat tambahan dan tidak menghapus data. Diuji dulu di Postgres lokal dengan skema produksi, lalu dipasang manual dan dicatat di `_migrations`.

| Migrasi | Isi | Rollback |
|---|---|---|
| 062 constraints | Langkah per constraint: cek data dulu, lalu `ADD CONSTRAINT … NOT VALID`, lalu `VALIDATE`. Isinya: CHECK status/jumlah/uang/refund; unique `payments(transaction_id) WHERE status IN ('pending','paid')` (perlu keputusan: satu pembayaran per transaksi?); unique approval pending per transaksi; FK komposit `(tenant_id, id)` untuk item, pembayaran, approval | `DROP CONSTRAINT` |
| 063 ledger | Tabel `transaction_events`, index, trigger anti-ubah, grants, RLS | `DROP TABLE` (data ledger hilang; hanya sebelum go-live) |
| 064 checkout | `pos_checkout`, `pos_confirm_payment`, `pos_request_approval`, `pos_decide_approval`; `pos_create_sale`/`finalize`/`void` menulis event | Versi fungsi sebelumnya ada di repo; `CREATE OR REPLACE` ke versi 061 |
| 065 stock ledger | `stock_apply` menulis `stock_movements` (tipe `SALE`, `VOID_RETURN`, `REFUND_RETURN`, `SHORTAGE`; CHECK `movement_type` diperluas) | Fungsi kembali ke versi 061 |
| 066 reset | Sesuai keputusan F4: hapus, nonaktifkan di produksi, atau jadikan satu fungsi transaksional yang hanya boleh sebelum penjualan pertama | Sesuai pilihan |

Urutan deploy setiap tahap: migrasi dulu (tambahan, kode lama tetap jalan), lalu kode.

---

## 7. Rencana implementasi bertahap

Urutan disesuaikan dengan brief.

**Tahap 2b, ledger (063), dikerjakan lebih dulu.** Alasannya, setiap RPC baru di tahap berikutnya langsung menulis event di transaksi yang sama, jadi tidak perlu dua kali mengubah fungsi yang sama. Tahap ini juga memasang event untuk fungsi 061 yang sudah ada.

| Tahap | Pekerjaan | Modul |
|---|---|---|
| 2b | Ledger + event untuk 061 | migrasi, repository |
| 3a | `pos_checkout` untuk Kasir Cepat online/offline dan nota servis; idempotency pembayaran; promo di server | `payments.ts`, `workshopSale.ts`, `transactions.ts`, `sync-manager.ts`, PaymentModal |
| 3b | `pos_confirm_payment`, approval atomik, refund sesuai keputusan bisnis | `payments.ts`, `transactionApprovals.ts`, `transactions.ts` |
| 3c | Constraint (062) setelah semua jalur tulis lewat RPC | migrasi |
| 4 | Stock ledger (065), Reset (066) | migrasi, admin |
| 5 | Offline: status gagal permanen, layar penyelesaian, indikator sync dan *last-seen* perangkat di dasbor owner | `sync-manager`, station, dasbor |
| 6 | Rekonsiliasi terjadwal, failure injection, uji keamanan lintas tenant, regresi | cron, tes |

---

## 8. Risiko regresi

- **POS:** respons `startCheckout` harus tetap sama bentuknya, karena PaymentModal dan struk memakainya. Retry yang sekarang menghasilkan pembayaran kedua nantinya mengembalikan pembayaran pertama.
- **Bengkel:** voucher dan stempel pindah ke dalam satu transaksi. Kalau stempel gagal, seluruh checkout gagal. Ini perubahan perilaku dari "uang sudah diterima, stempel bisa ditambah manual" (`workshopSale.ts:174`) dan perlu keputusan.
- **Offline:**
  - Kasir Cepat offline akan punya baris pembayaran.
  - Penjualan yang sekarang macet setelah 5 kali gagal akan terlihat.
  - Perangkat dengan versi lama (cache PWA) tetap memanggil endpoint lama, jadi endpoint lama harus tetap diterima selama masa transisi.
- **Laporan dan dasbor:** kalau refund mulai mengoreksi `daily_sales` atau shift, angka historis berubah; perlu dicatat di catatan rilis. Constraint baru bisa menolak data aneh yang sekarang lolos, jadi data dicek dulu.
- **Riwayat gudang:** halaman pergerakan stok akan ikut menampilkan penjualan (065), dan filter atau label perlu disesuaikan.

---

## 9. Test plan

Lingkungan uji:

- **L** = Postgres lokal dengan skema produksi, untuk failure injection dan concurrency di tingkat SQL.
- **E** = suite Playwright bengkel ditambah skrip API terhadap aplikasi lokal dan database produksi, tenant uji.
- **S** = dua tenant uji untuk keamanan.

Setiap tes memeriksa keadaan tabel akhir, bukan hanya respons.

| # | Skenario | Cara | Status saat ini |
|---|---|---|---|
| 1–2 | Gagal insert transaksi / item | L: CHECK yang dilanggar di tengah RPC | Item ✅ [Uji] 36.3 |
| 3 | Gagal potong stok produk ke-3 dari 5 | L: produk ke-3 kurang stok | ✅ untuk 2 produk (36.3); perluas ke 5 |
| 4–5 | Gagal rekap / gagal tulis ledger | L: trigger uji yang `RAISE` di `daily_sales` / `transaction_events` | Belum |
| 6 | Dua penjualan bersamaan pada stok terakhir | L: 2 sesi paralel dengan stok 1 | Pola teruji (36.8); kasus stok terakhir belum |
| 7–8 | Dua void bersamaan / void berulang | L: paralel; E | Berulang ✅ (36.6); paralel belum |
| 9–10 | Refund berulang / melebihi batas | L, E | Belum (menunggu keputusan F5) |
| 11–12 | Retry setelah timeout / commit sukses tapi respons hilang | E: putus respons di Playwright (`route.abort` setelah respons) lalu ulang | Belum: ini yang membuktikan F1/F2 |
| 13 | `operation_id` sama dikirim berkali-kali | E: spec `08-offline-push` | ✅ |
| 14 | Konflik stok offline | L/E: penjualan offline melebihi stok | ✅ (36.5) |
| 15 | Akses lintas tenant | S: id transaksi/approval/pembayaran tenant lain di setiap endpoint tulis | Sebagian (audit 25 Nov) |
| 16 | Gagal voucher/loyalty | L: voucher kedaluwarsa, stempel gagal di tengah checkout | Belum |
| 17 | Deadlock dan retry | L: keranjang A+B lawan B+A | ✅ tanpa deadlock (36.8); jalur retry belum |
| 18 | Rekonsiliasi | Query bagian 1 sebagai tes otomatis | Manual ✅ hari ini |

Tes unit tetap di Jest (`CreateTransactionUseCase.test.ts` dan lainnya). Fungsi SQL diuji dengan skrip SQL di repo (`supabase/tests/`, baru), dijalankan terhadap Postgres lokal.

---

## 10. Acceptance criteria

1. Setiap checkout, konfirmasi pembayaran, void, refund, dan stok gudang adalah satu panggilan RPC. Uji failure injection (#1–5, #16) menunjukkan 0 baris tersisa di semua tabel terkait.
2. Checkout yang diulang 3 kali dengan `transaction_id` yang sama menghasilkan tepat 1 transaksi, 1 baris pembayaran, dan 1 rangkaian event ledger (#11–13).
3. Uji paralel 2–80 sesi: stok akhir = stok awal − terjual + masuk, tepat; 0 stok negatif; 0 deadlock yang lolos ke pengguna (#6, #17).
4. Void/refund paralel dan berulang: tepat 1 pembalikan; refund > sisa yang boleh ditolak (#7–10).
5. Ledger: UPDATE/DELETE sebagai `service_role` ditolak. Setiap transaksi punya event yang urutannya lengkap, dan snapshot cukup untuk menyusun ulang struk.
6. Query rekonsiliasi `daily_sales`, `daily_stock`, pembayaran, dan ledger lawan transaksi menghasilkan 0 selisih di tenant uji setelah seluruh suite.
7. Uji lintas tenant: semua endpoint tulis menolak id milik tenant lain (#15).
8. Suite E2E bengkel, unit test, typecheck, lint, dan QA kontras lulus; semua run dicatat di log E2E.

---

## 11. Estimasi kompleksitas

| Tahap | Kesulitan | Bergantung pada |
|---|---|---|
| 2b Ledger | Sedang | Keputusan isi snapshot dan hash chain |
| 3a `pos_checkout` | Tinggi: jalur terbanyak, efek samping bengkel | 2b |
| 3b Pembayaran, approval, refund | Sedang–tinggi | 2b; keputusan refund |
| 3c Constraint | Rendah–sedang: cek data dulu | 3a, 3b |
| 4 Stock ledger, Reset | Sedang | Keputusan Reset |
| 5 Offline, dasbor | Sedang | 3a |
| 6 Hardening, rekonsiliasi | Sedang | Semua |

---

## 12. Keputusan arsitektur

Diputuskan 29 Nov 2026.

- **Nomor 2 (Reset)** diputuskan pemilik.
- **Nomor lainnya** diambil dari praktik aplikasi kasir yang sudah mapan (Square, Toast, Shopify POS, majoo), atas permintaan pemilik.

1. **Refund.**
   - **Bisa sebagian, berkali-kali,** sampai sisa nilai transaksi habis. Square tidak membatasi jumlah refund, dan sisa pembayaran bisa di-refund belakangan ([Square](https://squareup.com/help/us/en/article/6116-process-refunds)).
   - **Per item,** dengan pilihan "kembalikan stok" per item, seperti toggle *Kembalikan Stok Produk* di majoo ([majoo](https://majoo.id/panduan-pengguna/detail/152)).
   - **Dicatat pada tanggal refund,** bukan mengubah hari penjualan. Square mencatat refund di hari bisnis saat refund diproses ([Square](https://squareup.com/help/us/en/article/6116-process-refunds)). Data: tabel `transaction_refunds` dan item-nya. Laporan harian mengurangkan refund pada tanggal refund; `daily_sales` hari penjualan tidak diubah.
   - **Refund tunai keluar dari laci shift yang sedang buka.** Laporan laci Square menghitung *cash refunds* di sesi berjalan ([Square](https://square.com/help/us/en/article/5152)). `shift_cash_refunds` diubah: atribusi ke shift tempat refund dicatat.
   - Refund tetap lewat approval dengan PIN.
2. **Reset data: khusus superadmin, untuk tenant uji coba.** Setuju, dengan pagar:
   - **Hanya tenant uji coba:** satu fungsi SQL atomik yang menolak tenant tanpa tanda uji coba. Tandanya kolom baru di `tenants`, dipasang superadmin.
   - **Satu transaksi:** semua tabel terhapus bersama atau tidak sama sekali, termasuk pembayaran, approval, ledger tenant itu, dan `offline_ops`.
   - **Jejak tetap ada:** dicatat di log tingkat platform yang tidak ikut terhapus.
   - **Dicabut dari admin tenant:** menu `/settings/reset` dan `admin.resetAllData` tidak lagi bisa dipakai admin tenant.
3. **Pembayaran.**
   - **Wajib baris `payments`:** setiap penjualan punya minimal satu baris `payments`, termasuk Kasir Cepat offline.
   - **Split tender didukung di struktur data,** walau UI-nya menyusul. Satu penjualan bisa punya beberapa pembayaran dengan jumlah total = tagihan, seperti split tender di Square ([Square](https://squareup.com/help/us/en/article/5097-process-split-tender-payments-with-square)).
   - **Idempotent:** setiap pembayaran punya kunci idempotency, sehingga percobaan ulang tidak menambah baris.
4. **Stempel loyalty gagal tidak membatalkan penjualan.** Square memperlakukan poin yang terlewat sebagai hal yang dikoreksi manual, bukan alasan menolak transaksi ([Square](https://squareup.com/help/article/6470)).
   - Pemberian stempel dijalankan di dalam transaksi yang sama, dalam *savepoint*. Kalau gagal, penjualan tetap commit dan ledger mencatat `LOYALTY_PENDING` untuk diproses ulang.
   - **Voucher** lain halnya, karena ikut menentukan harga: klaim voucher di dalam transaksi checkout, dan gagal berarti checkout gagal sebelum uang diterima.
5. **Ledger.**
   - **Tanpa data pribadi:** snapshot hanya memakai id pelanggan/kendaraan, tanpa nama atau nomor telepon (minimisasi data, sesuai UU PDP).
   - **Tanpa hash chain untuk sekarang.** Indonesia tidak mewajibkannya. Regulasi seperti KassenSichV Jerman mewajibkan modul keamanan bersertifikat, bukan hash chain buatan sendiri ([KassenSichV](https://www.gesetze-im-internet.de/englisch_kassensichv/englisch_kassensichv.html)).
   - **Perlindungannya:** trigger anti-ubah, pencabutan hak UPDATE/DELETE, dan backup harian yang sudah berjalan.
6. **Penjualan muncul di riwayat stok** dengan alasan "Penjualan", "Void", atau "Refund", dan bisa difilter. Riwayat penyesuaian stok Shopify juga menampilkan alasan per perubahan ([Shopify](https://help.shopify.com/en/manual/products/inventory/managing-inventory-quantities/adjustment-history)).
7. **Penjualan offline yang sudah dibayar boleh membuat stok negatif.** Ditandai untuk owner sebagai selisih yang perlu dicek (event `STOCK_SHORTAGE`).
   - **Alasannya:** POS Square membiarkan stok minus supaya penjualan barang yang fisiknya ada tidak terhalang oleh catatan yang salah ([Square Community](https://community.squareup.com/t5/General-Discussion/Can-I-sell-an-out-of-stock-item/m-p/172039)). Memotong sampai 0 seperti sekarang justru menyembunyikan selisih.
   - **Penjualan online tetap ditolak** kalau stok kurang, seperti sekarang.
8. **Void hanya untuk hari bisnis yang sama dan selama shift penjualannya masih buka.** Setelah itu harus refund.
   - Toast dan Stripe membedakan void (sebelum tutup buku hari itu) dari refund (sesudahnya) ([Toast](https://support.toasttab.com/en/article/Understand-when-to-void-vs-refund?lang=en_US), [Stripe](https://stripe.com/resources/more/what-are-void-transactions-why-they-happen-what-they-mean-and-how-to-handle-them)).
   - Di LakuPOS, "tutup buku" = shift ditutup. Aturan ini juga menjaga hitungan laci yang sudah ditutup tidak berubah.
9. **Tukar barang (exchange), migrasi 069.** Ditambahkan 29 Nov atas persetujuan pemilik ("ikut alur exchange Square dan Shopify").
   - **Satu langkah:** barang yang kembali di-refund di nota asal (kembali ke stok atau tidak, per baris), barang pengganti jadi penjualan baru yang dibayar oleh nilai barang yang kembali, dan hanya selisihnya yang berpindah tangan. Square menghitung selisih otomatis: positif dibayar pelanggan, setara tanpa bayar, negatif dikembalikan ([Square](https://squareup.com/help/us/en/article/6350-process-a-return-or-exchange-with-square)); Shopify POS sama, sisa saldo ditagih atau di-refund ([Shopify](https://help.shopify.com/en/manual/sell-in-person/shopify-pos/order-management/exchange-item)).
   - **PIN hanya kalau uang keluar.** Selisih dibayar pelanggan atau setara langsung jalan; selisih yang dikembalikan menunggu persetujuan Pemilik/Kepala Toko seperti refund.
   - **Laci hanya menghitung uang yang benar-benar masuk/keluar** (`transactions.exchange_credit`, `transaction_refunds.cash_amount`).
   - **Nota hasil tukar tidak bisa di-void,** hanya refund. Stempel member tidak dicabut dan tidak ditambah.
   - Nota baru membawa member dan motor nota asal; riwayat servis motor menampilkan barang yang dikembalikan dan penggantinya.
10. **PIN untuk koreksi bisa dimatikan per toko, migrasi 070.** Permintaan klien (Mr Bengkel, 29 Nov): pemilik jarang di toko, jadi void, refund dan tukar barang tidak menunggu PIN.
   - Kasir langsung menjalankannya; aturan lain tetap (void hanya hari yang sama selama shift buka, refund sampai sisa nilai).
   - Semuanya tercatat di riwayat yang tidak bisa diubah, dan pemilik selalu mendapat tembusan: menu "Tembusan Kasir", angka di bar atas, panel di dasbor. Tembusan juga memuat diskon manual.
   - Bawaan tetap wajib PIN; pemilik/admin mengubahnya di Pengaturan → Jenis Usaha.

## Backlog terpisah (brief bagian 8)

1. **Cache katalog ke IndexedDB:** sudah selesai dan live di commit `8f20baf`, log E2E entri 35.
2. **Indikator pending/failed sync dan last-seen perangkat di dasbor owner:** belum, masuk tahap 5.
