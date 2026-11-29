INSTRUKSI AUDIT DAN RENCANA PERBAIKAN ARSITEKTUR TRANSAKSI LAKUPOS

Saya ingin melakukan perbaikan fundamental terhadap integritas transaksi LakuPOS sebelum aplikasi digunakan di production.

PENTING: Tahap pertama hanya AUDIT dan PERENCANAAN. Jangan mengubah source code, database, migration, atau melakukan refactor sebelum saya menyetujui rencana implementasinya.

1. KONTEKS APLIKASI

LakuPOS adalah aplikasi POS berbasis web/PWA dengan arsitektur multi-tenant.

Kondisi yang diketahui:

- Backend menggunakan Supabase dan PostgreSQL.
- Database digunakan bersama oleh banyak tenant melalui pemisahan "tenant_id".
- Backend menggunakan Supabase service role pada beberapa jalur akses.
- Mendukung transaksi online dan offline.
- Offline menggunakan IndexedDB melalui Dexie.js.
- Sinkronisasi offline menggunakan outbox, retry, dan operation ID untuk idempotency.
- Memiliki modul penjualan, stok, workshop/bengkel, pembayaran, voucher, loyalty, royalty, shift kasir, dan rekap harian.
- Aplikasi masih dalam tahap development, belum production.
- Kita berencana membangun immutable transaction ledger berbasis append-only events.

Verifikasi semua informasi tersebut berdasarkan source code dan database aktual.

2. HASIL AUDIT SEBELUMNYA

Audit sebelumnya menemukan bahwa PostgreSQL mendukung ACID, tetapi keseluruhan alur penjualan LakuPOS belum atomik.

Pada "create-transaction.use-case.ts", sekitar baris 93–225, ditemukan beberapa operasi Supabase terpisah:

1. Insert transaksi.
2. Insert transaction items.
3. Pengurangan stok per produk.
4. Update/upsert daily stock.
5. Update daily sales.

Apabila operasi di tengah gagal, perubahan sebelumnya tidak otomatis di-rollback.

Contoh risiko:

- Stok dua produk sudah terpotong, tetapi produk ketiga gagal.
- Transaksi ditandai "voided" tanpa mengembalikan seluruh perubahan sebelumnya.
- Penjualan dan stok berubah, tetapi rekap harian gagal diperbarui.
- Lost update akibat pola read-modify-write stok tanpa pengamanan concurrency.

Jalur void juga dilaporkan melakukan perubahan status, pengembalian stok, pembaruan rekap, stamp, dan royalty melalui request terpisah.

Beberapa fungsi SQL untuk rekap, voucher, loyalty, dan operasi offline sudah atomik secara individual.

Verifikasi kembali seluruh temuan ini dan tampilkan bukti kode.

3. TARGET UTAMA: ACID

Pastikan alur transaksi bisnis penting menerapkan prinsip berikut.

A — Atomicity

Semua perubahan database yang merupakan satu operasi bisnis wajib berhasil bersama atau rollback bersama.

C — Consistency

Data transaksi, item, stok, pembayaran, rekap, dan ledger harus memenuhi aturan bisnis serta constraint database.

I — Isolation

Operasi bersamaan tidak boleh menyebabkan lost update, double processing, atau anomali concurrency yang merusak data.

D — Durability

Data yang sudah di-commit harus mengikuti jaminan durability PostgreSQL. Jangan menganggap transaksi bisnis berhasil sebelum commit dikonfirmasi.

4. CAKUPAN AUDIT DAN PERBAIKAN

A. Penjualan

Audit seluruh jalur penjualan reguler dan workshop.

Target:

- Transaksi, item, perubahan stok, rekap, dan ledger atomik sesuai batas operasi bisnis.
- Tidak ada transaksi tersimpan sebagian.
- Error menyebabkan rollback seluruh perubahan yang berada dalam satu transaksi database.
- Idempotency mencegah penjualan ganda.
- Respons sukses hanya setelah commit.

B. Stok dan concurrency

Audit seluruh operasi pengurangan, penambahan, pengembalian, dan penyesuaian stok.

Periksa:

- Lost update.
- Race condition.
- Stok negatif.
- Dua kasir menjual stok terakhir secara bersamaan.
- Void ketika stok berubah.
- Konsistensi stock movement dan daily stock.

Evaluasi conditional atomic UPDATE, row-level locking, dan isolation level yang sesuai.

Jangan menggunakan read-modify-write tanpa perlindungan concurrency.

C. Void dan refund

Pastikan:

- Void dan refund diproses atomik.
- Stok, rekap, loyalty, stamp, dan royalty dikoreksi secara konsisten.
- Void tidak dapat diproses dua kali.
- Refund tidak melebihi nilai yang memenuhi syarat.
- Refund sebagian dan penuh ditangani sesuai aturan bisnis.
- Dua permintaan bersamaan tidak menyebabkan double reversal.
- Semua perubahan memiliki actor, alasan, dan waktu server.

D. Pembayaran

Audit pembayaran, pelunasan, pembayaran parsial, dan perubahan status.

Target:

- Status pembayaran sesuai catatan pembayaran.
- Retry tidak menyebabkan pembayaran ganda.
- Perhitungan uang menggunakan tipe yang aman seperti integer satuan terkecil atau PostgreSQL NUMERIC.
- Ada validasi nilai pembayaran dan refund.

Jika terdapat payment gateway eksternal, gunakan idempotency, rekonsiliasi, dan compensating action yang sesuai. Jangan menganggap transaksi database dapat melakukan rollback pembayaran eksternal.

E. Rekap harian dan shift kasir

Audit:

- "daily_sales"
- "daily_stock"
- "cash_session"
- Rekap pembayaran.
- Rekap refund dan void.
- Trigger dan SQL function terkait.

Target:

- Rekap konsisten dengan transaksi sumber.
- Tidak ada lost update pada agregasi.
- Rekap dapat direkonstruksi atau direkonsiliasi.
- Tentukan sumber kebenaran dan data yang hanya berupa projection/cache.

F. Voucher, loyalty, stamp, dan royalty

Audit seluruh efek samping transaksi.

Pastikan:

- Penjualan gagal tidak meninggalkan voucher terpakai.
- Stamp atau loyalty tidak bertambah ketika penjualan gagal.
- Royalty tidak dihitung ganda.
- Reversal berjalan konsisten.
- Fungsi SQL atomik yang sudah ada dapat dipertahankan bila sesuai.

G. Offline sync dan IndexedDB

Pertahankan mekanisme offline yang sudah berjalan.

Audit:

- Penyimpanan transaksi lokal.
- Dexie transaction.
- Local outbox.
- Operation ID.
- Retry.
- Duplicate request.
- Timeout setelah server commit.
- Konflik stok offline.
- Status pending, syncing, synced, dan failed.

Target:

- Transaksi lokal dan antrean outbox disimpan atomik bila merupakan satu unit kerja.
- Server memproses operasi secara idempotent.
- Server hanya mengonfirmasi sukses setelah commit.
- Retry tidak membuat transaksi atau stok ganda.
- Transaksi offline yang ditolak server tidak hilang diam-diam.
- Ada mekanisme penyelesaian konflik dan rekonsiliasi.

Jelaskan batasan ACID antara IndexedDB dan PostgreSQL karena keduanya tidak berada dalam satu transaksi database yang sama.

H. Immutable transaction ledger

Rancang append-only ledger sebagai histori otoritatif perubahan transaksi.

Evaluasi field berikut:

- "event_id"
- "tenant_id"
- "transaction_id"
- "event_type"
- "operation_id"
- "actor_id"
- "occurred_at"
- "schema_version"
- Snapshot transaksi lengkap
- Detail perubahan
- Alasan perubahan
- Metadata relevan

Pertimbangkan event:

- "SALE_CREATED"
- "PAYMENT_COMPLETED"
- "SALE_VOIDED"
- "REFUND_ISSUED"
- Event lain sesuai kebutuhan nyata.

Snapshot harus mempertahankan item, kuantitas, harga historis, diskon, pajak, total, dan detail relevan.

Target:

- Ledger hanya menerima event baru.
- Event lama tidak diubah atau dihapus oleh role aplikasi.
- Ledger ditulis atomik bersama perubahan bisnis.
- Histori dapat ditampilkan sebagai timeline.
- Ada kontrol akses database, versioning, dan audit.
- Tidak menyimpan data sensitif yang tidak diperlukan.

Evaluasi hash chain sebagai opsi tamper-evidence, bukan pengganti kontrol akses.

Pertahankan "transactions" sebagai current-state projection bila sesuai dan tentukan sumber kebenaran secara eksplisit.

I. Keamanan multi-tenant

Audit:

- Validasi tenant dari identitas terverifikasi.
- Authorization setiap operasi.
- Penggunaan Supabase service role.
- RLS dan RPC.
- Ownership transaksi.
- Akses ledger.
- Endpoint admin/reset/testing.

Target:

- Tidak ada akses lintas tenant.
- "tenant_id" dari frontend tidak dipercaya tanpa verifikasi.
- Role aplikasi tidak dapat UPDATE/DELETE ledger.
- Endpoint reset testing tidak dapat digunakan di production.

J. Database constraints

Audit dan rekomendasikan:

- Primary key.
- Foreign key.
- Unique constraint.
- Check constraint.
- Validasi status transition.
- Validasi quantity.
- Validasi nilai uang.
- Batas refund.
- Unique idempotency key dalam scope yang tepat.
- Integritas relasi antar-tenant.

Jangan hanya mengandalkan validasi frontend.

K. Observability dan reconciliation

Rancang:

- Logging kegagalan transaksi.
- Correlation ID dan operation ID.
- Monitoring pending sync.
- Deteksi selisih stok.
- Deteksi selisih rekap.
- Audit aktivitas sensitif.
- Prosedur recovery dan reconciliation.

Jangan mencatat kredensial atau data sensitif secara berlebihan.

5. STRATEGI IMPLEMENTASI

Evaluasi penggunaan PostgreSQL function/RPC untuk membungkus perubahan database dalam satu transaksi atomik.

Tentukan:

- Batas transaksi per operasi bisnis.
- Strategi row locking.
- Urutan locking untuk mengurangi deadlock.
- Isolation level.
- Retry untuk deadlock atau serialization failure.
- Idempotency.
- Error handling.
- Commit dan rollback.
- Transactional outbox untuk efek eksternal bila diperlukan.

Jangan membuat transaksi database panjang yang menunggu request jaringan eksternal.

6. PENGUJIAN WAJIB

Rancang skenario pengujian:

1. Gagal insert transaksi.
2. Gagal insert item.
3. Gagal memotong stok produk ketiga dari lima.
4. Gagal memperbarui rekap.
5. Gagal menulis ledger.
6. Dua penjualan bersamaan pada stok terakhir.
7. Dua void bersamaan.
8. Void berulang.
9. Refund berulang.
10. Refund melebihi batas.
11. Retry setelah timeout.
12. Commit berhasil tetapi respons server hilang.
13. Offline sync mengirim operation ID sama berkali-kali.
14. Konflik stok offline.
15. Akses lintas tenant.
16. Gagal memproses voucher/loyalty/royalty.
17. Deadlock dan retry.
18. Rekonsiliasi stok, transaksi, rekap, dan ledger.

Setiap tes harus memeriksa keadaan database akhir, bukan hanya HTTP response.

7. ROADMAP IMPLEMENTASI

Buat roadmap bertahap:

Tahap 1 — Audit dan desain arsitektur

Petakan seluruh jalur transaksi, dependency, masalah ACID, dan risiko.

Tahap 2 — Atomicity penjualan dan keamanan stok

Perbaiki penjualan, stok, concurrency, constraint, dan idempotency.

Tahap 3 — Void, refund, pembayaran, dan efek samping

Perbaiki seluruh jalur reversal dan perubahan finansial.

Tahap 4 — Immutable ledger

Bangun append-only ledger dan integrasikan secara atomik dengan transaksi bisnis.

Tahap 5 — Offline sync dan reconciliation

Validasi retry, konflik offline, dan konsistensi data.

Tahap 6 — Hardening dan testing

Lakukan failure injection, concurrency testing, security testing, dan regression testing.

Sesuaikan urutan berdasarkan dependency teknis. Jika ledger harus disiapkan lebih awal agar semua transaksi baru langsung tercatat, jelaskan alasannya.

8. BACKLOG TERPISAH

Catat dua pekerjaan berikut, tetapi jangan jadikan prioritas utama sebelum integritas transaksi selesai:

1. Migrasi cache katalog produk dari localStorage ke IndexedDB/Dexie.
2. Indikator pending sync, failed sync, dan last-seen device pada dashboard owner.

Server tidak dapat mengetahui transaksi yang masih tersimpan sepenuhnya di perangkat offline dan belum pernah dikirim.

9. OUTPUT AUDIT YANG WAJIB DIBERIKAN

Sebelum mengubah kode, tampilkan:

1. Executive summary: kondisi integritas transaksi LakuPOS saat ini.
2. ACID gap analysis: status A, C, I, D untuk setiap alur bisnis.
3. Peta dependency: file, function, RPC, tabel, dan proses terkait.
4. Daftar temuan: severity, dampak, bukti kode, dan skenario kegagalan.
5. Desain arsitektur target: batas transaksi, ledger, idempotency, concurrency, dan offline sync.
6. Rencana database migration: tabel, constraint, SQL function, permission, dan strategi rollback migration.
7. Rencana implementasi bertahap: perubahan per modul dan urutan pengerjaan.
8. Risiko regresi: dampak terhadap POS, workshop, offline, voucher, loyalty, royalty, dan dashboard.
9. Test plan: unit, integration, concurrency, failure injection, dan security.
10. Acceptance criteria: kondisi terukur yang harus dipenuhi sebelum dinyatakan selesai.
11. Estimasi kompleksitas: tingkat kesulitan dan dependency setiap tahap.
12. Pertanyaan atau keputusan arsitektur: hal yang perlu persetujuan saya sebelum implementasi.

Untuk setiap temuan, sertakan path file dan nomor baris yang benar-benar sudah diverifikasi. Bedakan fakta hasil pemeriksaan kode, risiko yang disimpulkan, dan masalah yang sudah dibuktikan melalui pengujian.

10. ATURAN PENGERJAAN

- Jangan langsung melakukan refactor besar.
- Jangan menghapus fitur yang sudah berjalan.
- Jangan merusak mekanisme offline.
- Jangan mengubah perilaku bisnis tanpa persetujuan.
- Jangan membuat migrasi yang menghapus data secara diam-diam.
- Jangan menganggap penggunaan PostgreSQL otomatis membuat keseluruhan proses bisnis atomik.
- Jangan menganggap immutable ledger menggantikan ACID.
- Jangan mengklaim seluruh sistem aman hanya berdasarkan code review.
- Utamakan penggunaan kemampuan native PostgreSQL yang sudah tersedia.
- Buat desain yang sederhana, dapat diuji, dan mudah dipelihara.
- Pertahankan isolasi antar-tenant.
- Pastikan seluruh perubahan memiliki pengujian regresi.

HASIL AKHIR YANG DIINGINKAN

LakuPOS harus memiliki transaksi penjualan yang atomik, stok yang aman dari lost update, void/refund yang tidak terproses ganda, rekap yang dapat direkonsiliasi, sinkronisasi offline yang idempotent, serta histori append-only yang terlindungi.

Untuk sekarang, berhenti setelah menghasilkan laporan audit dan rencana implementasi. Tunggu persetujuan saya sebelum mengubah apa pun.
