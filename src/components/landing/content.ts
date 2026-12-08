// Landing page copy, plans and FAQ. Indonesian: the landing page speaks to Indonesian shop owners.
// Prices and plan contents carry over from the previous landing page.

export interface Plan {
  name: string
  price: string
  period?: string
  note: string
  features: string[]
  cta: string
  /** Sign-up link, or a WhatsApp message to the team. */
  href?: string
  waMessage?: string
  tag?: string
  highlight?: boolean
}

export const LANDING = {
  nav: {
    features: 'Fitur',
    how: 'Cara kerja',
    pricing: 'Harga',
    faq: 'Tanya jawab',
    contact: 'Kontak',
    login: 'Masuk',
    start: 'Coba gratis',
  },
  hero: {
    title: 'Kasir untuk bengkel dan toko.',
    body: 'Nota servis per plat nomor, stok sparepart, member, dan laporan omzet dalam satu aplikasi di browser. Tetap jalan saat internet putus.',
    primary: 'Coba gratis',
    secondary: 'Chat lewat WhatsApp',
    fine: 'Gratis untuk 100 transaksi per bulan, tanpa kartu kredit.',
  },
  // The sample service note in the hero: a made-up workshop, printed as the thermal printer prints it.
  receipt: {
    caption: 'Contoh nota servis dari Laku POS',
    shop: 'BENGKEL JAYA MOTOR',
    address: 'Jl. Raya Bogor No. 12',
    kind: 'NOTA SERVIS',
    number: 'NS-0412',
    date: '06/12/2026 13.15',
    plate: 'B 4127 KZT',
    vehicle: 'Matic 125 cc, 14.320 km',
    mechanic: 'Mekanik: Ujang',
    lines: [
      ['Jasa servis ringan', '35.000'],
      ['Oli mesin 0,8 L', '58.000'],
      ['Kampas rem depan', '45.000'],
      ['Busi', '22.000'],
    ],
    total: ['TOTAL', '160.000'],
    paid: [
      ['Tunai', '200.000'],
      ['Kembali', '40.000'],
    ],
    stamps: 7,
    stampsOf: 10,
    stampLabel: 'Stempel member',
    next: 'Servis berikutnya 05/02/2027 atau 16.300 km',
    thanks: 'Terima kasih',
  },
  wideImage: { src: '/landing/workshop-wide.jpg', alt: 'Mekanik bekerja di samping motor di bengkel pinggir jalan' },
  day: {
    title: 'Satu hari di bengkel, dari motor masuk sampai tutup toko.',
    items: [
      {
        time: '08.10',
        title: 'Motor masuk',
        body: 'Kasir membuka nota per plat nomor. Motor yang pernah servis langsung muncul dengan riwayatnya.',
        image: '/landing/card-nota.jpg',
        alt: 'Motor matic di atas lift servis bengkel',
      },
      {
        time: '10.40',
        title: 'Sparepart keluar',
        body: 'Scan barcode, pilih mekanik. Stok berkurang sendiri, nota tetap terbuka sampai motor selesai.',
        image: '/landing/step-02.jpg',
        alt: 'Tangan mekanik membongkar mesin motor',
      },
      {
        time: '13.15',
        title: 'Pelanggan bayar',
        body: 'Tunai atau QRIS. Struk keluar dari printer thermal dan stempel member bertambah.',
        image: '/landing/card-kasir.jpg',
        alt: 'Pelanggan membayar dengan QRIS di meja kasir',
      },
      {
        time: '21.00',
        title: 'Tutup toko',
        body: 'Hitung laci dan tutup shift. Omzet, laba kotor, dan stok menipis sudah ada di HP pemilik.',
        image: '/landing/step-03.jpg',
        alt: 'Pemilik toko melihat laporan di HP',
      },
    ],
  },
  features: {
    title: 'Yang sudah ada di dalamnya.',
    items: [
      {
        title: 'Tetap jalan saat offline',
        body: 'Internet putus, nota dan pembayaran tunai tetap jalan. Semua terkirim sendiri begitu koneksi kembali.',
      },
      {
        title: 'Barcode dan label',
        body: 'Barang tanpa barcode dapat kode toko sendiri. Label A4 siap cetak, scanner USB langsung terbaca.',
      },
      {
        title: 'Member dan pengingat servis',
        body: 'Kartu stempel dan voucher untuk pelanggan setia, pengingat servis lewat WhatsApp kasir.',
      },
      {
        title: 'Shift dan laci kasir',
        body: 'Buka shift dengan modal awal, hitung laci saat tutup. Selisihnya langsung kelihatan.',
      },
      {
        title: 'Kasir, kepala toko, pemilik',
        body: 'Kasir hanya melihat layar kasir. Setiap koreksi transaksi tercatat dan sampai ke pemilik.',
      },
      {
        title: 'Laporan untuk pemilik',
        body: 'Omzet, laba kotor, jam ramai, dan barang paling laku. Ekspor ke Excel dan PDF.',
      },
    ],
    devicesLabel: 'Bisa dipakai dengan',
    devices: ['printer thermal 58 dan 80 mm', 'scanner barcode USB', 'laci kasir', 'QRIS', 'label A4'],
    otherBusinesses: 'Juga untuk toko sparepart, cuci motor, warung, dan laundry.',
  },
  owner: {
    title: 'Pemilik melihat angkanya tanpa harus datang ke toko.',
    body: 'Dasbor yang sama dengan di toko: omzet hari ini, laba kotor, jumlah transaksi, dan penjualan per hari, dibandingkan dengan kemarin.',
    cta: 'Coba gratis',
    imageAlt: 'Dasbor Laku POS: omzet, laba kotor, transaksi, dan penjualan harian',
  },
  pricing: {
    title: 'Harga yang jelas.',
    subscription: 'Berlangganan',
    oneTime: 'Sekali bayar',
    showOnce: 'Lihat paket sekali bayar',
    showSub: 'Lihat paket berlangganan',
    body: 'Mulai gratis, naik paket kapan saja. Semua harga dalam rupiah, tanpa biaya tersembunyi.',
    footnote: 'Butuh paket khusus untuk beberapa cabang? Hubungi kami, kami siapkan penawarannya.',
    contact: 'Hubungi kami',
    sub: [
      {
        name: 'Gratis',
        price: 'Rp 0',
        note: 'Untuk mulai mencoba.',
        features: ['1 outlet, 1 kasir', 'POS dasar', '100 transaksi per bulan', 'Laporan harian'],
        cta: 'Daftar gratis',
        href: '/register',
        tag: 'Selamanya',
      },
      {
        name: 'Warung',
        price: 'Rp 99rb',
        period: '/bulan',
        note: 'Toko yang aktif setiap hari.',
        features: ['Transaksi tanpa batas', 'POS + inventori', 'Mode offline', 'Dukungan WhatsApp'],
        cta: 'Pilih paket',
        waMessage: 'Halo, saya tertarik paket Warung Laku POS (Rp 99rb/bulan).',
        tag: 'Terjangkau',
      },
      {
        name: 'Starter',
        price: 'Rp 299rb',
        period: '/bulan',
        note: 'Usaha yang mulai berkembang.',
        features: ['3 pengguna', 'Inventori lanjutan', 'Ekspor PDF & Excel', 'Backup cloud'],
        cta: 'Pilih paket',
        waMessage: 'Halo, saya tertarik paket Starter Laku POS (Rp 299rb/bulan).',
        tag: 'Berkembang',
      },
      {
        name: 'Professional',
        price: 'Rp 1,2jt',
        period: '/bulan',
        note: 'Usaha dengan beberapa outlet.',
        features: ['3 outlet, 10 pengguna', 'Audit log & API', 'Laporan kustom', 'Dukungan prioritas'],
        cta: 'Pilih paket',
        waMessage: 'Halo, saya tertarik paket Professional Laku POS (Rp 1,2jt/bulan).',
        tag: 'Populer',
        highlight: true,
      },
    ] as Plan[],
    once: [
      {
        name: 'SME',
        price: 'Rp 75jt',
        period: 'sekali bayar',
        note: 'UKM, bayar sekali.',
        features: ['1–3 outlet', 'Setup & pelatihan', 'Update 1 tahun', 'Source code (+30%)'],
        cta: 'Minta penawaran',
        waMessage: 'Halo, saya tertarik paket sekali bayar SME Laku POS (Rp 75jt).',
        tag: 'Seumur hidup',
      },
      {
        name: 'Business',
        price: 'Rp 150jt',
        period: 'sekali bayar',
        note: 'Termasuk source code.',
        features: ['5–10 outlet', 'Termasuk source code', 'Bisa self-host', 'Update 2 tahun'],
        cta: 'Minta penawaran',
        waMessage: 'Halo, saya tertarik paket sekali bayar Business Laku POS (Rp 150jt).',
        tag: 'Terlengkap',
        highlight: true,
      },
      {
        name: 'Enterprise',
        price: 'Rp 300jt',
        period: 'sekali bayar',
        note: 'Skala besar dan white-label.',
        features: ['Outlet tanpa batas', 'Fitur kustom', 'Jaminan SLA', 'Account manager & white-label'],
        cta: 'Hubungi kami',
        waMessage: 'Halo, saya tertarik paket Enterprise Laku POS (Rp 300jt).',
        tag: 'White-label',
      },
    ] as Plan[],
  },
  faq: {
    title: 'Tanya jawab.',
    items: [
      {
        q: 'Apakah benar-benar gratis?',
        a: 'Ya. Paket Gratis tidak perlu kartu kredit dan bisa dipakai selamanya, dengan batas 100 transaksi per bulan — cukup untuk usaha yang baru mulai.',
      },
      {
        q: 'Bisa dipakai untuk usaha selain bengkel?',
        a: 'Bisa. Laku POS mendukung toko/retail, kuliner, jasa (bengkel, barbershop, laundry, cuci motor), dan campuran. Perilaku stok dan harga menyesuaikan jenis usaha.',
      },
      {
        q: 'Bisa dipakai di HP?',
        a: 'Bisa. Buka di browser HP atau komputer, langsung transaksi tanpa instal aplikasi.',
      },
      {
        q: 'Bagaimana kalau internet mati?',
        a: 'Ada mode offline. Nota dan pembayaran tunai tetap jalan, lalu terkirim otomatis begitu internet kembali.',
      },
      {
        q: 'Apakah data saya aman?',
        a: 'Data setiap usaha terpisah penuh dan hanya bisa dibuka akun usaha itu. Data dicadangkan setiap hari dan tersimpan terenkripsi.',
      },
    ],
  },
  contact: {
    title: 'Mari bikin usaha Anda makin laku.',
    body: 'Pemilik bengkel, toko, atau calon mitra — ceritakan usaha Anda, kami bantu memilih paket dan menyiapkan kasirnya.',
    whatsapp: 'WhatsApp',
    tabs: ['Umum', 'Bengkel', 'Toko', 'Kemitraan'],
    name: 'Nama lengkap',
    phone: 'Nomor WhatsApp',
    business: 'Nama usaha',
    message: 'Ceritakan kebutuhan Anda',
    agree: 'Saya setuju dihubungi lewat WhatsApp',
    submit: 'Mulai percakapan',
    sending: 'Mengirim…',
    failed: 'Pesan gagal terkirim. Coba lagi atau hubungi kami lewat WhatsApp.',
    sentTitle: 'Pesan Anda sudah kami terima.',
    sentBody: 'Tim Laku POS akan menghubungi Anda lewat WhatsApp. Kalau mendesak, langsung chat kami saja.',
    sentWhatsapp: 'Chat sekarang',
    sendAnother: 'Kirim pesan lain',
  },
  footer: {
    company: 'Perusahaan',
    product: 'Produk',
    account: 'Akun',
    rights: 'Hak cipta dilindungi.',
    tagline: 'Kasir dan stok untuk bengkel dan toko di Indonesia.',
  },
}
