-- 061_atomic_sales.sql
--
-- A sale used to be written in several separate requests (transaction, items, stock per product, daily sales),
-- each its own database transaction: a failure half way left a sale without items, stock deducted for part of
-- the cart, or a sale missing from the daily totals. Stock was read, computed in the app and written back as an
-- absolute level, so two sales of the same product at once could both read 10 and both write 9.
--
-- These functions do each step in one database transaction, so it all happens or none of it does:
--   pos_create_sale    insert a sale and its items; a completed sale also moves stock and daily sales
--   pos_finalize_sale  a pending sale (POS checkout) becomes completed: payment, stock, daily sales
--   pos_void_sale      void a sale; a completed one gives its stock back and leaves the daily sales
--   stock_record_movement  stock in / adjustment from the warehouse, with its stock_movements row
-- Every stock change goes through stock_apply, which holds a per product and outlet lock for the rest of the
-- transaction and applies a change (in / out / returned) to the latest level instead of writing a level
-- computed elsewhere.
--
-- Also fixed: a sale only found the stock level in today's or yesterday's row. A product whose last row was
-- older (no movement for two days) was not deducted at all, while the screens showed the latest row's level.
-- stock_apply carries the latest row of any earlier day forward, as current_stock_levels does.

-- ─── Stock ───────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.stock_apply(
  p_tenant_id       UUID,
  p_outlet_id       UUID,
  p_product_id      UUID,
  p_day             DATE,
  p_in              INTEGER,
  p_out             INTEGER,
  p_returned        INTEGER,
  p_allow_short     BOOLEAN,
  p_open_if_missing BOOLEAN
)
RETURNS TABLE (tracked BOOLEAN, previous_stock INTEGER, new_stock INTEGER, short_by INTEGER)
LANGUAGE plpgsql
AS $function$
DECLARE
  cur    public.daily_stock%ROWTYPE;
  v_has  BOOLEAN;
  v_from INTEGER;
  v_out  INTEGER := p_out;
  v_back INTEGER := 0;
  v_short INTEGER := 0;
  v_new  INTEGER;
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

  IF v_out > v_from THEN
    IF NOT p_allow_short THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK:%:%:%', p_product_id, v_from, p_out;
    END IF;
    -- A sale that was already paid: take what is left and report the gap.
    v_short := v_out - GREATEST(v_from, 0);
    v_out := GREATEST(v_from, 0);
  END IF;

  v_new := v_from + p_in + p_returned - v_out;

  IF v_has AND cur.stock_date = p_day THEN
    -- Stock coming back first undoes today's outflow; anything beyond it counts as stock in.
    v_back := LEAST(COALESCE(cur.stock_out, 0), p_returned);
    UPDATE public.daily_stock
      SET stock_in    = COALESCE(stock_in, 0) + p_in + (p_returned - v_back),
          stock_out   = COALESCE(stock_out, 0) + v_out - v_back,
          stock_akhir = v_new
      WHERE id = cur.id;
  ELSE
    INSERT INTO public.daily_stock (tenant_id, product_id, outlet_id, stock_date, stock_awal, stock_in, stock_out, stock_akhir)
      VALUES (p_tenant_id, p_product_id, p_outlet_id, p_day, v_from, p_in + p_returned, v_out, v_new);
  END IF;

  RETURN QUERY SELECT true, v_from, v_new, v_short;
END;
$function$;

-- Stock in or out from the warehouse screens, with its movement record. Refuses to go below zero.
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
  v_net INTEGER := p_in - p_out;
BEGIN
  IF p_in < 0 OR p_out < 0 OR (p_in = 0 AND p_out = 0) THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;

  SELECT * INTO r FROM public.stock_apply(p_tenant_id, p_outlet_id, p_product_id,
    (now() AT TIME ZONE 'Asia/Jakarta')::date, p_in, p_out, 0, false, true);

  IF v_net <> 0 THEN
    INSERT INTO public.stock_movements (tenant_id, product_id, outlet_id, user_id, movement_type, quantity, previous_stock, new_stock)
      VALUES (p_tenant_id, p_product_id, p_outlet_id, p_user_id, CASE WHEN v_net > 0 THEN 'IN' ELSE 'OUT' END,
              abs(v_net), r.previous_stock, r.new_stock);
  END IF;

  RETURN QUERY SELECT r.previous_stock, r.new_stock;
END;
$function$;

-- ─── Sales ───────────────────────────────────────────────────────────────────

-- Moves stock and daily sales for a sale's items. Internal: called by the functions below inside their
-- transaction. Returns the lines that were short (only possible with p_allow_short).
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
        0, i.quantity, 0, p_allow_short, false);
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

  RETURN v_shortages;
END;
$function$;

-- p_tx: the transactions columns below; p_items: transaction_items rows without ids.
-- A transaction_id the tenant already used returns that sale (replayed) and writes nothing.
CREATE OR REPLACE FUNCTION public.pos_create_sale(p_tx JSONB, p_items JSONB, p_allow_short BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  v_id UUID;
  v_tenant UUID := (p_tx->>'tenant_id')::uuid;
  v_shortages JSONB := '[]'::jsonb;
BEGIN
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'A sale needs at least one item';
  END IF;

  INSERT INTO public.transactions (
    transaction_id, tenant_id, outlet_id, cashier_id, device_id, shift_id, status,
    subtotal, discount_amount, manual_discount, discount_reason, discount_note, tax_amount, total_amount,
    payment_method, amount_paid, change_amount, notes, created_at
  ) VALUES (
    p_tx->>'transaction_id', v_tenant, (p_tx->>'outlet_id')::uuid, (p_tx->>'cashier_id')::uuid,
    (p_tx->>'device_id')::uuid, (p_tx->>'shift_id')::uuid, p_tx->>'status',
    (p_tx->>'subtotal')::numeric, (p_tx->>'discount_amount')::numeric, COALESCE((p_tx->>'manual_discount')::numeric, 0),
    p_tx->>'discount_reason', p_tx->>'discount_note', COALESCE((p_tx->>'tax_amount')::numeric, 0),
    (p_tx->>'total_amount')::numeric, p_tx->>'payment_method', (p_tx->>'amount_paid')::numeric,
    COALESCE((p_tx->>'change_amount')::numeric, 0), p_tx->>'notes',
    COALESCE((p_tx->>'created_at')::timestamptz, now())
  )
  ON CONFLICT (tenant_id, transaction_id) DO NOTHING
  RETURNING id INTO v_id;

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

  IF p_tx->>'status' = 'completed' THEN
    v_shortages := public.pos_apply_sale(v_id, p_allow_short);
  END IF;

  RETURN jsonb_build_object('id', v_id, 'replayed', false, 'shortages', v_shortages);
END;
$function$;

-- The payment was taken: a short line cannot refuse the sale any more, so stock goes down to 0 and the
-- shortfall is returned for the log.
CREATE OR REPLACE FUNCTION public.pos_finalize_sale(p_tenant_id UUID, p_id UUID, p_amount_paid NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  t public.transactions%ROWTYPE;
  v_paid NUMERIC;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  IF t.status = 'completed' THEN
    RETURN jsonb_build_object('alreadyCompleted', true, 'shortages', '[]'::jsonb);
  END IF;
  IF t.status <> 'pending' THEN
    RAISE EXCEPTION 'Cannot finalize transaction with status %', t.status;
  END IF;

  v_paid := COALESCE(p_amount_paid, t.total_amount);
  IF v_paid < t.total_amount THEN
    RAISE EXCEPTION 'Insufficient payment amount';
  END IF;

  UPDATE public.transactions
    SET status = 'completed', amount_paid = v_paid, change_amount = v_paid - t.total_amount
    WHERE id = p_id;

  RETURN jsonb_build_object('alreadyCompleted', false, 'shortages', public.pos_apply_sale(p_id, true));
END;
$function$;

-- Returns the status the sale had. Only a completed sale moved stock and daily sales, so only it gives them
-- back; an already voided sale is left as it is.
CREATE OR REPLACE FUNCTION public.pos_void_sale(p_tenant_id UUID, p_id UUID, p_reason TEXT, p_voided_by UUID)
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
        PERFORM public.stock_apply(t.tenant_id, t.outlet_id, i.product_id, v_today, 0, 0, i.quantity, true, false);
      END IF;
      PERFORM public.add_daily_sale(t.tenant_id, i.product_id, t.outlet_id,
        (t.created_at AT TIME ZONE 'Asia/Jakarta')::date, -i.quantity, -i.line_total);
    END LOOP;
  END IF;

  RETURN t.status;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_apply(UUID, UUID, UUID, DATE, INTEGER, INTEGER, INTEGER, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stock_record_movement(UUID, UUID, UUID, INTEGER, INTEGER, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_apply_sale(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_create_sale(JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_finalize_sale(UUID, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_void_sale(UUID, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
-- The server (service_role) calls the outer functions; they run as the caller, so it needs the inner two as well.
GRANT EXECUTE ON FUNCTION public.stock_apply(UUID, UUID, UUID, DATE, INTEGER, INTEGER, INTEGER, BOOLEAN, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_apply_sale(UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.stock_record_movement(UUID, UUID, UUID, INTEGER, INTEGER, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_create_sale(JSONB, JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_finalize_sale(UUID, UUID, NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_void_sale(UUID, UUID, TEXT, UUID) TO service_role;
