# Audit sidebar Laku POS (4 Des 2026)

Tujuan: sidebar tidak terlalu ramai.

**Status 4 Des 2026:** U1, U4 dan U5 live (commit 9747955). U2 dan U3 dikerjakan bersama RBAC kasir: Laporan Penjualan jadi satu menu dengan tab Ringkasan / Harian / Rincian di `/reports/*` (alamat lama dialihkan), dan Stok jadi satu menu dengan tab Level Stok / Catat Masuk & Keluar / Riwayat. U6 juga live: Promosi pindah ke grup Penjualan.

Audit di bawah ini membaca kode sebelum perubahan (`src/components/layout/Sidebar.tsx` setelah tahap 1, commit 599d0a4) dan halaman-halaman yang ditautkannya.

## 1. Isi sidebar sekarang

Contoh toko bengkel dengan modul inventori dan bengkel aktif (seperti Mr Bengkel).

| Grup | Menu | Pemilik | Kasir |
|---|---|---|---|
| — | Dasbor | ✓ | ✓ |
| Jualan | Kasir, Nota Servis | ✓ | ✓ |
| Penjualan | Transaksi, Riwayat, Pembayaran, Shift & Tutup Hari | ✓ | ✓ |
| Penjualan | Persetujuan | — (ada di top bar) | ✓ |
| Barang | Produk, Catat Stok, Inventori, Pergerakan Stok, Promosi | ✓ | ✓ |
| Pelanggan | Member | ✓ | ✓ |
| Laporan | Laporan Penjualan, Pendapatan, Pengeluaran | ✓ | ✓ |
| Pengaturan & Bantuan → Pengaturan | Outlet, Jenis Usaha, Pembayaran, Bengkel, Pengguna, Audit Log, Langganan | ✓ | — |
| Pengaturan & Bantuan → Bantuan | Profil, Bantuan, Panduan persiapan toko, Tentang, (Install Aplikasi) | ✓ | ✓ |

**Pemilik melihat 17 menu dan 5 judul grup di bagian utama, ditambah 11–12 menu di bagian bawah. Kasir melihat 18 menu di bagian utama.**

## 2. Temuan

### T1. "Pembayaran" (`/payments`) adalah halaman kosong. Prioritas tinggi.
- `src/app/(app)/payments/page.tsx` berisi 56 baris dan tidak memanggil server sama sekali.
- Angkanya ditulis mati: "QRIS Pending 0", "Transfer Pending 0", "Dikonfirmasi Hari Ini 0".
- Ada tulisan "Integrasi segera hadir", padahal konfirmasi QRIS dan transfer sudah jalan sejak 063/074 (lewat Kasir dan Transaksi).
- Pemilik bisa salah sangka: mengira tidak ada pembayaran yang menunggu, padahal ada.
- Label "Pembayaran" juga dipakai lagi di Pengaturan (`/settings/payments`), jadi ada dua menu dengan nama sama.
- Di luar sidebar, halaman ini hanya disebut di daftar rute `src/app/(app)/layout.tsx:24`.

### T2. Tiga halaman laporan penjualan berisi hal yang hampir sama
Ketiganya memanggil query `dashboard.*` yang sama dan menampilkan kartu angka yang sama.

| Halaman | Query | Isi |
|---|---|---|
| Riwayat (`/pos/history`, judul "Riwayat Penjualan") | getStats, getSalesTrend, getTopProducts, getRecentTransactions | Total Revenue, Transaksi, Item Terjual, Avg Transaksi; daftar penjualan; per produk |
| Pendapatan (`/pos/revenue`, judul "Revenue Tracking") | getStats, getSalesTrend, getRecentTransactions | Total Revenue, Rata-rata/Hari, Pertumbuhan, Transaksi; tren; transaksi terbaru |
| Laporan Penjualan (`/warehouse/reports`) | getStats, getSalesTrend, getTopProducts | Total Revenue, Rata-rata/Hari, Transaksi, Avg Item/Hari; tren; terlaris; diskon manual; ekspor |

- Daftar penjualan di Riwayat juga dobel dengan **Transaksi**, yang merupakan daftar penjualan yang asli dan tempat void, refund, tukar barang dan kirim struk.
- Riwayat ada di grup Penjualan, padahal isinya laporan.
- Dasbor menautkan ke `/pos/history` (`dashboard/page.tsx:463`). Kalau Riwayat dihapus, tautan ini harus dipindah.

### T3. Stok terpecah ke tiga menu
- **Catat Stok** (`/warehouse/stock`): mencatat barang masuk dan penyesuaian. Halaman ini sudah menampilkan riwayat terakhir dan punya tautan "Lihat semua" ke Pergerakan Stok.
- **Inventori** (`/warehouse/inventory`, "Monitor Inventori"): level stok per outlet dan stok rendah. Query-nya sama dengan Catat Stok (getInventoryList, getLowStock).
- **Pergerakan Stok** (`/warehouse/movements`): riwayat lengkap.
- Praktik umum di majoo, Moka dan Square: satu menu **Stok** (atau Inventori) dengan tab level stok, penerimaan/penyesuaian, dan riwayat.

### T4. Grup "Pelanggan" hanya berisi satu menu (Member)
Ada judul grup untuk satu baris saja, jadi judulnya hanya menambah ramai.

### T5. Bagian bawah: dua tingkat lipatan dan menu yang dobel
- "Pengaturan & Bantuan" adalah lipatan yang berisi dua lipatan lagi (Pengaturan, Bantuan). Untuk sampai ke satu menu perlu tiga klik.
- **Profil** sudah bisa dibuka dengan klik avatar atau nama di bagian atas sidebar (`Sidebar.tsx` sekitar baris 312–316), jadi menunya dobel.
- **Tentang** jarang dibuka dan bisa jadi tautan di halaman Bantuan.

### T6. Kasir melihat menu pemilik. Ini catatan untuk RBAC, bukan bagian dari perapian sidebar.
- Pendapatan terlihat karena CASHIER punya `REPORT_OUTLET_VIEW`.
- Laporan Penjualan, Inventori dan Pergerakan Stok terlihat karena syaratnya hanya modul `inventory` aktif, tanpa cek izin.
- Pengeluaran dan Promosi terlihat oleh semua orang.
- Ini masuk pekerjaan RBAC kasir yang tertunda (lihat memori `lakupos-cashier-rbac-pending`). Kalau sidebar dirapikan dulu, kasir akan otomatis melihat lebih sedikit menu.

## 3. Usulan (pilih per baris)

| # | Perubahan | Menu berkurang (pemilik) | Risiko |
|---|---|---|---|
| U1 | Hapus menu **Pembayaran** `/payments`. Rutenya dialihkan ke `/transactions` (filter menunggu pembayaran, kalau ada) | −1 | Kecil |
| U2 | Gabung **Riwayat + Pendapatan + Laporan Penjualan** jadi satu **Laporan Penjualan** dengan tab Ringkasan / Per Produk / Per Hari. Rute lama dialihkan. Tautan Dasbor diarahkan ke halaman baru | −2 | Sedang (ekspor dan diskon manual harus ikut pindah) |
| U3 | Gabung **Catat Stok + Inventori + Pergerakan Stok** jadi satu **Stok** dengan tab Level Stok / Catat Masuk & Penyesuaian / Riwayat | −2 | Sedang |
| U4 | Hapus judul grup **Pelanggan**. Member pindah ke grup Jualan (atau Penjualan) | −1 judul | Kecil |
| U5 | Bagian bawah dijadikan satu lipatan, tanpa sub-lipatan. Hapus **Profil** (sudah lewat avatar). **Tentang** dipindah ke halaman Bantuan | −2 | Kecil |
| U6 | Pindahkan **Promosi** ke grup Penjualan (promo dipakai saat menjual, bukan bagian dari barang). Opsional | 0 | Kecil |

**Hasil kalau U1–U5 diambil:** bagian utama pemilik turun dari 17 menu / 5 judul grup menjadi 12 menu / 4 judul grup:

- Dasbor
- **Jualan:** Kasir, Nota Servis, Member
- **Penjualan:** Transaksi, Shift & Tutup Hari
- **Barang:** Produk, Stok, Promosi
- **Laporan:** Laporan Penjualan, Pengeluaran
- (bawah) **Pengaturan & Bantuan:** 7 pengaturan, Bantuan, Panduan

## 4. Urutan kerja yang disarankan

1. **U1, U4, U5.** Hanya mengubah sidebar dan satu pengalihan rute. Cepat, tanpa memindah fitur.
2. **U2 dan U3.** Ini "tahap 2: halaman serupa jadi tab" yang dulu ditunda sampai RBAC kasir selesai. Dikerjakan bersama RBAC, karena tab laporan dan stok perlu dicek izinnya per tab.
3. Setiap tahap: E2E workshop, contrast QA desk + phone sampai 0, cek screenshot, baru push.

## 5. Pertanyaan untuk Fable

1. Ambil U1–U6 yang mana?
2. Untuk U2: nama halaman gabungannya "Laporan Penjualan" atau "Laporan"? Dan apakah Pengeluaran ikut jadi tab di sana?
3. Untuk U3: nama menunya "Stok" atau "Inventori"?
4. Untuk U4: Member masuk grup Jualan atau Penjualan?
5. U2 dan U3 dikerjakan sebelum RBAC kasir, atau tetap menunggu RBAC?
