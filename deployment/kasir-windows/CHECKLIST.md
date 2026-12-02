# Checklist setup PC kasir (Windows)

Untuk menyiapkan PC kasir klien lewat remote dulu, lalu di lokasi tinggal colok dan tes alat. Detail tiap file ada di
[README.md](README.md). Dipakai pertama kali untuk Mr Bengkel.

## 1. Sebelum sesi remote (tanya ke klien)

- [ ] Versi Windows (10 atau 11) dan ada akun admin.
- [ ] Aplikasi remote yang mereka pasang: AnyDesk atau RustDesk. Akses per sesi (klien yang menerima koneksi), bukan
      akses tanpa pengawasan.
- [ ] Google Chrome sudah terpasang atau belum.
- [ ] Internet di bengkel stabil (kabel atau WiFi).
- [ ] Jam buka bengkel, untuk mengatur kapan Windows boleh restart.

Siapkan di laptop kita:

- [ ] Folder `deployment/kasir-windows` terbaru (shortcut membuka `https://mrbengkel.com/pos/notes`).
- [x] Driver printer XS80 dari Drive driver resmi Iware sudah ada di `drivers/` (`Windows POS80Setup_20220415.zip`,
      sumbernya di `drivers/README.md`). Folder `drivers/` tidak ada di git: salin dari laptop ini.
- [ ] Akun kasir yang akan dipakai: akun asli kalau toko asli sudah dibuat (go-live), kalau belum pakai akun kasir
      uji coba dulu.

## 2. Saat sesi remote

Windows:

- [ ] Zona waktu **(UTC+07:00) Bangkok, Hanoi, Jakarta**, jam otomatis (Settings → Time & language → Date & time).
- [ ] Layar dan PC tidak sleep saat dicolok listrik (Settings → System → Power → Screen and sleep → **Never**).
- [ ] Windows Update: **Active hours** diisi jam buka bengkel, supaya tidak restart saat melayani pelanggan.
- [ ] Windows Update dijalankan sekarang sampai selesai, supaya tidak menumpuk di hari pertama.

Chrome dan Laku POS:

- [ ] Google Chrome terpasang dan versi terbaru.
- [ ] Salin folder `kasir-windows` ke PC (fitur transfer file AnyDesk/RustDesk), misalnya ke `Documents\kasir-windows`.
- [ ] Pasang driver printer XS80 tanpa installer berjendela (bisa lewat SSH): `printer-pos80.ps1` sebagai admin
      (berkasnya di `drivers\POS80`, lihat `drivers/README.md`). Hasilnya driver **POS80**, antrean **POS80 Kasir**
      (default, di `NUL:` sampai printer dicolok) dan tugas **LakuPOS sambung printer** yang memindahkannya ke port
      USB printer tiap login/start. Cara lama (jendela): `POS80Setup_20220415.exe`, pilih model **POS80**.
- [ ] Jalankan `setup-kasir.bat` (double-click, tidak perlu admin). Muncul shortcut **Laku POS Kasir** di desktop dan
      di Startup.
- [ ] Buka shortcut: halaman login Mr Bengkel muncul (nama dan foto bengkel).
- [ ] Login akun kasir. Tutup jendela, buka lagi: masih login.
- [ ] Cek menu kasir terbuka: Nota Servis dan Kasir.
- [ ] Restart PC: shortcut terbuka sendiri setelah login Windows.

## 3. Di lokasi

Printer dan laci:

- [ ] Colok printer XS80 (USB) dan laci ke port **DK** di belakang printer.
- [ ] Sambungkan antrean ke port USB: logout/login Windows, atau jalankan `sambung-printer.ps1` (admin/SSH). Di
      `C:\LakuPOS\printer-pos80.log` tertulis `port NUL: -> USB00x`. Kalau Windows membuat antrean lain sendiri
      untuk printer ini, hapus yang itu; **POS80 Kasir** tetap default.
- [ ] Di Printing Preferences **POS80 Kasir**: kertas **72 × 210 mm** (atau 72 × 3276 untuk gulungan, cek tidak boros
      kertas), **auto cut** setelah job, laci **open drawer before printing**.
- [ ] Print test page Windows: tercetak dan terpotong.
- [ ] Tutup jendela Laku POS, jalankan `print-settings-once.bat`, buat 1 penjualan tunai, Print Struk **lewat dialog**:
      tujuan XS80, Margins **None**, Scale **Default**. Laci terbuka, struk tercetak.
- [ ] Tutup, buka lagi lewat shortcut biasa, print 1 struk lagi: langsung tercetak tanpa dialog, tanpa tanggal/URL di
      atas atau bawah struk.

Scanner:

- [ ] Colok scanner (USB, tidak perlu driver). Di Kasir dan di Nota Servis, scan 1 barang: barang langsung masuk.

Penutup:

- [ ] Nota tes di-void (atau dibiarkan kalau masih di toko uji coba; datanya dikosongkan sebelum go-live).
- [ ] Ajari kasir: buka shift, jual, Print Struk, Kirim WA, refund/tukar, tutup shift.
- [ ] Sesi remote ditutup. Kalau klien tidak butuh lagi, aplikasi remote dihapus atau akses tanpa pengawasan dimatikan.
- [ ] Catat hasilnya di `docs/testing/WORKSHOP_E2E_LOG.md` (versi Windows, driver, hasil tiap langkah).
