# WhatsApp messages

Laku POS sends two kinds of WhatsApp messages from one WhatsApp Business number (the platform's, for every store):

- **To the owner:** every void, refund and exchange a cashier does: sale number, amount, cashier, outlet, time, reason,
  and whether it ran without a PIN or who approved it. Up to 3 numbers per store.
- **To the customer:** a paid sale's receipt as text (not an image), for sales recorded to a customer or member with a
  phone number. A receipt can also be sent by hand to any number: from the receipt shown after payment (Kasir and
  Nota Servis, **Kirim WA** next to Print; disabled for a sale taken offline until it syncs) or later from Transaksi →
  **Kirim WA**. When the sale's customer has no number, the one typed is kept on them (`whatsapp.saveCustomerPhone`,
  never replacing a number), for the next receipt and the service reminders.

Each store switches these on in Pengaturan → Jenis Usaha → **Notifikasi WhatsApp** (owner or admin).

## How it works

| Piece | Where |
|---|---|
| Settings and queue | Migration `073_whatsapp_notifications.sql`: `tenants.wa_owner_numbers`, `wa_notify_corrections`, `wa_send_receipts`; table `whatsapp_outbox` |
| Queueing | A deferred trigger on `transaction_events` adds rows when the void, refund, exchange or payment commits. Nothing is queued for something that rolled back, and a problem in the trigger never fails the sale |
| Sending | `src/server/lib/whatsapp.ts`. Runs right after each mutation (tRPC middleware with `after()`), from the daily cron `/api/cron/whatsapp`, and when the owner sends a test or a receipt by hand |
| Retries | 1, 5, 30 minutes, then 2 hours; given up after 5 tries, when Meta refuses for good (bad number, missing template), or after 3 days |
| Wording | `src/lib/business/whatsappText.ts` (template variables, the plain receipt) |

Until the WhatsApp Business number is connected, messages wait in the queue (up to 3 days), the settings card says
"WhatsApp belum tersambung", and **Kirim WA** opens the cashier's own WhatsApp with the receipt typed in (wa.me link).

## Connecting the WhatsApp Business number (done once, by the platform owner)

1. Create a Meta Business account (business.facebook.com) and an app of type **Business** at developers.facebook.com,
   then add the **WhatsApp** product.
2. Add a phone number that is not used in the WhatsApp or WhatsApp Business app, with display name "Laku POS".
3. Add a payment method in WhatsApp Manager (utility messages to Indonesia are charged per message).
4. Create a **System User** with the WhatsApp permissions and generate a permanent access token.
5. Submit the two templates below (category **Utility**, language **Indonesian (id)**) and wait for approval.
6. In Vercel → Project → Settings → Environment Variables (Production), add:

| Variable | Value |
|---|---|
| `WHATSAPP_ACCESS_TOKEN` | the System User token (secret) |
| `WHATSAPP_PHONE_NUMBER_ID` | the number's Phone number ID (WhatsApp Manager → API Setup) |
| `WHATSAPP_API_VERSION` | optional, default `v23.0` |
| `WHATSAPP_TEMPLATE_CORRECTION` | optional, default `lakupos_koreksi` |
| `WHATSAPP_TEMPLATE_RECEIPT` | optional, default `lakupos_nota` |
| `WHATSAPP_TEMPLATE_LANG` | optional, default `id` |
| `WHATSAPP_TEMPLATE_TEST` / `_TEST_LANG` | optional, default `hello_world` / `en_US` (Meta's sample template, for "Kirim pesan uji") |

7. Redeploy, then press **Kirim pesan uji** in the store's settings.

## Templates to submit to Meta

Variables must be filled in this order; `whatsappText.ts` produces them.

**`lakupos_koreksi`** (Utility, id)

```
Laporan kasir {{1}}: {{2}} pada nota {{3}} sebesar {{4}}. Dilakukan oleh {{5}} di {{6}}, {{7}}. Alasan: {{8}}. Rincian lengkap ada di menu Tembusan Kasir Laku POS.
```

Sample values for review: `Mr Bengkel`, `VOID`, `TRX-20261130-0012`, `Rp 150.000`, `Andi (langsung, tanpa PIN)`,
`Cabang Utama`, `30 Nov 2026 14.05 WIB`, `salah input barang`.

**`lakupos_nota`** (Utility, id)

```
Terima kasih telah berbelanja di {{1}}. Nota {{2}} tanggal {{3}} sudah lunas. Rincian: {{4}}. Total {{5}}, dibayar dengan {{6}}. Simpan pesan ini sebagai bukti pembayaran.
```

Sample values: `Mr Bengkel`, `TRX-20261130-0012`, `30 Nov 2026 14.05 WIB`,
`Oli 2x Rp 110.000; Jasa servis 1x Rp 50.000`, `Rp 160.000`, `tunai`.

If Meta changes the wording during review, keep the variables and their order, or update `whatsappText.ts`.

## Rules worth knowing

- Customers get receipts only from stores that switch it on, and only for sales recorded to them; the number comes from
  the customer record the store keeps. Sending by hand is the cashier's choice per sale.
- Template variables cannot hold new lines, so the template receipt lists items on one line, shortened after about 600
  characters ("dan N item lain"). The hand-sent receipt through the cashier's own WhatsApp has one line per item.
- Offline sales that reach the server more than 3 days late get no receipt.
