import { redirect } from 'next/navigation'

// Moved under Laporan Penjualan (sidebar audit U2, 4 Dec 2026); old links and bookmarks land on its tab.
export default function MovedPage() {
  redirect('/reports/history')
}
