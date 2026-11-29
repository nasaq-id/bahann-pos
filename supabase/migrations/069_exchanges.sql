-- 069_exchanges.sql
--
-- Exchanges, as Square and Shopify POS do them: the customer brings back items from a paid sale and takes others
-- in one step. The returned items are refunded on the original sale (back to stock or not, per line), the new items
-- become a new sale that the returned value pays for, and only the difference changes hands:
--   new items cost more   the customer pays the difference (cash, card, transfer or e-wallet); no PIN
--   same value            nothing is paid; no PIN
--   new items cost less   the difference goes back to the customer; a manager approves with a PIN first
--                         (pos_request_approval 'exchange', then pos_decide_approval runs it)
-- Everything (refund, stock both ways, new sale, payment, history) is one database transaction.
--
--   transactions.exchange_credit   the part of a sale paid with returned items, so the drawer counts only the cash
--                                  that came in (shift_cash_sales) and the reconciliation accepts the sale as paid
--   transaction_exchanges          links the original sale, its refund and the new sale; append-only
--   pos_exchange_plan              prices an exchange: the returned lines (pos_refund_plan) and the new items at their
--                                  current prices
--   pos_exchange_sale              performs it; a repeated sale number returns the stored exchange
--   pos_refund_sale                gains p_cash_amount (cash that actually leaves the drawer) and p_keep_loyalty (an
--                                  exchange keeps the visit's stamp)
-- stock_movements.created_at now takes the clock time of the row rather than the transaction's start, so the
-- movements of one product within one transaction (an exchange of a size for another of the same product) keep
-- their order; the nightly stock-chain check orders by it.
--
-- The new sale keeps the original's member and vehicle but is not a service-note checkout, earns no stamp, and is
-- not voided (refund it instead). transaction_exchanges has one foreign key only: a table with keys to two of the
-- tables the API embeds would make those embeds ambiguous (see 065 in CLAUDE.md). The other links are checked by
-- pos_exchange_sale and a trigger.

ALTER TABLE public.stock_movements ALTER COLUMN created_at SET DEFAULT clock_timestamp();

ALTER TABLE public.transactions ADD COLUMN IF NOT EXISTS exchange_credit NUMERIC(15,2) NOT NULL DEFAULT 0;
DO $$ BEGIN
  ALTER TABLE public.transactions ADD CONSTRAINT transactions_exchange_credit_within_total
    CHECK (exchange_credit >= 0 AND exchange_credit <= total_amount);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.transaction_exchanges (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          UUID NOT NULL,
  transaction_id     UUID NOT NULL REFERENCES public.transactions(id),
  refund_id          UUID NOT NULL UNIQUE,
  new_transaction_id UUID NOT NULL UNIQUE,
  approval_id        UUID UNIQUE,
  returned_amount    NUMERIC(15,2) NOT NULL CHECK (returned_amount > 0),
  new_amount         NUMERIC(15,2) NOT NULL CHECK (new_amount > 0),
  difference         NUMERIC(15,2) NOT NULL,
  payment_method     TEXT,
  created_by         UUID NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (difference = new_amount - returned_amount)
);
CREATE INDEX IF NOT EXISTS transaction_exchanges_sale ON public.transaction_exchanges (transaction_id);
ALTER TABLE public.transaction_exchanges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.transaction_exchanges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.transaction_exchanges TO service_role;

DROP TRIGGER IF EXISTS transaction_exchanges_same_tenant ON public.transaction_exchanges;
CREATE TRIGGER transaction_exchanges_same_tenant BEFORE INSERT ON public.transaction_exchanges
  FOR EACH ROW EXECUTE FUNCTION public.same_tenant_as_sale();
DROP TRIGGER IF EXISTS transaction_exchanges_append_only ON public.transaction_exchanges;
CREATE TRIGGER transaction_exchanges_append_only BEFORE DELETE OR UPDATE ON public.transaction_exchanges
  FOR EACH ROW EXECUTE FUNCTION public.refunds_append_only();

CREATE OR REPLACE FUNCTION public.transaction_exchanges_links()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.transactions WHERE id = NEW.new_transaction_id AND tenant_id = NEW.tenant_id)
     OR NOT EXISTS (SELECT 1 FROM public.transaction_refunds WHERE id = NEW.refund_id AND transaction_id = NEW.transaction_id) THEN
    RAISE EXCEPTION 'An exchange links a refund of its sale and a new sale of the same store';
  END IF;
  RETURN NEW;
END;
$function$;
DROP TRIGGER IF EXISTS transaction_exchanges_links ON public.transaction_exchanges;
CREATE TRIGGER transaction_exchanges_links BEFORE INSERT ON public.transaction_exchanges
  FOR EACH ROW EXECUTE FUNCTION public.transaction_exchanges_links();

ALTER TABLE public.transaction_approvals DROP CONSTRAINT IF EXISTS transaction_approvals_action_type_check;
ALTER TABLE public.transaction_approvals ADD CONSTRAINT transaction_approvals_action_type_check
  CHECK (action_type = ANY (ARRAY['void', 'refund', 'exchange', 'discount_override', 'cash_drawer_open',
                                  'payment_correction', 'shift_close']));

ALTER TABLE public.transaction_events DROP CONSTRAINT IF EXISTS transaction_events_event_type_check;
ALTER TABLE public.transaction_events ADD CONSTRAINT transaction_events_event_type_check
  CHECK (event_type = ANY (ARRAY['SALE_CREATED', 'SALE_COMPLETED', 'SALE_VOIDED', 'STOCK_SHORTAGE', 'LEGACY_SNAPSHOT',
                                 'PAYMENT_RECORDED', 'PAYMENT_CONFIRMED', 'LOYALTY_PENDING', 'PROMO_APPLIED',
                                 'APPROVAL_REQUESTED', 'APPROVAL_REJECTED', 'REFUND_ISSUED', 'EXCHANGE_ISSUED']));

-- ─── pos_create_sale: also stores exchange_credit ────────────────────────────

CREATE OR REPLACE FUNCTION public.pos_create_sale(p_tx jsonb, p_items jsonb, p_allow_short boolean)
RETURNS jsonb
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
  END IF;

  RETURN jsonb_build_object('id', v_id, 'replayed', false, 'shortages', v_shortages);
END;
$function$;

-- ─── pos_refund_sale: the cash that leaves the drawer, and keeping the stamp ─

DROP FUNCTION IF EXISTS public.pos_refund_sale(UUID, UUID, JSONB, NUMERIC, TEXT, UUID, UUID, UUID);
CREATE OR REPLACE FUNCTION public.pos_refund_sale(
  p_tenant_id UUID, p_transaction_id UUID, p_lines JSONB, p_amount NUMERIC, p_reason TEXT,
  p_requested_by UUID, p_refunded_by UUID, p_approval_id UUID,
  p_cash_amount NUMERIC DEFAULT NULL, p_keep_loyalty BOOLEAN DEFAULT false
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
$function$;

-- ─── Pricing an exchange ─────────────────────────────────────────────────────

-- p_return_lines: [{itemId, quantity, restock}] of the original sale (at least one).
-- p_new_items: [{productId, quantity}], priced at the products' current prices.
CREATE OR REPLACE FUNCTION public.pos_exchange_plan(p_transaction_id UUID, p_return_lines JSONB, p_new_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
AS $function$
DECLARE
  t public.transactions%ROWTYPE;
  v_refund JSONB;
  v_items JSONB;
  v_total NUMERIC;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF t.status <> 'completed' THEN RAISE EXCEPTION 'EXCHANGE_SALE_NOT_COMPLETED'; END IF;
  IF jsonb_array_length(COALESCE(p_return_lines, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'EXCHANGE_NOTHING_RETURNED'; END IF;
  IF jsonb_array_length(COALESCE(p_new_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'EXCHANGE_NOTHING_NEW'; END IF;

  v_refund := public.pos_refund_plan(p_transaction_id, p_return_lines, NULL);

  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_new_items) AS n(quantity INTEGER) WHERE n.quantity IS NULL OR n.quantity <= 0) THEN
    RAISE EXCEPTION 'EXCHANGE_BAD_QUANTITY';
  END IF;

  SELECT jsonb_agg(jsonb_build_object('productId', p.id, 'productName', p.name, 'productSku', p.sku,
           'quantity', n.qty, 'unitPrice', p.price, 'lineTotal', p.price * n.qty, 'unitCost', p.cost_price)
           ORDER BY p.name),
         COALESCE(SUM(p.price * n.qty), 0)
    INTO v_items, v_total
    FROM (SELECT (x->>'productId')::uuid AS product_id, SUM((x->>'quantity')::int) AS qty
          FROM jsonb_array_elements(p_new_items) x GROUP BY 1) n
    JOIN public.products p ON p.id = n.product_id AND p.tenant_id = t.tenant_id;

  IF COALESCE(jsonb_array_length(v_items), 0) <> (SELECT count(DISTINCT x->>'productId') FROM jsonb_array_elements(p_new_items) x) THEN
    RAISE EXCEPTION 'Product not found';
  END IF;
  IF v_total <= 0 THEN RAISE EXCEPTION 'EXCHANGE_NOTHING_NEW'; END IF;

  RETURN jsonb_build_object(
    'returnRequest', p_return_lines,
    'lines', v_refund->'lines',
    'returned', (v_refund->>'amount')::numeric,
    'newItems', v_items,
    'newTotal', v_total,
    'difference', v_total - (v_refund->>'amount')::numeric
  );
END;
$function$;

-- ─── Performing an exchange ──────────────────────────────────────────────────

-- p_plan: from pos_exchange_plan (the new items keep the prices it gave them). p_payment_method and p_tendered are
-- for a positive difference; cash may be tendered with change. Without p_approval_id a negative difference is refused.
CREATE OR REPLACE FUNCTION public.pos_exchange_sale(
  p_tenant_id UUID, p_transaction_id UUID, p_number TEXT, p_plan JSONB, p_payment_method TEXT, p_tendered NUMERIC,
  p_reason TEXT, p_requested_by UUID, p_decided_by UUID, p_approval_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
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
$function$;

-- ─── Approvals: an exchange that pays money back ─────────────────────────────

-- For 'exchange', p_lines carries the request: {returnLines, newItems, number}.
CREATE OR REPLACE FUNCTION public.pos_request_approval(p_tenant_id uuid, p_transaction_id uuid, p_action text, p_reason text,
                                                       p_requested_by uuid, p_amount numeric, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $function$
DECLARE
  t public.transactions%ROWTYPE;
  v_plan JSONB;
  v_amount NUMERIC;
  v_row public.transaction_approvals%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 10 THEN RAISE EXCEPTION 'Reason must be at least 10 characters'; END IF;

  IF p_action = 'void' THEN
    IF t.status <> 'completed' THEN RAISE EXCEPTION 'Can only request approval for completed transactions'; END IF;
    IF COALESCE(t.refund_amount, 0) > 0 THEN RAISE EXCEPTION 'VOID_AFTER_REFUND'; END IF;
    IF t.exchange_credit > 0 THEN RAISE EXCEPTION 'VOID_EXCHANGE_SALE'; END IF;
    IF NOT public.pos_void_allowed(t.id) THEN RAISE EXCEPTION 'VOID_WINDOW_CLOSED'; END IF;
  ELSIF p_action = 'refund' THEN
    v_plan := public.pos_refund_plan(t.id, p_lines, p_amount);
    v_amount := (v_plan->>'amount')::numeric;
  ELSIF p_action = 'exchange' THEN
    v_plan := public.pos_exchange_plan(t.id, p_lines->'returnLines', p_lines->'newItems')
              || jsonb_build_object('number', p_lines->>'number');
    IF (v_plan->>'difference')::numeric >= 0 THEN RAISE EXCEPTION 'EXCHANGE_NO_APPROVAL_NEEDED'; END IF;
    IF p_lines->>'number' IS NULL THEN RAISE EXCEPTION 'EXCHANGE_NO_NUMBER'; END IF;
    v_amount := -(v_plan->>'difference')::numeric;
  ELSE
    RAISE EXCEPTION 'Unsupported approval action: %', p_action;
  END IF;

  BEGIN
    INSERT INTO public.transaction_approvals (tenant_id, outlet_id, transaction_id, shift_id, action_type, requested_by,
                                              status, reason, amount, details, requested_at)
      VALUES (p_tenant_id, t.outlet_id, t.id, t.shift_id, p_action, p_requested_by, 'pending', p_reason,
              v_amount, v_plan, now())
      RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A pending approval request already exists for this transaction';
  END;

  PERFORM public.ledger_append(t.id, 'APPROVAL_REQUESTED', p_requested_by, now(), 'approval:' || v_row.id::text,
    jsonb_build_object('approvalId', v_row.id, 'action', p_action, 'amount', v_row.amount, 'lines', v_plan->'lines'),
    p_reason, NULL);

  RETURN to_jsonb(v_row);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pos_decide_approval(p_tenant_id uuid, p_approval_id uuid, p_decided_by uuid, p_approve boolean, p_note text)
RETURNS jsonb
LANGUAGE plpgsql
AS $function$
DECLARE
  a public.transaction_approvals%ROWTYPE;
  v_prev TEXT;
  v_refund JSONB;
BEGIN
  SELECT * INTO a FROM public.transaction_approvals WHERE id = p_approval_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Approval request not found'; END IF;
  IF a.status <> 'pending' THEN RAISE EXCEPTION 'Approval request is not pending'; END IF;
  IF NOT p_approve THEN
    -- The reason for a rejection is kept in the sale's history (the event below).
    UPDATE public.transaction_approvals
      SET status = 'rejected', approved_by = p_decided_by, decided_at = now()
      WHERE id = a.id;
    PERFORM public.ledger_append(a.transaction_id, 'APPROVAL_REJECTED', p_decided_by, now(), 'approval:' || a.id::text,
      jsonb_build_object('approvalId', a.id, 'action', a.action_type), p_note, NULL);
    RETURN jsonb_build_object('status', 'rejected', 'action', a.action_type);
  END IF;
  UPDATE public.transaction_approvals
    SET status = 'approved', approved_by = p_decided_by, decided_at = now(), pin_verified_at = now()
    WHERE id = a.id;
  IF a.action_type = 'void' THEN
    IF (SELECT COALESCE(refund_amount, 0) FROM public.transactions WHERE id = a.transaction_id) > 0 THEN
      RAISE EXCEPTION 'VOID_AFTER_REFUND';
    END IF;
    IF (SELECT exchange_credit FROM public.transactions WHERE id = a.transaction_id) > 0 THEN
      RAISE EXCEPTION 'VOID_EXCHANGE_SALE';
    END IF;
    IF NOT public.pos_void_allowed(a.transaction_id) THEN RAISE EXCEPTION 'VOID_WINDOW_CLOSED'; END IF;
    v_prev := public.pos_void_sale(p_tenant_id, a.transaction_id, a.reason, p_decided_by, a.id::text);
    IF v_prev = 'completed' THEN
      PERFORM public.pos_reverse_loyalty(a.transaction_id, p_decided_by, true);
    ELSE
      RAISE EXCEPTION 'Can only void completed transactions';
    END IF;
    RETURN jsonb_build_object('status', 'approved', 'action', 'void', 'previousStatus', v_prev);
  END IF;
  IF a.action_type = 'exchange' THEN
    RETURN jsonb_build_object('status', 'approved', 'action', 'exchange',
      'exchange', public.pos_exchange_sale(p_tenant_id, a.transaction_id, a.details->>'number', a.details, NULL, NULL,
                                           a.reason, a.requested_by, p_decided_by, a.id));
  END IF;
  v_refund := public.pos_refund_sale(p_tenant_id, a.transaction_id, a.details->'lines',
    CASE WHEN jsonb_array_length(COALESCE(a.details->'lines', '[]'::jsonb)) = 0 THEN a.amount END,
    a.reason, a.requested_by, p_decided_by, a.id);
  RETURN jsonb_build_object('status', 'approved', 'action', 'refund', 'refund', v_refund);
END;
$function$;

-- ─── The drawer counts only cash that came in ────────────────────────────────

CREATE OR REPLACE FUNCTION public.shift_cash_sales(p_shift_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE SECURITY DEFINER
AS $function$
  SELECT COALESCE(SUM(t.total_amount - t.exchange_credit), 0)
  FROM public.transactions t
  WHERE t.shift_id = p_shift_id
    AND t.payment_method = 'cash'
    AND t.status IN ('completed', 'refunded');
$function$;

-- ─── Reconciliation: returned items pay part of an exchange sale ─────────────

DO $$
DECLARE v_def TEXT;
BEGIN
  v_def := pg_get_functiondef('public.reconcile_tenant(uuid)'::regprocedure);
  IF position('t.exchange_credit' IN v_def) = 0 THEN
    v_def := replace(v_def,
      'COALESCE((SELECT SUM(p.amount) FROM public.payments p WHERE p.transaction_id = t.id AND p.status = ''paid''), 0) AS paid',
      't.exchange_credit + COALESCE((SELECT SUM(p.amount) FROM public.payments p WHERE p.transaction_id = t.id AND p.status = ''paid''), 0) AS paid');
    IF position('t.exchange_credit' IN v_def) = 0 THEN RAISE EXCEPTION 'reconcile_tenant was not as expected'; END IF;
    EXECUTE v_def;
  END IF;
END $$;

-- ─── Trial store reset: exchanges go first ───────────────────────────────────

DO $$
DECLARE v_def TEXT;
BEGIN
  v_def := pg_get_functiondef('public.pos_reset_trial_tenant(uuid)'::regprocedure);
  IF position('transaction_exchanges' IN v_def) = 0 THEN
    v_def := replace(v_def,
      '  DELETE FROM public.transaction_refund_items WHERE tenant_id = p_tenant_id;',
      '  DELETE FROM public.transaction_exchanges WHERE tenant_id = p_tenant_id;
  DELETE FROM public.transaction_refund_items WHERE tenant_id = p_tenant_id;');
    IF position('transaction_exchanges' IN v_def) = 0 THEN RAISE EXCEPTION 'pos_reset_trial_tenant was not as expected'; END IF;
    EXECUTE v_def;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.pos_refund_sale(UUID, UUID, JSONB, NUMERIC, TEXT, UUID, UUID, UUID, NUMERIC, BOOLEAN),
  public.pos_exchange_plan(UUID, JSONB, JSONB),
  public.pos_exchange_sale(UUID, UUID, TEXT, JSONB, TEXT, NUMERIC, TEXT, UUID, UUID, UUID),
  public.transaction_exchanges_links()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_refund_sale(UUID, UUID, JSONB, NUMERIC, TEXT, UUID, UUID, UUID, NUMERIC, BOOLEAN),
  public.pos_exchange_plan(UUID, JSONB, JSONB),
  public.pos_exchange_sale(UUID, UUID, TEXT, JSONB, TEXT, NUMERIC, TEXT, UUID, UUID, UUID)
  TO service_role;
