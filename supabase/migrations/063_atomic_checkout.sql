-- 063_atomic_checkout.sql
--
-- A checkout used to be six or seven separate writes: cancel the note's unpaid checkouts, claim the voucher, create
-- the sale, link the note and voucher, insert the payment, complete the sale, insert the confirmation, close the
-- note, award the stamp, and (from the browser, afterwards) record the promo. A failure in between left a paid
-- payment on a pending sale, a claimed voucher, or a missing stamp; a retry after a lost response inserted a second
-- payment; and a retried note checkout voided its own sale (docs/ACID_AUDIT_REPORT.md F1, F2, F7, F8).
--
--   pos_checkout              one checkout: sale, items, note, voucher, promo, payment, and for an instant payment
--                             also completion, stock, daily sales, confirmation, note closed and stamp
--   pos_confirm_payment       a pending payment (QRIS, transfer) confirmed: payment, completion, note, stamp
--   pos_cancel_note_checkouts unpaid checkouts of a note: payments cancelled, sales voided, vouchers back
--   promo_record_usage        a promotion used by a sale, counted once and within its limit
--
-- A sale number already used returns the sale and its payment and writes nothing (idempotent retry).
-- The stamp is awarded inside a savepoint: if it fails, the sale still commits and LOYALTY_PENDING is recorded,
-- because the money was taken (decision 4).
--
-- Also creates promotion_usage, which migration 009 defined but production never had: recording a promo failed.

-- ─── promotion_usage ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.promotion_usage (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES public.tenants(id),
  promotion_id     UUID NOT NULL REFERENCES public.promotions(id),
  transaction_id   UUID NOT NULL REFERENCES public.transactions(id),
  user_id          UUID REFERENCES public.users(id),
  discount_applied NUMERIC(15,2) NOT NULL CHECK (discount_applied >= 0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT promotion_usage_once_per_sale UNIQUE (promotion_id, transaction_id)
);
CREATE INDEX IF NOT EXISTS promotion_usage_promotion ON public.promotion_usage (promotion_id, created_at DESC);
ALTER TABLE public.promotion_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.promotion_usage FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.promotion_usage TO service_role;

-- ─── Ledger event types ──────────────────────────────────────────────────────

ALTER TABLE public.transaction_events DROP CONSTRAINT IF EXISTS transaction_events_event_type_check;
ALTER TABLE public.transaction_events ADD CONSTRAINT transaction_events_event_type_check CHECK (event_type IN (
  'SALE_CREATED', 'SALE_COMPLETED', 'SALE_VOIDED', 'STOCK_SHORTAGE', 'LEGACY_SNAPSHOT',
  'PAYMENT_RECORDED', 'PAYMENT_CONFIRMED', 'LOYALTY_PENDING', 'PROMO_APPLIED'));

-- ─── Sales carry their note, customer, motor and voucher from the start ──────

CREATE OR REPLACE FUNCTION public.pos_create_sale(p_tx JSONB, p_items JSONB, p_allow_short BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  v_id UUID;
  v_tenant UUID := (p_tx->>'tenant_id')::uuid;
  v_shortages JSONB := '[]'::jsonb;
  v_created TIMESTAMPTZ;
BEGIN
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'A sale needs at least one item';
  END IF;

  INSERT INTO public.transactions (
    transaction_id, tenant_id, outlet_id, cashier_id, device_id, shift_id, status,
    subtotal, discount_amount, manual_discount, discount_reason, discount_note, tax_amount, total_amount,
    payment_method, amount_paid, change_amount, notes, created_at,
    customer_id, vehicle_id, service_order_id, voucher_id, voucher_discount
  ) VALUES (
    p_tx->>'transaction_id', v_tenant, (p_tx->>'outlet_id')::uuid, (p_tx->>'cashier_id')::uuid,
    (p_tx->>'device_id')::uuid, (p_tx->>'shift_id')::uuid, p_tx->>'status',
    (p_tx->>'subtotal')::numeric, (p_tx->>'discount_amount')::numeric, COALESCE((p_tx->>'manual_discount')::numeric, 0),
    p_tx->>'discount_reason', p_tx->>'discount_note', COALESCE((p_tx->>'tax_amount')::numeric, 0),
    (p_tx->>'total_amount')::numeric, p_tx->>'payment_method', (p_tx->>'amount_paid')::numeric,
    COALESCE((p_tx->>'change_amount')::numeric, 0), p_tx->>'notes',
    COALESCE((p_tx->>'created_at')::timestamptz, now()),
    (p_tx->>'customer_id')::uuid, (p_tx->>'vehicle_id')::uuid, (p_tx->>'service_order_id')::uuid,
    (p_tx->>'voucher_id')::uuid, COALESCE((p_tx->>'voucher_discount')::numeric, 0)
  )
  ON CONFLICT (tenant_id, transaction_id) DO NOTHING
  RETURNING id, created_at INTO v_id, v_created;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.transactions WHERE tenant_id = v_tenant AND transaction_id = p_tx->>'transaction_id';
    RETURN jsonb_build_object('id', v_id, 'replayed', true, 'shortages', '[]'::jsonb);
  END IF;

  INSERT INTO public.transaction_items (
    tenant_id, transaction_id, product_id, product_name, product_sku, quantity, unit_price, line_total,
    unit_cost, list_price, discount_reason, discount_note
  )
  SELECT v_tenant, v_id, i.product_id, i.product_name, i.product_sku, i.quantity, i.unit_price, i.line_total,
         i.unit_cost, i.list_price, i.discount_reason, i.discount_note
  FROM jsonb_to_recordset(p_items) AS i(
    product_id UUID, product_name TEXT, product_sku TEXT, quantity INTEGER, unit_price NUMERIC, line_total NUMERIC,
    unit_cost NUMERIC, list_price NUMERIC, discount_reason TEXT, discount_note TEXT
  );

  PERFORM public.ledger_append(v_id, 'SALE_CREATED', (p_tx->>'cashier_id')::uuid, v_created,
    p_tx->>'transaction_id', NULL, NULL,
    CASE WHEN p_tx->>'created_at' IS NOT NULL THEN jsonb_build_object('offline', true) END);

  IF p_tx->>'status' = 'completed' THEN
    v_shortages := public.pos_apply_sale(v_id, p_allow_short);
  END IF;

  RETURN jsonb_build_object('id', v_id, 'replayed', false, 'shortages', v_shortages);
END;
$function$;

-- ─── Promotions ──────────────────────────────────────────────────────────────

-- Counts a promotion once per sale. The limit is checked and the count raised in one statement, so two sales
-- cannot both take the last use. A sale already paid offline is counted even past the limit (p_enforce_limit
-- false): the discount was given. Returns false when this sale had already recorded it.
DROP FUNCTION IF EXISTS public.promo_record_usage(UUID, UUID, UUID, UUID, NUMERIC);
CREATE OR REPLACE FUNCTION public.promo_record_usage(
  p_tenant_id UUID, p_promotion_id UUID, p_transaction_id UUID, p_user_id UUID, p_discount NUMERIC,
  p_enforce_limit BOOLEAN DEFAULT true
)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO public.promotion_usage (tenant_id, promotion_id, transaction_id, user_id, discount_applied)
    SELECT p_tenant_id, p_promotion_id, p_transaction_id, p_user_id, p_discount
    WHERE EXISTS (SELECT 1 FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id)
    ON CONFLICT ON CONSTRAINT promotion_usage_once_per_sale DO NOTHING;
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id) THEN
      RAISE EXCEPTION 'Transaction not found';
    END IF;
    RETURN false;
  END IF;

  UPDATE public.promotions SET uses_count = COALESCE(uses_count, 0) + 1
    WHERE id = p_promotion_id AND tenant_id = p_tenant_id
      AND (NOT p_enforce_limit OR max_uses IS NULL OR COALESCE(uses_count, 0) < max_uses);
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.promotions WHERE id = p_promotion_id AND tenant_id = p_tenant_id) THEN
      RAISE EXCEPTION 'Promotion not found';
    END IF;
    RAISE EXCEPTION 'Promotion usage limit reached';
  END IF;
  RETURN true;
END;
$function$;

-- ─── Note checkouts left unpaid ──────────────────────────────────────────────

-- Cancels a note's unpaid checkouts (a closed QRIS screen, a refreshed browser): their payments are cancelled,
-- their pending sales voided (they never moved stock) and their vouchers go back to the member. p_except_number
-- keeps the checkout being retried; p_only_payment limits it to one payment. Payments are locked before sales,
-- in the same order as pos_confirm_payment.
CREATE OR REPLACE FUNCTION public.pos_cancel_note_checkouts(
  p_tenant_id UUID, p_service_order_id UUID, p_except_number TEXT, p_only_payment UUID, p_actor_id UUID
)
RETURNS INTEGER
LANGUAGE plpgsql
AS $function$
DECLARE
  v_ids UUID[];
  v_id  UUID;
BEGIN
  SELECT array_agg(t.id ORDER BY t.id) INTO v_ids
  FROM public.transactions t
  WHERE t.tenant_id = p_tenant_id AND t.service_order_id = p_service_order_id AND t.status = 'pending'
    AND (p_except_number IS NULL OR t.transaction_id <> p_except_number)
    AND (p_only_payment IS NULL OR EXISTS (
      SELECT 1 FROM public.payments p WHERE p.id = p_only_payment AND p.transaction_id = t.id AND p.status = 'pending'));
  IF v_ids IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM public.payments WHERE transaction_id = ANY (v_ids) AND status = 'pending' ORDER BY id FOR UPDATE;
  UPDATE public.payments SET status = 'cancelled', updated_at = now()
    WHERE tenant_id = p_tenant_id AND transaction_id = ANY (v_ids) AND status = 'pending';

  FOREACH v_id IN ARRAY v_ids LOOP
    UPDATE public.transactions
      SET status = 'voided', void_reason = 'Checkout nota dibatalkan sebelum dibayar', voided_by = p_actor_id, voided_at = now()
      WHERE id = v_id AND status = 'pending';
    IF FOUND THEN
      PERFORM public.ledger_append(v_id, 'SALE_VOIDED', p_actor_id, now(), 'cancel:' || v_id::text,
        jsonb_build_object('status', jsonb_build_array('pending', 'voided'), 'stockReturned', false),
        'Checkout nota dibatalkan sebelum dibayar', NULL);
    END IF;
  END LOOP;

  UPDATE public.member_vouchers SET status = 'issued', redeemed_at = NULL, redeemed_transaction_id = NULL
    WHERE tenant_id = p_tenant_id AND redeemed_transaction_id = ANY (v_ids) AND status = 'redeemed';

  RETURN array_length(v_ids, 1);
END;
$function$;

-- ─── After the money is in ───────────────────────────────────────────────────

-- Closes the sale's note as paid and awards the member's stamp. The stamp runs in a savepoint: a failure there
-- records LOYALTY_PENDING instead of undoing a paid sale.
CREATE OR REPLACE FUNCTION public.pos_after_payment(p_transaction_id UUID, p_actor_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  t public.transactions%ROWTYPE;
  v_loyalty JSONB;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;
  IF t.status <> 'completed' THEN
    RETURN NULL;
  END IF;

  IF t.service_order_id IS NOT NULL THEN
    UPDATE public.service_orders SET status = 'paid', transaction_id = t.id, closed_at = now()
      WHERE id = t.service_order_id AND tenant_id = t.tenant_id AND status = 'open';
  END IF;

  IF t.customer_id IS NULL THEN
    RETURN NULL;
  END IF;
  BEGIN
    v_loyalty := public.loyalty_award_stamps(t.id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.ledger_append(t.id, 'LOYALTY_PENDING', p_actor_id, now(), t.transaction_id,
      jsonb_build_object('error', SQLERRM), NULL, NULL);
    v_loyalty := NULL;
  END;
  RETURN v_loyalty;
END;
$function$;

-- ─── Checkout ────────────────────────────────────────────────────────────────

-- What a retried checkout gets back: the sale and its first payment, nothing written.
CREATE OR REPLACE FUNCTION public.pos_checkout_replay(p_transaction_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $function$
  SELECT jsonb_build_object('id', t.id, 'replayed', true, 'shortages', '[]'::jsonb,
    'paymentId', p.id, 'paymentStatus', p.status, 'amount', t.total_amount, 'loyalty', NULL)
  FROM public.transactions t
  LEFT JOIN LATERAL (SELECT id, status FROM public.payments WHERE transaction_id = t.id ORDER BY created_at, id LIMIT 1) p ON true
  WHERE t.id = p_transaction_id;
$function$;

-- p_tx / p_items: as pos_create_sale (status 'completed' for an instant payment, 'pending' otherwise).
-- p_payment: { instant, method_code (for the record), payment_method_id, qris_content, expired_at, customer_name,
--              customer_phone, notes }. p_note: { service_order_id, customer_id, voucher_id, voucher_code } or null.
-- p_promo: { promotion_id, discount, enforce_limit } or null.
CREATE OR REPLACE FUNCTION public.pos_checkout(
  p_tx JSONB, p_items JSONB, p_payment JSONB, p_note JSONB, p_promo JSONB, p_allow_short BOOLEAN, p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  v_tenant   UUID := (p_tx->>'tenant_id')::uuid;
  v_number   TEXT := p_tx->>'transaction_id';
  v_instant  BOOLEAN := COALESCE((p_payment->>'instant')::boolean, false);
  v_existing public.transactions%ROWTYPE;
  v_order    public.service_orders%ROWTYPE;
  v_claimed  JSONB;
  v_sale     JSONB;
  v_id       UUID;
  v_total    NUMERIC;
  v_pay      public.payments%ROWTYPE;
  v_loyalty  JSONB;
BEGIN
  -- A note is paid by one checkout at a time: its row lock comes first, so a concurrent retry waits here and then
  -- finds the sale below.
  IF p_note IS NOT NULL THEN
    SELECT * INTO v_order FROM public.service_orders
      WHERE id = (p_note->>'service_order_id')::uuid AND tenant_id = v_tenant FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SERVICE_ORDER_NOT_FOUND'; END IF;
  END IF;

  -- A retry of a checkout that already happened: return it, write nothing.
  SELECT * INTO v_existing FROM public.transactions WHERE tenant_id = v_tenant AND transaction_id = v_number;
  IF FOUND THEN
    RETURN public.pos_checkout_replay(v_existing.id);
  END IF;

  IF p_note IS NOT NULL THEN
    IF v_order.status <> 'open' THEN RAISE EXCEPTION 'SERVICE_ORDER_NOT_OPEN'; END IF;
    PERFORM public.pos_cancel_note_checkouts(v_tenant, v_order.id, v_number, NULL, p_actor_id);

    IF p_note->>'voucher_id' IS NOT NULL THEN
      v_claimed := public.claim_member_voucher(v_tenant, (p_note->>'customer_id')::uuid, p_note->>'voucher_code');
      IF (v_claimed->>'id')::uuid <> (p_note->>'voucher_id')::uuid THEN
        RAISE EXCEPTION 'VOUCHER_NOT_AVAILABLE';
      END IF;
    END IF;
  END IF;

  v_sale := public.pos_create_sale(p_tx, p_items, p_allow_short);
  v_id := (v_sale->>'id')::uuid;
  IF (v_sale->>'replayed')::boolean THEN
    -- A concurrent request with the same number committed first (the insert waited for it).
    RETURN public.pos_checkout_replay(v_id);
  END IF;
  SELECT total_amount INTO v_total FROM public.transactions WHERE id = v_id;

  IF p_note IS NOT NULL AND p_note->>'voucher_id' IS NOT NULL THEN
    PERFORM public.link_voucher_to_sale((p_note->>'voucher_id')::uuid, v_id);
  END IF;

  IF p_promo IS NOT NULL THEN
    PERFORM public.promo_record_usage(v_tenant, (p_promo->>'promotion_id')::uuid, v_id, p_actor_id,
      (p_promo->>'discount')::numeric, COALESCE((p_promo->>'enforce_limit')::boolean, true));
    PERFORM public.ledger_append(v_id, 'PROMO_APPLIED', p_actor_id, now(), v_number,
      jsonb_build_object('promotionId', p_promo->>'promotion_id', 'discount', (p_promo->>'discount')::numeric), NULL, NULL);
  END IF;

  INSERT INTO public.payments (
    tenant_id, transaction_id, payment_method_id, amount, qris_content, status, confirmed_by, confirmed_at,
    confirmation_notes, customer_name, customer_phone, expired_at
  ) VALUES (
    v_tenant, v_id, (p_payment->>'payment_method_id')::uuid, v_total, p_payment->>'qris_content',
    CASE WHEN v_instant THEN 'paid' ELSE 'pending' END,
    CASE WHEN v_instant THEN p_actor_id END, CASE WHEN v_instant THEN now() END,
    p_payment->>'notes', p_payment->>'customer_name', p_payment->>'customer_phone', (p_payment->>'expired_at')::timestamptz
  )
  RETURNING * INTO v_pay;

  PERFORM public.ledger_append(v_id, 'PAYMENT_RECORDED', p_actor_id, now(), 'payment:' || v_pay.id::text,
    jsonb_build_object('paymentId', v_pay.id, 'method', p_payment->>'method_code', 'amount', v_total, 'status', v_pay.status),
    NULL, NULL);

  IF v_instant THEN
    INSERT INTO public.payment_confirmations (tenant_id, payment_id, action, performed_by, reason, metadata)
      VALUES (v_tenant, v_pay.id, 'confirmed', p_actor_id, 'Instant checkout',
              jsonb_build_object('method', p_payment->>'method_code'));
    v_loyalty := public.pos_after_payment(v_id, p_actor_id);
  END IF;

  RETURN jsonb_build_object('id', v_id, 'replayed', false, 'shortages', v_sale->'shortages',
    'paymentId', v_pay.id, 'paymentStatus', v_pay.status, 'amount', v_total, 'loyalty', v_loyalty);
END;
$function$;

-- A pending payment confirmed (QRIS, transfer): locked first, so two confirmations cannot both go through.
CREATE OR REPLACE FUNCTION public.pos_confirm_payment(
  p_tenant_id UUID, p_payment_id UUID, p_actor_id UUID, p_proof_url TEXT, p_notes TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  v_pay public.payments%ROWTYPE;
  v_fin JSONB;
  v_loyalty JSONB;
BEGIN
  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF v_pay.status = 'paid' THEN
    RETURN jsonb_build_object('alreadyPaid', true, 'transactionId', v_pay.transaction_id, 'shortages', '[]'::jsonb, 'loyalty', NULL);
  END IF;
  IF v_pay.status = 'expired' OR (v_pay.expired_at IS NOT NULL AND v_pay.expired_at < now()) THEN
    RAISE EXCEPTION 'Payment has expired';
  END IF;
  IF v_pay.status <> 'pending' THEN RAISE EXCEPTION 'Payment is not pending'; END IF;
  IF v_pay.transaction_id IS NULL THEN RAISE EXCEPTION 'Payment is not linked to a transaction'; END IF;

  UPDATE public.payments
    SET status = 'paid', confirmed_by = p_actor_id, confirmed_at = now(), payment_proof_url = p_proof_url,
        confirmation_notes = p_notes, updated_at = now()
    WHERE id = v_pay.id;
  INSERT INTO public.payment_confirmations (tenant_id, payment_id, action, performed_by, reason, metadata)
    VALUES (p_tenant_id, v_pay.id, 'confirmed', p_actor_id, p_notes,
            CASE WHEN p_proof_url IS NOT NULL THEN jsonb_build_object('proof_url', p_proof_url) END);

  v_fin := public.pos_finalize_sale(p_tenant_id, v_pay.transaction_id, v_pay.amount, p_actor_id);
  PERFORM public.ledger_append(v_pay.transaction_id, 'PAYMENT_CONFIRMED', p_actor_id, now(), 'payment:' || v_pay.id::text,
    jsonb_build_object('paymentId', v_pay.id, 'status', jsonb_build_array('pending', 'paid')), NULL, NULL);
  v_loyalty := public.pos_after_payment(v_pay.transaction_id, p_actor_id);

  RETURN jsonb_build_object('alreadyPaid', false, 'transactionId', v_pay.transaction_id,
    'shortages', v_fin->'shortages', 'loyalty', v_loyalty);
END;
$function$;

-- ─── Permissions ─────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.pos_create_sale(JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.promo_record_usage(UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_cancel_note_checkouts(UUID, UUID, TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_after_payment(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_checkout_replay(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_checkout(JSONB, JSONB, JSONB, JSONB, JSONB, BOOLEAN, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_confirm_payment(UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_create_sale(JSONB, JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.promo_record_usage(UUID, UUID, UUID, UUID, NUMERIC, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_cancel_note_checkouts(UUID, UUID, TEXT, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_after_payment(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_checkout_replay(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_checkout(JSONB, JSONB, JSONB, JSONB, JSONB, BOOLEAN, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_confirm_payment(UUID, UUID, UUID, TEXT, TEXT) TO service_role;
