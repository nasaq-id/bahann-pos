-- 068_reconciliation.sql
--
-- A nightly check that the projections still agree with their sources (docs/ACID_AUDIT_REPORT.md section 5.7):
--   daily_sales   = the sold items of completed and refunded sales, per product, outlet and business day
--   stock         = the last movement's new_stock is the current level, and each movement starts where the one
--                   before it ended (a gap means stock changed outside stock_apply)
--   payments      = a completed or refunded sale has paid payments covering its total
--   history       = the latest event's snapshot has the sale's current status
--   refunds       = a sale's refund_amount is the sum of its refund records
-- reconcile_tenant returns the differences (at most 20 per check); reconcile_all runs it for every tenant with
-- sales and keeps the result in reconciliation_runs. It reads only; it never repairs anything.
--
-- The stock, payment, history and refund checks cover data from 2026-11-29 10:00 UTC, when the atomic sale,
-- checkout, refund and stock-history code (migrations 061-067) was all deployed. Older rows were written by the
-- previous code and are not expected to meet these rules.

CREATE TABLE IF NOT EXISTS public.reconciliation_runs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  tenant_id   UUID NOT NULL REFERENCES public.tenants(id),
  issue_count INTEGER NOT NULL CHECK (issue_count >= 0),
  issues      JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS reconciliation_runs_tenant_run ON public.reconciliation_runs (tenant_id, run_at DESC);
ALTER TABLE public.reconciliation_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reconciliation_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.reconciliation_runs TO service_role;

CREATE OR REPLACE FUNCTION public.reconcile_tenant(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
AS $function$
DECLARE
  v_since CONSTANT TIMESTAMPTZ := '2026-11-29 10:00:00+00';
  v_issues JSONB := '[]'::jsonb;
BEGIN
  -- daily_sales against the sales themselves
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'daily_sales', 'productId', x.product_id, 'outletId', x.outlet_id,
             'day', x.d, 'expectedQty', x.q, 'storedQty', x.stored_q, 'expectedRevenue', x.r, 'storedRevenue', x.stored_r))
    FROM (
      SELECT s.product_id, s.outlet_id, s.d, s.q, s.r, ds.quantity_sold AS stored_q, ds.revenue AS stored_r
      FROM (
        SELECT ti.product_id, t.outlet_id, (t.created_at AT TIME ZONE 'Asia/Jakarta')::date AS d,
               SUM(ti.quantity) AS q, SUM(ti.line_total) AS r
        FROM public.transactions t JOIN public.transaction_items ti ON ti.transaction_id = t.id
        WHERE t.tenant_id = p_tenant_id AND t.status IN ('completed', 'refunded') AND ti.product_id IS NOT NULL
        GROUP BY 1, 2, 3
      ) s
      LEFT JOIN public.daily_sales ds ON ds.product_id = s.product_id AND ds.outlet_id = s.outlet_id AND ds.sale_date = s.d
      WHERE ds.id IS NULL OR ds.quantity_sold <> s.q OR abs(COALESCE(ds.revenue, 0) - s.r) > 0.5
      LIMIT 20
    ) x), '[]'::jsonb);

  -- stock: each movement starts where the previous one ended
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'stock_chain', 'productId', x.product_id, 'outletId', x.outlet_id,
             'movementId', x.id, 'previousEnded', x.prev_new, 'thisStarted', x.previous_stock, 'at', x.created_at))
    FROM (
      SELECT * FROM (
        SELECT m.id, m.product_id, m.outlet_id, m.previous_stock, m.created_at,
               lag(m.new_stock) OVER (PARTITION BY m.product_id, m.outlet_id ORDER BY m.created_at, m.id) AS prev_new
        FROM public.stock_movements m
        WHERE m.tenant_id = p_tenant_id AND m.created_at >= v_since
      ) c
      WHERE c.prev_new IS NOT NULL AND c.prev_new <> c.previous_stock
      LIMIT 20
    ) x), '[]'::jsonb);

  -- stock: the last movement is the current level
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'stock_level', 'productId', x.product_id, 'outletId', x.outlet_id,
             'lastMovement', x.new_stock, 'currentLevel', x.level))
    FROM (
      SELECT lm.product_id, lm.outlet_id, lm.new_stock,
             (SELECT d.stock_akhir FROM public.daily_stock d WHERE d.product_id = lm.product_id AND d.outlet_id = lm.outlet_id
              ORDER BY d.stock_date DESC LIMIT 1) AS level
      FROM (
        SELECT DISTINCT ON (m.product_id, m.outlet_id) m.product_id, m.outlet_id, m.new_stock
        FROM public.stock_movements m
        WHERE m.tenant_id = p_tenant_id AND m.created_at >= v_since
        ORDER BY m.product_id, m.outlet_id, m.created_at DESC, m.id DESC
      ) lm
    ) x
    WHERE x.level IS DISTINCT FROM x.new_stock
    LIMIT 20), '[]'::jsonb);

  -- payments cover every finished sale
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'payments', 'transactionId', x.id, 'number', x.transaction_id,
             'total', x.total_amount, 'paid', x.paid))
    FROM (
      SELECT t.id, t.transaction_id, t.total_amount,
             COALESCE((SELECT SUM(p.amount) FROM public.payments p WHERE p.transaction_id = t.id AND p.status = 'paid'), 0) AS paid
      FROM public.transactions t
      WHERE t.tenant_id = p_tenant_id AND t.status IN ('completed', 'refunded') AND t.created_at >= v_since
    ) x
    WHERE x.paid < x.total_amount
    LIMIT 20), '[]'::jsonb);

  -- the history ends in the sale's current status
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'history', 'transactionId', x.id, 'number', x.transaction_id,
             'status', x.status, 'historyStatus', x.last_status))
    FROM (
      SELECT t.id, t.transaction_id, t.status,
             (SELECT e.snapshot->>'status' FROM public.transaction_events e WHERE e.transaction_id = t.id ORDER BY e.seq DESC LIMIT 1) AS last_status
      FROM public.transactions t
      WHERE t.tenant_id = p_tenant_id AND t.created_at >= v_since
    ) x
    WHERE x.last_status IS DISTINCT FROM x.status
    LIMIT 20), '[]'::jsonb);

  -- refunded amounts match the refund records
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'refunds', 'transactionId', x.id, 'number', x.transaction_id,
             'refundAmount', x.refund_amount, 'refundRecords', x.recorded))
    FROM (
      SELECT t.id, t.transaction_id, t.refund_amount,
             COALESCE((SELECT SUM(r.amount) FROM public.transaction_refunds r WHERE r.transaction_id = t.id), 0) AS recorded
      FROM public.transactions t
      WHERE t.tenant_id = p_tenant_id AND t.created_at >= v_since AND (t.refund_amount IS NOT NULL OR t.status = 'refunded')
    ) x
    WHERE COALESCE(x.refund_amount, 0) <> x.recorded
    LIMIT 20), '[]'::jsonb);

  RETURN v_issues;
END;
$function$;

-- Runs the check for every tenant with sales and keeps each result; returns how many tenants had differences.
CREATE OR REPLACE FUNCTION public.reconcile_all()
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  t RECORD;
  v_issues JSONB;
  v_checked INTEGER := 0;
  v_with_issues INTEGER := 0;
BEGIN
  FOR t IN SELECT DISTINCT tenant_id FROM public.transactions LOOP
    v_issues := public.reconcile_tenant(t.tenant_id);
    INSERT INTO public.reconciliation_runs (tenant_id, issue_count, issues)
      VALUES (t.tenant_id, jsonb_array_length(v_issues), v_issues);
    v_checked := v_checked + 1;
    IF jsonb_array_length(v_issues) > 0 THEN v_with_issues := v_with_issues + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('tenantsChecked', v_checked, 'tenantsWithIssues', v_with_issues);
END;
$function$;

REVOKE ALL ON FUNCTION public.reconcile_tenant(UUID), public.reconcile_all() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_tenant(UUID), public.reconcile_all() TO service_role;
