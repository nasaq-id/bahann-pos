import { redirect } from 'next/navigation'

// The old "Pembayaran" page only showed placeholder zeros. Transfer and QRIS payments are confirmed at the
// cashier and followed on Transaksi, so old links and bookmarks land there.
export default function PaymentsPage() {
  redirect('/transactions')
}
