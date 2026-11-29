-- 066_stock_ledger_trial_reset.sql
--
-- 1. Every stock change is written to stock_movements by stock_apply itself, in the same transaction: sales (OUT),
--    voids and refunds back to stock (RETURN), warehouse stock in/out, each with who did it and, for sales, the
--    sale it came from (reference_type sale | void | refund, reference_id, reason = the sale number). The stock
--    history is then complete and daily_stock is its running balance (decision 6).
-- 2. A sale that was already paid offline takes stock below zero instead of stopping at zero, so the gap shows up
--    for a stock count; STOCK_SHORTAGE still records it on the sale (decision 7). Online sales are still refused
--    when stock is short.
-- 3. pos_reset_trial_tenant: a superadmin clears a trial store's operational data in one transaction (decision 2).
--    Only for stores marked tenants.trial_store (a store still trying the app; not the subscription trial in
--    users.is_trial); keeps users, outlets, products, customers, motors, mechanics and settings;
--    the audit log is kept. It runs as the table owner so it may purge the append-only history.

-- ─── stock_apply records its movement ────────────────────────────────────────

DROP FUNCTION IF EXISTS public.stock_apply(UUID, UUID, UUID, DATE, INTEGER, INTEGER, INTEGER, BOOLEAN, BOOLEAN);
CREATE OR REPLACE FUNCTION public.stock_apply(
  p_tenant_id       UUID,
  p_outlet_id       UUID,
  p_product_id      UUID,
  p_day             DATE,
  p_in              INTEGER,
  p_out             INTEGER,
  p_returned        INTEGER,
  p_allow_short     BOOLEAN,
  p_open_if_missing BOOLEAN,
  p_actor_id        UUID DEFAULT NULL,
  p_reference_type  TEXT DEFAULT NULL,
  p_reference_id    UUID DEFAULT NULL,
  p_note            TEXT DEFAULT NULL
)
RETURNS TABLE (tracked BOOLEAN, previous_stock INTEGER, new_stock INTEGER, short_by INTEGER)
LANGUAGE plpgsql
AS $function$
DECLARE
  cur    public.daily_stock%ROWTYPE;
  v_has  BOOLEAN;
  v_from INTEGER;
  v_back INTEGER := 0;
  v_short INTEGER := 0;
  v_new  INTEGER;
  v_net  INTEGER;
BEGIN
  -- One writer at a time per product and outlet until the transaction ends. An advisory lock rather than
  -- FOR UPDATE: it also covers the first row of a day, which does not exist yet.
  PERFORM pg_advisory_xact_lock(hashtextextended('daily_stock:' || p_outlet_id::text || ':' || p_product_id::text, 0));

  SELECT * INTO cur FROM public.daily_stock
    WHERE product_id = p_product_id AND outlet_id = p_outlet_id AND tenant_id = p_tenant_id AND stock_date <= p_day
    ORDER BY stock_date DESC
    LIMIT 1;
  v_has := FOUND;

  IF NOT v_has THEN
    -- No stock record: the product is not counted at this outlet (a sale moves nothing), unless the warehouse
    -- is putting its first stock in.
    IF NOT p_open_if_missing THEN
      RETURN QUERY SELECT false, 0, 0, 0;
      RETURN;
    END IF;
    v_from := 0;
  ELSE
    v_from := COALESCE(cur.stock_akhir, 0);
  END IF;

  IF p_out > v_from THEN
    IF NOT p_allow_short THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK:%:%:%', p_product_id, v_from, p_out;
    END IF;
    -- Already paid (offline): the whole quantity goes out, below zero if need be, and the gap is reported.
    v_short := p_out - GREATEST(v_from, 0);
  END IF;

  v_new := v_from + p_in + p_returned - p_out;

  IF v_has AND cur.stock_date = p_day THEN
    -- Stock coming back first undoes today's outflow; anything beyond it counts as stock in.
    v_back := LEAST(COALESCE(cur.stock_out, 0), p_returned);
    UPDATE public.daily_stock
      SET stock_in    = COALESCE(stock_in, 0) + p_in + (p_returned - v_back),
          stock_out   = COALESCE(stock_out, 0) + p_out - v_back,
          stock_akhir = v_new
      WHERE id = cur.id;
  ELSE
    INSERT INTO public.daily_stock (tenant_id, product_id, outlet_id, stock_date, stock_awal, stock_in, stock_out, stock_akhir)
      VALUES (p_tenant_id, p_product_id, p_outlet_id, p_day, v_from, p_in + p_returned, p_out, v_new);
  END IF;

  v_net := p_in + p_returned - p_out;
  IF p_actor_id IS NOT NULL AND v_net <> 0 THEN
    INSERT INTO public.stock_movements (tenant_id, product_id, outlet_id, user_id, movement_type, quantity, previous_stock,
                                        new_stock, reason, reference_type, reference_id)
      VALUES (p_tenant_id, p_product_id, p_outlet_id, p_actor_id,
              CASE WHEN p_returned > 0 THEN 'RETURN' WHEN v_net > 0 THEN 'IN' ELSE 'OUT' END,
              abs(v_net), v_from, v_new, p_note, p_reference_type, p_reference_id);
  END IF;

  RETURN QUERY SELECT true, v_from, v_new, v_short;
END;
$function$;

-- Warehouse stock in or out: the movement is now written by stock_apply.
CREATE OR REPLACE FUNCTION public.stock_record_movement(
  p_tenant_id  UUID,
  p_outlet_id  UUID,
  p_product_id UUID,
  p_in         INTEGER,
  p_out        INTEGER,
  p_user_id    UUID
)
RETURNS TABLE (previous_stock INTEGER, new_stock INTEGER)
LANGUAGE plpgsql
AS $function$
DECLARE
  r RECORD;
BEGIN
  IF p_in < 0 OR p_out < 0 OR (p_in = 0 AND p_out = 0) THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;

  SELECT * INTO r FROM public.stock_apply(p_tenant_id, p_outlet_id, p_product_id,
    (now() AT TIME ZONE 'Asia/Jakarta')::date, p_in, p_out, 0, false, true, p_user_id, NULL, NULL, NULL);

  RETURN QUERY SELECT r.previous_stock, r.new_stock;
END;
$function$;

-- ─── Sales, voids and refunds pass who and which sale ────────────────────────

CREATE OR REPLACE FUNCTION public.pos_apply_sale(p_transaction_id UUID, p_allow_short BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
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
    IF i.stock_behavior = 'TRACKED' THEN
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
$function$;

CREATE OR REPLACE FUNCTION public.pos_void_sale(
  p_tenant_id UUID, p_id UUID, p_reason TEXT, p_voided_by UUID, p_operation_id TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
AS $function$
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
    jsonb_build_object('status', jsonb_build_array(t.status, 'voided'), 'stockReturned', t.status = 'completed'),
    p_reason, NULL);

  RETURN t.status;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pos_refund_sale(
  p_tenant_id UUID, p_transaction_id UUID, p_lines JSONB, p_amount NUMERIC, p_reason TEXT,
  p_requested_by UUID, p_refunded_by UUID, p_approval_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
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

  INSERT INTO public.transaction_refunds (tenant_id, transaction_id, approval_id, amount, cash_amount, payment_method,
                                          reason, requested_by, refunded_by, shift_id)
    VALUES (p_tenant_id, t.id, p_approval_id, v_amount, CASE WHEN t.payment_method = 'cash' THEN v_amount ELSE 0 END,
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

  IF v_full THEN
    PERFORM public.pos_reverse_loyalty(t.id, p_refunded_by, false);
  END IF;

  RETURN jsonb_build_object('refundId', v_refund, 'amount', v_amount, 'full', v_full, 'shiftId', v_shift);
END;
$function$;

-- ─── Trial stores ────────────────────────────────────────────────────────────

-- A store still trying the app, whose test data a superadmin may clear. Not the subscription trial (users.is_trial).
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS trial_store BOOLEAN NOT NULL DEFAULT false;

-- Clears a trial store's operational data: sales and everything hanging off them, stock, shifts, service notes,
-- members' stamps and vouchers, expenses, offline operations. Keeps users, outlets, products, customers, motors,
-- mechanics, settings and the audit log; promotion counts go back to zero. One transaction: all or nothing.
CREATE OR REPLACE FUNCTION public.pos_reset_trial_tenant(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_counts JSONB := '{}'::jsonb;
  v_n INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant_id AND trial_store) THEN
    RAISE EXCEPTION 'TENANT_NOT_TRIAL';
  END IF;
  -- The append-only tables accept this delete only with the purge setting, for this transaction.
  PERFORM set_config('lakupos.ledger_purge', 'on', true);

  DELETE FROM public.transaction_refund_items WHERE tenant_id = p_tenant_id;
  DELETE FROM public.transaction_refunds WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('refunds', v_n);
  DELETE FROM public.promotion_usage WHERE tenant_id = p_tenant_id;
  DELETE FROM public.transaction_events WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('events', v_n);
  DELETE FROM public.payment_confirmations WHERE tenant_id = p_tenant_id;
  DELETE FROM public.payments WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('payments', v_n);
  DELETE FROM public.transaction_approvals WHERE tenant_id = p_tenant_id;
  DELETE FROM public.loyalty_ledger WHERE tenant_id = p_tenant_id;
  DELETE FROM public.member_vouchers WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('vouchers', v_n);
  DELETE FROM public.transaction_items WHERE tenant_id = p_tenant_id;
  DELETE FROM public.transactions WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('sales', v_n);
  DELETE FROM public.service_order_items WHERE tenant_id = p_tenant_id;
  DELETE FROM public.service_orders WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('serviceNotes', v_n);
  DELETE FROM public.shifts WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('shifts', v_n);
  DELETE FROM public.cash_sessions WHERE tenant_id = p_tenant_id;
  DELETE FROM public.daily_sales WHERE tenant_id = p_tenant_id;
  DELETE FROM public.daily_stock WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('stockRows', v_n);
  DELETE FROM public.stock_movements WHERE tenant_id = p_tenant_id;
  DELETE FROM public.stock_alerts WHERE tenant_id = p_tenant_id;
  DELETE FROM public.offline_ops WHERE tenant_id = p_tenant_id;
  DELETE FROM public.operational_expenses WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('expenses', v_n);
  UPDATE public.promotions SET uses_count = 0 WHERE tenant_id = p_tenant_id;

  RETURN v_counts;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_apply(UUID, UUID, UUID, DATE, INTEGER, INTEGER, INTEGER, BOOLEAN, BOOLEAN, UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_reset_trial_tenant(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_apply(UUID, UUID, UUID, DATE, INTEGER, INTEGER, INTEGER, BOOLEAN, BOOLEAN, UUID, TEXT, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_reset_trial_tenant(UUID) TO service_role;
