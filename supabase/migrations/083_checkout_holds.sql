-- 083_checkout_holds.sql
--
-- What three load tests (19 Dec 2026: 755 sales, three stores, three cashiers, offline counters) found in the sale
-- functions, fixed in the database so every path (quick cashier, service notes, offline sync, approvals) gets it:
--
--   1. A QRIS or transfer checkout waiting for its money did not hold its stock: the same goods could be sold for cash
--      meanwhile and the confirmation then took stock below zero. A pending checkout now takes its stock at once
--      (transactions.stock_reserved); confirming it only records the day's sales; cancelling, voiding or letting it
--      expire gives the stock back. pos_cancel_checkout cancels one from the cashier (the customer did not pay);
--      pos_expire_checkouts ends those past their expiry. Pending sales made before this migration keep the old way
--      (stock taken at confirmation).
--   2. The rupiah added to a QRIS amount (unique_code, migration 074) was picked outside any lock, so checkouts of the
--      same amount at the same moment got the same code. pos_assign_qris_code picks it under a per-store lock among
--      every QRIS payment still waiting.
--   3. An item refund on a discounted sale came out in fractions of a rupiah (Rp10.928,57): now whole rupiah.
--   4. A cash refund (or an exchange) with no open shift at the outlet was accepted and its cash belonged to no drawer:
--      now refused with REFUND_NEEDS_OPEN_SHIFT.
--   5. Confirming a paid QRIS again with another reference answered success and dropped the reference: now
--      QRIS_ALREADY_CONFIRMED:<reference>.
--   6. reconcile_tenant also reports stock below zero, QRIS amounts waiting twice and cash refunds outside a shift.
--
-- Production: supabase db query --linked -f supabase/migrations/083_checkout_holds.sql, then
-- insert into _migrations (filename) values ('083_checkout_holds.sql').

BEGIN;

ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS stock_reserved BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN public.transactions.stock_reserved IS
  'A pending sale whose stock was taken at checkout (migration 083); completing it does not take it again.';

-- Pending payments are looked up by store and status for unique codes and expiry.
CREATE INDEX IF NOT EXISTS payments_tenant_pending_idx ON public.payments (tenant_id, created_at) WHERE status = 'pending';

-- Take the stock of a pending sale now (product order, as pos_apply_sale, so two sales cannot wait on each other).
CREATE OR REPLACE FUNCTION public.pos_reserve_sale_stock(p_transaction_id UUID, p_allow_short BOOLEAN) RETURNS JSONB
    LANGUAGE plpgsql
    AS $$
DECLARE
  t   public.transactions%ROWTYPE;
  i   RECORD;
  r   RECORD;
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_shortages JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id FOR UPDATE;
  IF t.status <> 'pending' OR t.stock_reserved THEN RETURN v_shortages; END IF;

  FOR i IN
    SELECT ti.product_id, ti.product_name, ti.quantity, COALESCE(p.stock_behavior, 'TRACKED') AS stock_behavior
    FROM public.transaction_items ti
    LEFT JOIN public.products p ON p.id = ti.product_id
    WHERE ti.transaction_id = p_transaction_id AND ti.product_id IS NOT NULL
    ORDER BY ti.product_id
  LOOP
    IF i.stock_behavior = 'TRACKED' THEN
      SELECT * INTO r FROM public.stock_apply(t.tenant_id, t.outlet_id, i.product_id, v_today,
        0, i.quantity, 0, p_allow_short, false, t.cashier_id, 'sale', t.id, t.transaction_id);
      IF r.short_by > 0 THEN
        v_shortages := v_shortages || jsonb_build_object(
          'productId', i.product_id, 'productName', i.product_name, 'available', r.previous_stock, 'sold', i.quantity);
      END IF;
    END IF;
  END LOOP;

  UPDATE public.transactions SET stock_reserved = true WHERE id = p_transaction_id;
  IF jsonb_array_length(v_shortages) > 0 THEN
    PERFORM public.ledger_append(p_transaction_id, 'STOCK_SHORTAGE', NULL, now(), t.transaction_id,
      jsonb_build_object('lines', v_shortages), NULL, NULL);
  END IF;
  RETURN v_shortages;
END;
$$;

-- Give the held stock of a pending sale back (it was not paid).
CREATE OR REPLACE FUNCTION public.pos_release_sale_stock(p_transaction_id UUID, p_actor_id UUID) RETURNS VOID
    LANGUAGE plpgsql
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  i RECORD;
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id FOR UPDATE;
  IF t.status <> 'pending' OR NOT t.stock_reserved THEN RETURN; END IF;

  FOR i IN
    SELECT ti.product_id, ti.quantity, COALESCE(p.stock_behavior, 'TRACKED') AS stock_behavior
    FROM public.transaction_items ti
    LEFT JOIN public.products p ON p.id = ti.product_id
    WHERE ti.transaction_id = p_transaction_id AND ti.product_id IS NOT NULL
    ORDER BY ti.product_id
  LOOP
    IF i.stock_behavior = 'TRACKED' THEN
      PERFORM public.stock_apply(t.tenant_id, t.outlet_id, i.product_id, v_today, 0, 0, i.quantity, true, false,
        COALESCE(p_actor_id, t.cashier_id), 'void', t.id, t.transaction_id);
    END IF;
  END LOOP;

  UPDATE public.transactions SET stock_reserved = false WHERE id = p_transaction_id;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."pos_apply_sale"("p_transaction_id" "uuid", "p_allow_short" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t   public.transactions%ROWTYPE;
  i   RECORD;
  r   RECORD;
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_shortages JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;

  -- Product order, so two sales locking the same products cannot wait on each other.
  FOR i IN
    SELECT ti.product_id, ti.product_name, ti.quantity, ti.line_total,
           COALESCE(p.stock_behavior, 'TRACKED') AS stock_behavior
    FROM public.transaction_items ti
    LEFT JOIN public.products p ON p.id = ti.product_id
    WHERE ti.transaction_id = p_transaction_id AND ti.product_id IS NOT NULL
    ORDER BY ti.product_id
  LOOP
    IF i.stock_behavior = 'TRACKED' AND NOT t.stock_reserved THEN
      SELECT * INTO r FROM public.stock_apply(t.tenant_id, t.outlet_id, i.product_id, v_today,
        0, i.quantity, 0, p_allow_short, false, t.cashier_id, 'sale', t.id, t.transaction_id);
      IF r.short_by > 0 THEN
        v_shortages := v_shortages || jsonb_build_object(
          'productId', i.product_id, 'productName', i.product_name,
          'available', r.previous_stock, 'sold', i.quantity);
      END IF;
    END IF;

    -- The day the sale was made (an offline sale can arrive later).
    PERFORM public.add_daily_sale(t.tenant_id, i.product_id, t.outlet_id,
      (t.created_at AT TIME ZONE 'Asia/Jakarta')::date, i.quantity, i.line_total);
  END LOOP;

  IF jsonb_array_length(v_shortages) > 0 THEN
    PERFORM public.ledger_append(p_transaction_id, 'STOCK_SHORTAGE', NULL, now(), t.transaction_id,
      jsonb_build_object('lines', v_shortages), NULL, NULL);
  END IF;

  RETURN v_shortages;
END;
$$;


CREATE OR REPLACE FUNCTION "public"."pos_create_sale"("p_tx" "jsonb", "p_items" "jsonb", "p_allow_short" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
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
    customer_id, vehicle_id, service_order_id, voucher_id, voucher_discount, exchange_credit
  ) VALUES (
    p_tx->>'transaction_id', v_tenant, (p_tx->>'outlet_id')::uuid, (p_tx->>'cashier_id')::uuid,
    (p_tx->>'device_id')::uuid, (p_tx->>'shift_id')::uuid, p_tx->>'status',
    (p_tx->>'subtotal')::numeric, (p_tx->>'discount_amount')::numeric, COALESCE((p_tx->>'manual_discount')::numeric, 0),
    p_tx->>'discount_reason', p_tx->>'discount_note', COALESCE((p_tx->>'tax_amount')::numeric, 0),
    (p_tx->>'total_amount')::numeric, p_tx->>'payment_method', (p_tx->>'amount_paid')::numeric,
    COALESCE((p_tx->>'change_amount')::numeric, 0), p_tx->>'notes',
    COALESCE((p_tx->>'created_at')::timestamptz, now()),
    (p_tx->>'customer_id')::uuid, (p_tx->>'vehicle_id')::uuid, (p_tx->>'service_order_id')::uuid,
    (p_tx->>'voucher_id')::uuid, COALESCE((p_tx->>'voucher_discount')::numeric, 0),
    COALESCE((p_tx->>'exchange_credit')::numeric, 0)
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
  ELSIF p_tx->>'status' = 'pending' THEN
    -- Waiting for a QRIS or transfer: its stock is held now, so the goods cannot be sold twice meanwhile.
    v_shortages := public.pos_reserve_sale_stock(v_id, p_allow_short);
  END IF;

  RETURN jsonb_build_object('id', v_id, 'replayed', false, 'shortages', v_shortages);
END;
$$;


CREATE OR REPLACE FUNCTION "public"."pos_void_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_reason" "text", "p_voided_by" "uuid", "p_operation_id" "text" DEFAULT NULL::"text") RETURNS "text"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  i RECORD;
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  IF t.status = 'voided' THEN
    RETURN t.status;
  END IF;

  IF t.status = 'pending' AND t.stock_reserved THEN
    PERFORM public.pos_release_sale_stock(p_id, p_voided_by);
  END IF;

  UPDATE public.transactions
    SET status = 'voided', void_reason = p_reason, voided_by = p_voided_by, voided_at = now()
    WHERE id = p_id;

  IF t.status = 'completed' THEN
    FOR i IN
      SELECT ti.product_id, ti.quantity, ti.line_total, COALESCE(p.stock_behavior, 'TRACKED') AS stock_behavior
      FROM public.transaction_items ti
      LEFT JOIN public.products p ON p.id = ti.product_id
      WHERE ti.transaction_id = p_id AND ti.product_id IS NOT NULL
      ORDER BY ti.product_id
    LOOP
      IF i.stock_behavior = 'TRACKED' THEN
        PERFORM public.stock_apply(t.tenant_id, t.outlet_id, i.product_id, v_today, 0, 0, i.quantity, true, false,
          p_voided_by, 'void', t.id, t.transaction_id);
      END IF;
      PERFORM public.add_daily_sale(t.tenant_id, i.product_id, t.outlet_id,
        (t.created_at AT TIME ZONE 'Asia/Jakarta')::date, -i.quantity, -i.line_total);
    END LOOP;
  END IF;

  PERFORM public.ledger_append(p_id, 'SALE_VOIDED', p_voided_by, now(), COALESCE(p_operation_id, t.transaction_id),
    jsonb_build_object('status', jsonb_build_array(t.status, 'voided'), 'stockReturned', t.status = 'completed' OR t.stock_reserved),
    p_reason, NULL);

  RETURN t.status;
END;
$$;


CREATE OR REPLACE FUNCTION "public"."pos_cancel_note_checkouts"("p_tenant_id" "uuid", "p_service_order_id" "uuid", "p_except_number" "text", "p_only_payment" "uuid", "p_actor_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql"
    AS $$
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
    IF EXISTS (SELECT 1 FROM public.transactions WHERE id = v_id AND status = 'pending' AND stock_reserved) THEN
      PERFORM public.pos_release_sale_stock(v_id, p_actor_id);
    END IF;
    UPDATE public.transactions
      SET status = 'voided', void_reason = 'Checkout nota dibatalkan sebelum dibayar', voided_by = p_actor_id, voided_at = now()
      WHERE id = v_id AND status = 'pending';
    IF FOUND THEN
      PERFORM public.ledger_append(v_id, 'SALE_VOIDED', p_actor_id, now(), 'cancel:' || v_id::text,
        jsonb_build_object('status', jsonb_build_array('pending', 'voided'), 'stockReturned', true),
        'Checkout nota dibatalkan sebelum dibayar', NULL);
    END IF;
  END LOOP;

  UPDATE public.member_vouchers SET status = 'issued', redeemed_at = NULL, redeemed_transaction_id = NULL
    WHERE tenant_id = p_tenant_id AND redeemed_transaction_id = ANY (v_ids) AND status = 'redeemed';

  RETURN array_length(v_ids, 1);
END;
$$;


CREATE OR REPLACE FUNCTION "public"."pos_refund_plan"("p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_left NUMERIC;
  v_lines JSONB := '[]'::jsonb;
  v_amount NUMERIC := 0;
  l RECORD;
  v_ratio NUMERIC;
  v_all_back BOOLEAN;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;
  IF t.status NOT IN ('completed', 'refunded') THEN
    RAISE EXCEPTION 'Can only refund completed transactions';
  END IF;
  v_left := t.total_amount - COALESCE(t.refund_amount, 0);
  IF v_left <= 0 THEN
    RAISE EXCEPTION 'REFUND_NOTHING_LEFT';
  END IF;

  IF p_lines IS NULL OR jsonb_array_length(p_lines) = 0 THEN
    v_amount := COALESCE(p_amount, v_left);
    IF v_amount <= 0 OR v_amount > v_left THEN
      RAISE EXCEPTION 'REFUND_TOO_LARGE:%', v_left;
    END IF;
    RETURN jsonb_build_object('amount', v_amount, 'lines', '[]'::jsonb);
  END IF;

  v_ratio := CASE WHEN t.subtotal > 0 THEN t.total_amount / t.subtotal ELSE 0 END;
  FOR l IN
    SELECT i.id, i.product_id, i.product_name, i.quantity AS sold, i.unit_price, req.quantity, req.restock,
           COALESCE((SELECT sum(ri.quantity) FROM public.transaction_refund_items ri WHERE ri.transaction_item_id = i.id), 0) AS refunded
    FROM jsonb_to_recordset(p_lines) AS req("itemId" UUID, quantity INTEGER, restock BOOLEAN)
    JOIN public.transaction_items i ON i.id = req."itemId" AND i.transaction_id = p_transaction_id
    ORDER BY i.id
  LOOP
    IF l.quantity IS NULL OR l.quantity <= 0 OR l.quantity > l.sold - l.refunded THEN
      RAISE EXCEPTION 'REFUND_ITEM_TOO_MANY:%:%', l.product_name, l.sold - l.refunded;
    END IF;
    v_lines := v_lines || jsonb_build_object('itemId', l.id, 'productId', l.product_id, 'name', l.product_name,
      'quantity', l.quantity, 'restock', COALESCE(l.restock, true),
      'amount', round(l.unit_price * l.quantity * v_ratio));
    v_amount := v_amount + round(l.unit_price * l.quantity * v_ratio);
  END LOOP;
  IF jsonb_array_length(v_lines) <> jsonb_array_length(p_lines) THEN
    RAISE EXCEPTION 'REFUND_ITEM_NOT_IN_SALE';
  END IF;

  -- Does this refund take back every unit still unrefunded?
  SELECT bool_and(i.quantity - COALESCE((SELECT sum(ri.quantity) FROM public.transaction_refund_items ri WHERE ri.transaction_item_id = i.id), 0)
                  = COALESCE((SELECT (x->>'quantity')::int FROM jsonb_array_elements(v_lines) x WHERE (x->>'itemId')::uuid = i.id), 0))
    INTO v_all_back
  FROM public.transaction_items i WHERE i.transaction_id = p_transaction_id;
  IF v_all_back OR v_amount > v_left THEN
    v_amount := v_left;
  END IF;

  RETURN jsonb_build_object('amount', v_amount, 'lines', v_lines);
END;
$$;


CREATE OR REPLACE FUNCTION "public"."pos_refund_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_refunded_by" "uuid", "p_approval_id" "uuid", "p_cash_amount" numeric DEFAULT NULL::numeric, "p_keep_loyalty" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_plan JSONB;
  v_amount NUMERIC;
  v_shift UUID;
  v_refund UUID;
  x JSONB;
  v_full BOOLEAN;
  v_behavior TEXT;
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;

  v_plan := public.pos_refund_plan(p_transaction_id, p_lines, p_amount);
  v_amount := (v_plan->>'amount')::numeric;

  -- The drawer that pays it out: the requesting cashier's open shift at this outlet, else the approver's.
  SELECT s.id INTO v_shift FROM public.shifts s
    WHERE s.outlet_id = t.outlet_id AND s.status = 'open' AND s.cashier_user_id IN (p_requested_by, p_refunded_by)
    ORDER BY (s.cashier_user_id = p_requested_by) DESC, s.opened_at DESC
    LIMIT 1;
  -- Cash handed back must come out of a counted drawer, or the shift totals and the drawer disagree.
  IF COALESCE(p_cash_amount, CASE WHEN t.payment_method = 'cash' THEN v_amount ELSE 0 END) > 0 AND v_shift IS NULL THEN
    RAISE EXCEPTION 'REFUND_NEEDS_OPEN_SHIFT';
  END IF;

  INSERT INTO public.transaction_refunds (tenant_id, transaction_id, approval_id, amount, cash_amount, payment_method,
                                          reason, requested_by, refunded_by, shift_id)
    VALUES (p_tenant_id, t.id, p_approval_id, v_amount,
            COALESCE(p_cash_amount, CASE WHEN t.payment_method = 'cash' THEN v_amount ELSE 0 END),
            t.payment_method, p_reason, p_requested_by, p_refunded_by, v_shift)
    RETURNING id INTO v_refund;

  FOR x IN SELECT * FROM jsonb_array_elements(v_plan->'lines') ORDER BY value->>'productId' LOOP
    INSERT INTO public.transaction_refund_items (tenant_id, refund_id, transaction_item_id, product_id, quantity, amount, restock)
      VALUES (p_tenant_id, v_refund, (x->>'itemId')::uuid, (x->>'productId')::uuid, (x->>'quantity')::int,
              (x->>'amount')::numeric, (x->>'restock')::boolean);
    IF (x->>'restock')::boolean AND x->>'productId' IS NOT NULL THEN
      SELECT COALESCE(stock_behavior, 'TRACKED') INTO v_behavior FROM public.products WHERE id = (x->>'productId')::uuid;
      IF COALESCE(v_behavior, 'TRACKED') = 'TRACKED' THEN
        PERFORM public.stock_apply(p_tenant_id, t.outlet_id, (x->>'productId')::uuid, v_today, 0, 0, (x->>'quantity')::int, true, false,
          p_refunded_by, 'refund', t.id, t.transaction_id);
      END IF;
    END IF;
  END LOOP;

  v_full := COALESCE(t.refund_amount, 0) + v_amount >= t.total_amount;
  UPDATE public.transactions
    SET refund_amount = COALESCE(refund_amount, 0) + v_amount,
        refund_reason = p_reason, refunded_by = p_refunded_by, refunded_at = now(),
        status = CASE WHEN v_full THEN 'refunded' ELSE status END
    WHERE id = t.id;

  PERFORM public.ledger_append(t.id, 'REFUND_ISSUED', p_refunded_by, now(), 'refund:' || v_refund::text,
    jsonb_build_object('refundId', v_refund, 'amount', v_amount, 'lines', v_plan->'lines', 'shiftId', v_shift,
                       'full', v_full, 'status', jsonb_build_array(t.status, CASE WHEN v_full THEN 'refunded' ELSE t.status END)),
    p_reason, NULL);

  IF v_full AND NOT p_keep_loyalty THEN
    PERFORM public.pos_reverse_loyalty(t.id, p_refunded_by, false);
  END IF;

  RETURN jsonb_build_object('refundId', v_refund, 'amount', v_amount, 'full', v_full, 'shiftId', v_shift,
                            'lines', v_plan->'lines');
END;
$$;


CREATE OR REPLACE FUNCTION "public"."pos_exchange_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_number" "text", "p_plan" "jsonb", "p_payment_method" "text", "p_tendered" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_decided_by" "uuid", "p_approval_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_existing UUID;
  v_ex public.transaction_exchanges%ROWTYPE;
  v_returned NUMERIC;
  v_total NUMERIC := (p_plan->>'newTotal')::numeric;
  v_diff NUMERIC;
  v_credit NUMERIC;
  v_paid NUMERIC := 0;
  v_change NUMERIC := 0;
  v_method TEXT;
  v_refund JSONB;
  v_sale JSONB;
  v_new UUID;
  v_pay UUID;
  v_actor UUID := COALESCE(p_decided_by, p_requested_by);
BEGIN
  IF p_number IS NULL OR length(btrim(p_number)) = 0 THEN RAISE EXCEPTION 'EXCHANGE_NO_NUMBER'; END IF;
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;

  -- A retry of an exchange that already happened returns it.
  SELECT id INTO v_existing FROM public.transactions WHERE tenant_id = p_tenant_id AND transaction_id = p_number;
  IF FOUND THEN
    SELECT * INTO v_ex FROM public.transaction_exchanges WHERE new_transaction_id = v_existing;
    IF NOT FOUND OR v_ex.transaction_id <> t.id THEN RAISE EXCEPTION 'Transaction ID conflict'; END IF;
    RETURN jsonb_build_object('exchangeId', v_ex.id, 'replayed', true, 'newSaleId', v_ex.new_transaction_id,
      'newNumber', p_number, 'returned', v_ex.returned_amount, 'newTotal', v_ex.new_amount, 'difference', v_ex.difference,
      'change', (SELECT change_amount FROM public.transactions WHERE id = v_existing));
  END IF;

  IF p_reason IS NULL OR length(btrim(p_reason)) < 10 THEN RAISE EXCEPTION 'Reason must be at least 10 characters'; END IF;
  IF t.status <> 'completed' THEN RAISE EXCEPTION 'EXCHANGE_SALE_NOT_COMPLETED'; END IF;

  -- What comes back is priced now, from the sale (as a refund would be).
  v_returned := (public.pos_refund_plan(t.id, p_plan->'returnRequest', NULL)->>'amount')::numeric;
  v_diff := v_total - v_returned;
  IF v_diff < 0 AND p_approval_id IS NULL THEN RAISE EXCEPTION 'EXCHANGE_NEEDS_APPROVAL'; END IF;
  v_credit := LEAST(v_returned, v_total);

  IF v_diff > 0 THEN
    IF p_payment_method IS NULL OR p_payment_method NOT IN ('cash', 'card', 'transfer', 'ewallet') THEN
      RAISE EXCEPTION 'EXCHANGE_PAYMENT_METHOD';
    END IF;
    v_method := p_payment_method;
    v_paid := CASE WHEN v_method = 'cash' THEN COALESCE(p_tendered, v_diff) ELSE v_diff END;
    IF v_paid < v_diff THEN RAISE EXCEPTION 'Insufficient payment amount'; END IF;
    v_change := v_paid - v_diff;
  ELSE
    v_method := t.payment_method;
  END IF;

  v_refund := public.pos_refund_sale(p_tenant_id, t.id, p_plan->'returnRequest', NULL, p_reason, p_requested_by, v_actor,
    p_approval_id,
    CASE WHEN v_diff < 0 AND t.payment_method = 'cash' THEN -v_diff ELSE 0 END,
    true);
  IF v_refund->>'shiftId' IS NULL THEN RAISE EXCEPTION 'REFUND_NEEDS_OPEN_SHIFT'; END IF;

  v_sale := public.pos_create_sale(
    jsonb_build_object(
      'transaction_id', p_number, 'tenant_id', p_tenant_id, 'outlet_id', t.outlet_id, 'cashier_id', p_requested_by,
      'shift_id', v_refund->>'shiftId', 'status', 'completed',
      'subtotal', v_total, 'discount_amount', 0, 'total_amount', v_total,
      'payment_method', v_method, 'amount_paid', v_credit + v_paid, 'change_amount', v_change,
      'customer_id', t.customer_id, 'vehicle_id', t.vehicle_id, 'exchange_credit', v_credit),
    (SELECT jsonb_agg(jsonb_build_object('product_id', i->>'productId', 'product_name', i->>'productName',
              'product_sku', i->>'productSku', 'quantity', (i->>'quantity')::int, 'unit_price', (i->>'unitPrice')::numeric,
              'line_total', (i->>'lineTotal')::numeric, 'unit_cost', (i->>'unitCost')::numeric))
       FROM jsonb_array_elements(p_plan->'newItems') i),
    false);
  v_new := (v_sale->>'id')::uuid;

  IF v_diff > 0 THEN
    INSERT INTO public.payments (tenant_id, transaction_id, amount, status, confirmed_by, confirmed_at, confirmation_notes)
      VALUES (p_tenant_id, v_new, v_diff, 'paid', p_requested_by, now(), 'Exchange difference')
      RETURNING id INTO v_pay;
    INSERT INTO public.payment_confirmations (tenant_id, payment_id, action, performed_by, reason, metadata)
      VALUES (p_tenant_id, v_pay, 'confirmed', p_requested_by, 'Exchange difference', jsonb_build_object('method', v_method));
    PERFORM public.ledger_append(v_new, 'PAYMENT_RECORDED', p_requested_by, now(), 'payment:' || v_pay::text,
      jsonb_build_object('paymentId', v_pay, 'method', v_method, 'amount', v_diff, 'status', 'paid'), NULL, NULL);
  END IF;

  INSERT INTO public.transaction_exchanges (tenant_id, transaction_id, refund_id, new_transaction_id, approval_id,
                                            returned_amount, new_amount, difference, payment_method, created_by)
    VALUES (p_tenant_id, t.id, (v_refund->>'refundId')::uuid, v_new, p_approval_id, v_returned, v_total, v_diff,
            CASE WHEN v_diff > 0 THEN v_method WHEN v_diff < 0 THEN t.payment_method END, p_requested_by)
    RETURNING * INTO v_ex;

  PERFORM public.ledger_append(t.id, 'EXCHANGE_ISSUED', v_actor, now(), 'exchange:' || v_ex.id::text,
    jsonb_build_object('exchangeId', v_ex.id, 'newSaleId', v_new, 'newNumber', p_number, 'returned', v_returned,
                       'newTotal', v_total, 'difference', v_diff), p_reason, NULL);
  PERFORM public.ledger_append(v_new, 'EXCHANGE_ISSUED', v_actor, now(), 'exchange-sale:' || v_ex.id::text,
    jsonb_build_object('exchangeId', v_ex.id, 'originalSaleId', t.id, 'originalNumber', t.transaction_id,
                       'credit', v_credit, 'difference', v_diff), p_reason, NULL);

  RETURN jsonb_build_object('exchangeId', v_ex.id, 'replayed', false, 'newSaleId', v_new, 'newNumber', p_number,
    'returned', v_returned, 'newTotal', v_total, 'difference', v_diff, 'change', v_change,
    'refundId', v_refund->>'refundId');
END;
$$;


CREATE OR REPLACE FUNCTION "public"."pos_confirm_qris"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_reference" "text", "p_notes" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_ref TEXT := upper(regexp_replace(coalesce(p_reference, ''), '[^A-Za-z0-9]', '', 'g'));
  v_pay public.payments%ROWTYPE;
  v_used TEXT;
BEGIN
  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF v_pay.status = 'paid' THEN
    IF length(v_ref) > 0 AND v_pay.reference_code IS NOT NULL AND v_pay.reference_code <> v_ref THEN
      RAISE EXCEPTION 'QRIS_ALREADY_CONFIRMED:%', v_pay.reference_code;
    END IF;
    RETURN public.pos_confirm_payment(p_tenant_id, p_payment_id, p_actor_id, NULL, p_notes);
  END IF;
  IF length(v_ref) < 4 OR length(v_ref) > 40 THEN RAISE EXCEPTION 'QRIS_REFERENCE_REQUIRED'; END IF;
  SELECT t.transaction_id INTO v_used
    FROM public.payments p JOIN public.transactions t ON t.id = p.transaction_id
    WHERE p.tenant_id = p_tenant_id AND p.reference_code = v_ref AND p.id <> p_payment_id AND p.status = 'paid'
      AND p.confirmed_at > now() - interval '90 days'
    LIMIT 1;
  IF v_used IS NOT NULL THEN RAISE EXCEPTION 'QRIS_REFERENCE_USED:%', v_used; END IF;
  UPDATE public.payments SET reference_code = v_ref WHERE id = p_payment_id;
  RETURN public.pos_confirm_payment(p_tenant_id, p_payment_id, p_actor_id, NULL,
    trim(both ' ' FROM 'Ref ' || v_ref || coalesce(' · ' || nullif(btrim(p_notes), ''), '')));
END;
$$;

-- The cashier cancels a QRIS / transfer / e-wallet checkout the customer did not pay. If the money was confirmed in
-- the meantime nothing is cancelled and alreadyPaid says so. Locks the payment first, as pos_confirm_payment does.
CREATE OR REPLACE FUNCTION public.pos_cancel_checkout(p_tenant_id UUID, p_payment_id UUID, p_actor_id UUID, p_reason TEXT)
    RETURNS JSONB
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_pay public.payments%ROWTYPE;
  t public.transactions%ROWTYPE;
  v_reason TEXT := COALESCE(NULLIF(btrim(p_reason), ''), 'Pembayaran dibatalkan sebelum dibayar');
  v_found BOOLEAN;
BEGIN
  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF v_pay.status = 'paid' THEN
    RETURN jsonb_build_object('cancelled', false, 'alreadyPaid', true, 'transactionId', v_pay.transaction_id);
  END IF;
  IF v_pay.status <> 'pending' THEN
    RETURN jsonb_build_object('cancelled', false, 'alreadyPaid', false, 'transactionId', v_pay.transaction_id);
  END IF;

  SELECT * INTO t FROM public.transactions WHERE id = v_pay.transaction_id AND tenant_id = p_tenant_id FOR UPDATE;
  v_found := FOUND;
  IF v_found AND t.service_order_id IS NOT NULL THEN
    PERFORM public.pos_cancel_note_checkouts(p_tenant_id, t.service_order_id, NULL, p_payment_id, p_actor_id);
    RETURN jsonb_build_object('cancelled', true, 'alreadyPaid', false, 'transactionId', t.id);
  END IF;

  UPDATE public.payments SET status = 'cancelled', updated_at = now() WHERE id = v_pay.id;
  INSERT INTO public.payment_confirmations (tenant_id, payment_id, action, performed_by, reason)
    VALUES (p_tenant_id, v_pay.id, 'cancelled', p_actor_id, v_reason);
  IF v_found AND t.status = 'pending' THEN
    PERFORM public.pos_void_sale(p_tenant_id, t.id, v_reason, p_actor_id, 'cancel:' || v_pay.id::text);
  END IF;
  RETURN jsonb_build_object('cancelled', true, 'alreadyPaid', false, 'transactionId', v_pay.transaction_id);
END;
$$;

-- Checkouts past their expiry: the payment expires, the sale is voided and its stock comes back. Called by the
-- nightly cron and before a store's checkout; returns how many it ended.
CREATE OR REPLACE FUNCTION public.pos_expire_checkouts(p_tenant_id UUID DEFAULT NULL) RETURNS INTEGER
    LANGUAGE plpgsql
    AS $$
DECLARE
  p RECORD;
  v_count INTEGER := 0;
BEGIN
  FOR p IN
    SELECT id, tenant_id, transaction_id FROM public.payments
    WHERE status = 'pending' AND expired_at IS NOT NULL AND expired_at < now()
      AND (p_tenant_id IS NULL OR tenant_id = p_tenant_id)
    ORDER BY id
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.payments SET status = 'expired', updated_at = now() WHERE id = p.id;
    IF p.transaction_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.transactions WHERE id = p.transaction_id AND status = 'pending') THEN
      PERFORM public.pos_void_sale(p.tenant_id, p.transaction_id, 'Pembayaran kedaluwarsa', NULL, 'expire:' || p.id::text);
    END IF;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

-- The rupiah added to a waiting QRIS payment so its amount differs from every other QRIS payment of the store still
-- waiting (same rule as pickUniqueCode in src/lib/payment/qrisPayload.ts). One store at a time, so two checkouts at
-- the same moment never get the same amount. A payment that has its code keeps it.
CREATE OR REPLACE FUNCTION public.pos_assign_qris_code(p_tenant_id UUID, p_payment_id UUID) RETURNS INTEGER
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_pay public.payments%ROWTYPE;
  v_total BIGINT;
  v_taken BIGINT[];
  k INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('qris_code:' || p_tenant_id::text, 0));
  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF v_pay.unique_code > 0 OR v_pay.status <> 'pending' THEN RETURN v_pay.unique_code; END IF;

  v_total := round(v_pay.amount);
  SELECT array_agg(round(amount + unique_code)::bigint) INTO v_taken
  FROM public.payments
  WHERE tenant_id = p_tenant_id AND status = 'pending' AND id <> p_payment_id
    AND payment_method_id IS NOT DISTINCT FROM v_pay.payment_method_id
    AND (expired_at IS NULL OR expired_at > now());
  IF v_taken IS NULL OR NOT (v_total = ANY (v_taken)) THEN RETURN 0; END IF;

  FOR k IN 1..999 LOOP
    IF NOT ((v_total + k) = ANY (v_taken)) THEN
      UPDATE public.payments SET unique_code = k WHERE id = p_payment_id;
      RETURN k;
    END IF;
  END LOOP;
  RETURN 0;
END;
$$;

-- reconcile_tenant (migration 068) plus three checks.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'reconcile_tenant_068' AND pronamespace = 'public'::regnamespace) THEN
    ALTER FUNCTION public.reconcile_tenant(UUID) RENAME TO reconcile_tenant_068;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.reconcile_tenant(p_tenant_id UUID) RETURNS JSONB
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  v_issues JSONB := public.reconcile_tenant_068(p_tenant_id);
BEGIN
  -- stock below zero (an offline sale or an old confirmation took more than there was): someone should count it
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'negative_stock', 'productId', x.product_id, 'outletId', x.outlet_id,
             'level', x.stock_akhir, 'day', x.stock_date))
    FROM (
      SELECT DISTINCT ON (d.product_id, d.outlet_id) d.product_id, d.outlet_id, d.stock_akhir, d.stock_date
      FROM public.daily_stock d
      WHERE d.tenant_id = p_tenant_id
      ORDER BY d.product_id, d.outlet_id, d.stock_date DESC
    ) x
    WHERE x.stock_akhir < 0
    LIMIT 20), '[]'::jsonb);

  -- two waiting QRIS payments the customer would pay with the same amount
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'qris_amount_twice', 'amount', x.a, 'payments', x.ids))
    FROM (
      SELECT round(p.amount + p.unique_code) AS a, jsonb_agg(p.id) AS ids
      FROM public.payments p JOIN public.payment_methods m ON m.id = p.payment_method_id AND m.code = 'qris_static'
      WHERE p.tenant_id = p_tenant_id AND p.status = 'pending' AND (p.expired_at IS NULL OR p.expired_at > now())
      GROUP BY p.payment_method_id, 1
      HAVING count(*) > 1
      LIMIT 20
    ) x), '[]'::jsonb);

  -- cash handed back outside any shift
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'refund_no_shift', 'refundId', r.id, 'transactionId', r.transaction_id,
             'cash', r.cash_amount, 'at', r.created_at))
    FROM (
      SELECT id, transaction_id, cash_amount, created_at FROM public.transaction_refunds
      WHERE tenant_id = p_tenant_id AND cash_amount > 0 AND shift_id IS NULL AND created_at >= '2026-12-19 00:00:00+07'
      LIMIT 20
    ) r), '[]'::jsonb);

  RETURN v_issues;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_reserve_sale_stock(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_release_sale_stock(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_cancel_checkout(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_expire_checkouts(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_assign_qris_code(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_tenant(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reconcile_tenant_068(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_reserve_sale_stock(UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_release_sale_stock(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_cancel_checkout(UUID, UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_expire_checkouts(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_assign_qris_code(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_tenant(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_tenant_068(UUID) TO service_role;

COMMIT;
