-- 064_atomic_approvals_refunds.sql
--
-- Void and refund requests and their approval, each in one database transaction (docs/ACID_AUDIT_REPORT.md F3, F5,
-- decisions 1 and 8):
--
--   pos_request_approval  a cashier asks to void or refund a sale; one pending request per sale (unique index)
--   pos_decide_approval   an approver approves or rejects it: the request row is locked, so it is decided once;
--                         approving runs the void or the refund in the same transaction
--   pos_refund_sale       a refund: whole sale, chosen items (each returned to stock or not), or an amount only;
--                         several partial refunds up to what is left; recorded on the day it is made, in the shift
--                         whose drawer pays it out
--
-- Rules:
--   * Void only on the sale's business day while its shift is still open; after that it is a refund.
--   * A sale that was partly refunded cannot be voided (the void would return the refunded stock again).
--   * A refund never exceeds what is left of the sale; an item never beyond what was sold minus earlier refunds.
--   * The sale keeps its day in the reports; refunds count on the day they are made (get_sales_* below).
--   * A sale fully refunded becomes 'refunded' and gives back its stamp; a partial refund leaves the stamp.
--   * Cash refunds come out of the open shift of the cashier who asked for it (or the approver's), not out of the
--     shift that made the sale, which may be closed.
-- The approver's PIN and permissions are checked by the app before calling.

-- ─── Refund records ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.transaction_refunds (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES public.tenants(id),
  transaction_id UUID NOT NULL REFERENCES public.transactions(id),
  approval_id    UUID UNIQUE REFERENCES public.transaction_approvals(id),
  amount         NUMERIC(15,2) NOT NULL CHECK (amount > 0),
  -- The part paid back from the cash drawer (the sale was paid in cash).
  cash_amount    NUMERIC(15,2) NOT NULL DEFAULT 0 CHECK (cash_amount >= 0 AND cash_amount <= amount),
  payment_method TEXT NOT NULL,
  reason         TEXT NOT NULL CHECK (length(btrim(reason)) > 0),
  requested_by   UUID REFERENCES public.users(id),
  refunded_by    UUID NOT NULL REFERENCES public.users(id),
  shift_id       UUID REFERENCES public.shifts(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transaction_refunds_transaction ON public.transaction_refunds (transaction_id);
CREATE INDEX IF NOT EXISTS transaction_refunds_tenant_created ON public.transaction_refunds (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS transaction_refunds_shift ON public.transaction_refunds (shift_id) WHERE shift_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.transaction_refund_items (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES public.tenants(id),
  refund_id           UUID NOT NULL REFERENCES public.transaction_refunds(id),
  transaction_item_id UUID NOT NULL REFERENCES public.transaction_items(id),
  product_id          UUID REFERENCES public.products(id),
  quantity            INTEGER NOT NULL CHECK (quantity > 0),
  amount              NUMERIC(15,2) NOT NULL CHECK (amount >= 0),
  restock             BOOLEAN NOT NULL
);
CREATE INDEX IF NOT EXISTS transaction_refund_items_item ON public.transaction_refund_items (transaction_item_id);

ALTER TABLE public.transaction_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transaction_refund_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.transaction_refunds, public.transaction_refund_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.transaction_refunds, public.transaction_refund_items TO service_role;

-- What the request asked for (refund lines), kept with the request.
ALTER TABLE public.transaction_approvals ADD COLUMN IF NOT EXISTS details JSONB;
-- One open request per sale: a void and a refund cannot wait side by side.
CREATE UNIQUE INDEX IF NOT EXISTS transaction_approvals_one_pending
  ON public.transaction_approvals (transaction_id) WHERE status = 'pending';

ALTER TABLE public.transaction_events DROP CONSTRAINT IF EXISTS transaction_events_event_type_check;
ALTER TABLE public.transaction_events ADD CONSTRAINT transaction_events_event_type_check CHECK (event_type IN (
  'SALE_CREATED', 'SALE_COMPLETED', 'SALE_VOIDED', 'STOCK_SHORTAGE', 'LEGACY_SNAPSHOT',
  'PAYMENT_RECORDED', 'PAYMENT_CONFIRMED', 'LOYALTY_PENDING', 'PROMO_APPLIED',
  'APPROVAL_REQUESTED', 'APPROVAL_REJECTED', 'REFUND_ISSUED'));

-- ─── Rules ───────────────────────────────────────────────────────────────────

-- A void is allowed on the sale's business day while its shift is open.
CREATE OR REPLACE FUNCTION public.pos_void_allowed(p_transaction_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $function$
  SELECT (t.created_at AT TIME ZONE 'Asia/Jakarta')::date = (now() AT TIME ZONE 'Asia/Jakarta')::date
     AND (t.shift_id IS NULL OR EXISTS (SELECT 1 FROM public.shifts s WHERE s.id = t.shift_id AND s.status = 'open'))
  FROM public.transactions t WHERE t.id = p_transaction_id;
$function$;

-- Works out a refund: p_lines [{itemId, quantity, restock}] or an amount only (p_lines null). Each line is worth its
-- share of what the customer paid (sale-level discounts spread over the lines); the refund that leaves nothing
-- returns exactly what is left, so rounding never strands a rupiah. Raises when it asks for more than is left.
CREATE OR REPLACE FUNCTION public.pos_refund_plan(p_transaction_id UUID, p_lines JSONB, p_amount NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
AS $function$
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
      'amount', round(l.unit_price * l.quantity * v_ratio, 2));
    v_amount := v_amount + round(l.unit_price * l.quantity * v_ratio, 2);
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
$function$;

-- ─── Refund ──────────────────────────────────────────────────────────────────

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
        PERFORM public.stock_apply(p_tenant_id, t.outlet_id, (x->>'productId')::uuid, v_today, 0, 0, (x->>'quantity')::int, true, false);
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

-- Takes back a sale's stamp and returns a voucher it used; a voided note sale also cancels its note. In a savepoint:
-- a failure records LOYALTY_PENDING and leaves the void or refund in place.
CREATE OR REPLACE FUNCTION public.pos_reverse_loyalty(p_transaction_id UUID, p_actor_id UUID, p_void BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
AS $function$
DECLARE
  t public.transactions%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;
  IF t.customer_id IS NULL AND t.service_order_id IS NULL AND t.voucher_id IS NULL THEN
    RETURN;
  END IF;
  BEGIN
    PERFORM public.loyalty_reverse_sale(t.id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.ledger_append(t.id, 'LOYALTY_PENDING', p_actor_id, now(), 'reverse:' || t.transaction_id,
      jsonb_build_object('error', SQLERRM, 'reverse', true), NULL, NULL);
  END;
  IF p_void AND t.service_order_id IS NOT NULL THEN
    UPDATE public.service_orders
      SET status = 'cancelled', cancel_reason = 'Penjualan nota di-void', closed_at = now()
      WHERE id = t.service_order_id AND tenant_id = t.tenant_id AND status = 'paid';
  END IF;
END;
$function$;

-- ─── Requests and decisions ──────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.pos_request_approval(
  p_tenant_id UUID, p_transaction_id UUID, p_action TEXT, p_reason TEXT, p_requested_by UUID,
  p_amount NUMERIC, p_lines JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  t public.transactions%ROWTYPE;
  v_plan JSONB;
  v_row public.transaction_approvals%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 10 THEN RAISE EXCEPTION 'Reason must be at least 10 characters'; END IF;

  IF p_action = 'void' THEN
    IF t.status <> 'completed' THEN RAISE EXCEPTION 'Can only request approval for completed transactions'; END IF;
    IF COALESCE(t.refund_amount, 0) > 0 THEN RAISE EXCEPTION 'VOID_AFTER_REFUND'; END IF;
    IF NOT public.pos_void_allowed(t.id) THEN RAISE EXCEPTION 'VOID_WINDOW_CLOSED'; END IF;
  ELSIF p_action = 'refund' THEN
    v_plan := public.pos_refund_plan(t.id, p_lines, p_amount);
  ELSE
    RAISE EXCEPTION 'Unsupported approval action: %', p_action;
  END IF;

  BEGIN
    INSERT INTO public.transaction_approvals (tenant_id, outlet_id, transaction_id, shift_id, action_type, requested_by,
                                              status, reason, amount, details, requested_at)
      VALUES (p_tenant_id, t.outlet_id, t.id, t.shift_id, p_action, p_requested_by, 'pending', p_reason,
              (v_plan->>'amount')::numeric, v_plan, now())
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

CREATE OR REPLACE FUNCTION public.pos_decide_approval(
  p_tenant_id UUID, p_approval_id UUID, p_decided_by UUID, p_approve BOOLEAN, p_note TEXT
)
RETURNS JSONB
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
    IF NOT public.pos_void_allowed(a.transaction_id) THEN RAISE EXCEPTION 'VOID_WINDOW_CLOSED'; END IF;
    v_prev := public.pos_void_sale(p_tenant_id, a.transaction_id, a.reason, p_decided_by, a.id::text);
    IF v_prev = 'completed' THEN
      PERFORM public.pos_reverse_loyalty(a.transaction_id, p_decided_by, true);
    ELSE
      RAISE EXCEPTION 'Can only void completed transactions';
    END IF;
    RETURN jsonb_build_object('status', 'approved', 'action', 'void', 'previousStatus', v_prev);
  END IF;

  v_refund := public.pos_refund_sale(p_tenant_id, a.transaction_id, a.details->'lines',
    CASE WHEN jsonb_array_length(COALESCE(a.details->'lines', '[]'::jsonb)) = 0 THEN a.amount END,
    a.reason, a.requested_by, p_decided_by, a.id);
  RETURN jsonb_build_object('status', 'approved', 'action', 'refund', 'refund', v_refund);
END;
$function$;

-- ─── Shift cash: refunds come out of the drawer that paid them ───────────────

CREATE OR REPLACE FUNCTION public.shift_cash_refunds(p_shift_id UUID)
RETURNS NUMERIC
LANGUAGE sql
STABLE SECURITY DEFINER
AS $function$
  SELECT COALESCE(SUM(r.cash_amount), 0) FROM public.transaction_refunds r WHERE r.shift_id = p_shift_id;
$function$;

-- ─── Reports: a sale on its day, a refund on its day ─────────────────────────

CREATE OR REPLACE FUNCTION public.get_sales_summary(p_outlet_ids UUID[], p_start_date TIMESTAMPTZ, p_end_date TIMESTAMPTZ)
RETURNS TABLE (total_revenue NUMERIC, transaction_count BIGINT, total_items_sold BIGINT, total_cogs NUMERIC, uncosted_lines BIGINT)
LANGUAGE sql
STABLE SECURITY DEFINER
AS $function$
  WITH sales AS (
    SELECT
      COALESCE(SUM(t.total_amount), 0)     AS revenue,
      COUNT(t.id)                           AS cnt,
      COALESCE(SUM(ti.qty), 0)              AS qty,
      COALESCE(SUM(ti.cogs), 0)             AS cogs,
      COALESCE(SUM(ti.uncosted), 0)         AS uncosted
    FROM public.transactions t
    LEFT JOIN (
      SELECT transaction_id, SUM(quantity) AS qty, SUM(quantity * unit_cost) AS cogs,
             COUNT(*) FILTER (WHERE unit_cost IS NULL) AS uncosted
      FROM public.transaction_items GROUP BY transaction_id
    ) ti ON ti.transaction_id = t.id
    WHERE t.status IN ('completed', 'refunded') AND t.outlet_id = ANY(p_outlet_ids)
      AND t.created_at >= p_start_date AND t.created_at <= p_end_date
  ), refund_rows AS (
    SELECT r.id, r.amount
    FROM public.transaction_refunds r
    JOIN public.transactions t ON t.id = r.transaction_id
    WHERE t.outlet_id = ANY(p_outlet_ids) AND r.created_at >= p_start_date AND r.created_at <= p_end_date
  ), refunds AS (
    SELECT
      (SELECT COALESCE(SUM(amount), 0) FROM refund_rows) AS amount,
      (SELECT COALESCE(SUM(ri.quantity), 0) FROM public.transaction_refund_items ri WHERE ri.refund_id IN (SELECT id FROM refund_rows)) AS qty,
      -- Returned to stock: its cost is no longer a cost of what was sold.
      (SELECT COALESCE(SUM(ri.quantity * i.unit_cost), 0) FROM public.transaction_refund_items ri
         JOIN public.transaction_items i ON i.id = ri.transaction_item_id
         WHERE ri.refund_id IN (SELECT id FROM refund_rows) AND ri.restock) AS cogs
  )
  SELECT s.revenue - r.amount, s.cnt, (s.qty - r.qty)::bigint, s.cogs - r.cogs, s.uncosted::bigint
  FROM sales s, refunds r;
$function$;

CREATE OR REPLACE FUNCTION public.get_sales_trend(p_outlet_ids UUID[], p_start_date TIMESTAMPTZ, p_end_date TIMESTAMPTZ)
RETURNS TABLE (sale_date DATE, revenue NUMERIC, items_sold BIGINT)
LANGUAGE sql
STABLE SECURITY DEFINER
AS $function$
  WITH moves AS (
    SELECT (t.created_at AT TIME ZONE 'Asia/Jakarta')::date AS d, t.total_amount AS revenue,
           COALESCE((SELECT SUM(quantity) FROM public.transaction_items i WHERE i.transaction_id = t.id), 0) AS qty
    FROM public.transactions t
    WHERE t.status IN ('completed', 'refunded') AND t.outlet_id = ANY(p_outlet_ids)
      AND t.created_at >= p_start_date AND t.created_at <= p_end_date
    UNION ALL
    SELECT (r.created_at AT TIME ZONE 'Asia/Jakarta')::date, -r.amount,
           -COALESCE((SELECT SUM(quantity) FROM public.transaction_refund_items ri WHERE ri.refund_id = r.id), 0)
    FROM public.transaction_refunds r
    JOIN public.transactions t ON t.id = r.transaction_id
    WHERE t.outlet_id = ANY(p_outlet_ids) AND r.created_at >= p_start_date AND r.created_at <= p_end_date
  )
  SELECT d, SUM(revenue), SUM(qty)::bigint FROM moves GROUP BY d ORDER BY d;
$function$;

CREATE OR REPLACE FUNCTION public.get_top_products(p_outlet_ids UUID[], p_start_date TIMESTAMPTZ, p_end_date TIMESTAMPTZ, p_limit INTEGER DEFAULT 5)
RETURNS TABLE (product_id UUID, product_name TEXT, product_sku TEXT, total_quantity BIGINT, total_revenue NUMERIC)
LANGUAGE sql
STABLE SECURITY DEFINER
AS $function$
  WITH moves AS (
    SELECT ti.product_id, ti.product_name, ti.product_sku, ti.quantity AS qty, ti.line_total AS revenue
    FROM public.transaction_items ti
    JOIN public.transactions t ON t.id = ti.transaction_id
    WHERE t.status IN ('completed', 'refunded') AND t.outlet_id = ANY(p_outlet_ids)
      AND t.created_at >= p_start_date AND t.created_at <= p_end_date
    UNION ALL
    SELECT i.product_id, i.product_name, i.product_sku, -ri.quantity, -ri.amount
    FROM public.transaction_refund_items ri
    JOIN public.transaction_refunds r ON r.id = ri.refund_id
    JOIN public.transaction_items i ON i.id = ri.transaction_item_id
    JOIN public.transactions t ON t.id = r.transaction_id
    WHERE t.outlet_id = ANY(p_outlet_ids) AND r.created_at >= p_start_date AND r.created_at <= p_end_date
  )
  SELECT product_id, product_name, product_sku, SUM(qty)::bigint, SUM(revenue)
  FROM moves
  GROUP BY product_id, product_name, product_sku
  HAVING SUM(qty) > 0
  ORDER BY SUM(qty) DESC
  LIMIT p_limit;
$function$;

-- ─── Permissions ─────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.pos_void_allowed(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_refund_plan(UUID, JSONB, NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_refund_sale(UUID, UUID, JSONB, NUMERIC, TEXT, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_reverse_loyalty(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_request_approval(UUID, UUID, TEXT, TEXT, UUID, NUMERIC, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_decide_approval(UUID, UUID, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shift_cash_refunds(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_sales_summary(UUID[], TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_sales_trend(UUID[], TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_top_products(UUID[], TIMESTAMPTZ, TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_void_allowed(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_refund_plan(UUID, JSONB, NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_refund_sale(UUID, UUID, JSONB, NUMERIC, TEXT, UUID, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_reverse_loyalty(UUID, UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_request_approval(UUID, UUID, TEXT, TEXT, UUID, NUMERIC, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_decide_approval(UUID, UUID, UUID, BOOLEAN, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.shift_cash_refunds(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_sales_summary(UUID[], TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_sales_trend(UUID[], TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_top_products(UUID[], TIMESTAMPTZ, TIMESTAMPTZ, INTEGER) TO service_role;
