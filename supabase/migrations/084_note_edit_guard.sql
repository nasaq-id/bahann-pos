-- 084_note_edit_guard.sql
--
-- Found by the production bug hunt on 20 Dec 2026 (test store "Bengkel Uji Produksi"):
--
--   1. A part or a discount added to a service note while it was being paid was saved on the paid note but never
--      charged nor taken from stock: the app read the note, the edit committed, then pos_checkout wrote the sale from
--      the old lines. Edits to a note's lines now lock the note row first and are refused once it is not open
--      (service_order_lines_guard), the note's discount and prices cannot change after it is paid
--      (service_order_paid_guard), and pos_checkout compares the note with what it was sent under its lock:
--      SERVICE_ORDER_CHANGED when they differ, so the cashier sees the new total and pays again.
--   2. Goods could not be received for a product whose stock was below zero: stock_apply compared the outgoing
--      quantity (0) with the stock (-3) and refused. The shortage check now applies only when something goes out.
--
-- Idempotent. Grants are unchanged (CREATE OR REPLACE keeps them).

BEGIN;

CREATE OR REPLACE FUNCTION public.service_order_lines_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_order UUID := CASE WHEN TG_OP = 'DELETE' THEN OLD.service_order_id ELSE NEW.service_order_id END;
  v_status TEXT;
BEGIN
  -- A whole-tenant purge (pos_reset_trial_tenant) removes paid notes' lines too.
  IF TG_OP = 'DELETE' AND current_setting('lakupos.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
  -- Waits for a checkout paying this note, then sees its outcome.
  SELECT status INTO v_status FROM public.service_orders WHERE id = v_order FOR UPDATE;
  IF NOT FOUND THEN
    -- The note itself is being deleted (cascade).
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF v_status <> 'open' THEN RAISE EXCEPTION 'SERVICE_ORDER_NOT_OPEN'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS service_order_lines_guard ON public.service_order_items;
CREATE TRIGGER service_order_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON public.service_order_items
  FOR EACH ROW EXECUTE FUNCTION public.service_order_lines_guard();

CREATE OR REPLACE FUNCTION public.service_order_paid_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.status <> 'open'
     AND (NEW.manual_discount IS DISTINCT FROM OLD.manual_discount
          OR NEW.discount_reason IS DISTINCT FROM OLD.discount_reason
          OR NEW.discount_note IS DISTINCT FROM OLD.discount_note) THEN
    RAISE EXCEPTION 'SERVICE_ORDER_NOT_OPEN';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS service_order_paid_guard ON public.service_orders;
CREATE TRIGGER service_order_paid_guard BEFORE UPDATE ON public.service_orders
  FOR EACH ROW EXECUTE FUNCTION public.service_order_paid_guard();

CREATE OR REPLACE FUNCTION "public"."pos_checkout"("p_tx" "jsonb", "p_items" "jsonb", "p_payment" "jsonb", "p_note" "jsonb", "p_promo" "jsonb", "p_allow_short" boolean, "p_actor_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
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
    -- The note's lines and discount were read by the app before this lock; an edit that committed in between (a part
    -- added while the cashier took the money) would leave it out of the sale. Edits now wait for this lock (trigger
    -- service_order_lines_guard), so comparing here is enough: a changed note is refused and shown again.
    IF (SELECT COALESCE(string_agg(i.product_id::text || ':' || i.quantity || ':' || round(COALESCE(i.unit_price, p.price)), ',' ORDER BY i.product_id::text, i.quantity, round(COALESCE(i.unit_price, p.price))), '')
          FROM public.service_order_items i JOIN public.products p ON p.id = i.product_id
          WHERE i.service_order_id = v_order.id)
       IS DISTINCT FROM
       (SELECT COALESCE(string_agg(x.product_id::text || ':' || x.quantity || ':' || round(x.unit_price), ',' ORDER BY x.product_id::text, x.quantity, round(x.unit_price)), '')
          FROM jsonb_to_recordset(p_items) AS x(product_id UUID, quantity INTEGER, unit_price NUMERIC))
       OR v_order.manual_discount <> COALESCE((p_tx->>'manual_discount')::numeric, 0) THEN
      RAISE EXCEPTION 'SERVICE_ORDER_CHANGED';
    END IF;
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
$$;

CREATE OR REPLACE FUNCTION "public"."stock_apply"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_day" "date", "p_in" integer, "p_out" integer, "p_returned" integer, "p_allow_short" boolean, "p_open_if_missing" boolean, "p_actor_id" "uuid" DEFAULT NULL::"uuid", "p_reference_type" "text" DEFAULT NULL::"text", "p_reference_id" "uuid" DEFAULT NULL::"uuid", "p_note" "text" DEFAULT NULL::"text") RETURNS TABLE("tracked" boolean, "previous_stock" integer, "new_stock" integer, "short_by" integer)
    LANGUAGE "plpgsql"
    AS $$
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

  IF p_out > 0 AND p_out > v_from THEN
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
$$;

COMMIT;
