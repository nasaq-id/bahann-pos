-- Stock opname: a service note waiting for its QRIS / transfer / e-wallet money is not added back.
--
-- 090 added back every unit on the outlet's open service notes when a product was counted, because a note's stock is
-- taken only when it is paid. But a note paid by QRIS, transfer or e-wallet stays open while the money is awaited, and
-- since 083 its checkout takes the stock at once (transactions.stock_reserved). Counting the shelf then added that
-- part back: 10 on the books, checkout waiting (9), shelf counted 9, posted 10, and confirming the payment took
-- nothing more. Found by an audit, shown by e2e/workshop/26-stock-opname.spec.ts.
--
-- opname_owed_by_notes gives, per product, what the outlet's open notes still owe the books: their units minus the
-- units of their checkouts that are waiting with the stock already taken. The count's trigger stamps it on the line,
-- and the count screen shows the same figure (stockOpname.get). A waiting checkout cancelled, voided or expired after
-- the count gives its stock back with a movement after the count, which posting keeps: the part is still on the
-- motor, owed by the note again.

BEGIN;

CREATE OR REPLACE FUNCTION public.opname_owed_by_notes(p_tenant_id UUID, p_outlet_id UUID, p_product_id UUID DEFAULT NULL)
RETURNS TABLE (product_id UUID, quantity INTEGER)
LANGUAGE sql
STABLE
AS $function$
  WITH on_notes AS (
    SELECT i.product_id, sum(i.quantity)::int AS qty
      FROM public.service_order_items i
      JOIN public.service_orders so ON so.id = i.service_order_id
     WHERE so.tenant_id = p_tenant_id AND so.outlet_id = p_outlet_id AND so.status = 'open'
       AND i.product_id IS NOT NULL AND (p_product_id IS NULL OR i.product_id = p_product_id)
     GROUP BY i.product_id
  ), taken AS (
    SELECT ti.product_id, sum(ti.quantity)::int AS qty
      FROM public.transactions t
      JOIN public.service_orders so ON so.id = t.service_order_id
      JOIN public.transaction_items ti ON ti.transaction_id = t.id
     WHERE t.tenant_id = p_tenant_id AND so.outlet_id = p_outlet_id AND so.status = 'open'
       AND t.status = 'pending' AND t.stock_reserved
       AND ti.product_id IS NOT NULL AND (p_product_id IS NULL OR ti.product_id = p_product_id)
     GROUP BY ti.product_id
  )
  SELECT n.product_id, greatest(n.qty - COALESCE(k.qty, 0), 0)
    FROM on_notes n LEFT JOIN taken k ON k.product_id = n.product_id
   WHERE n.qty - COALESCE(k.qty, 0) > 0;
$function$;

CREATE OR REPLACE FUNCTION public.stock_opname_lines_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
DECLARE
  v_row    public.stock_opname_lines%ROWTYPE;
  v_status TEXT;
  v_tenant UUID;
  v_outlet UUID;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  SELECT status, tenant_id, outlet_id INTO v_status, v_tenant, v_outlet
    FROM public.stock_opnames WHERE id = v_row.opname_id;
  IF v_tenant IS DISTINCT FROM v_row.tenant_id THEN
    RAISE EXCEPTION 'OPNAME_TENANT_MISMATCH';
  END IF;
  IF v_status IS DISTINCT FROM 'counting' THEN
    RAISE EXCEPTION 'OPNAME_NOT_OPEN';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  -- A (re)count is stamped by the database clock, the one stock_movements.created_at uses, so posting compares like
  -- with like whatever the app server's clock says; with it, what the outlet's open notes still owe of the product then.
  -- Posting fills only the result columns and keeps both.
  IF TG_OP = 'INSERT' OR NEW.counted IS DISTINCT FROM OLD.counted THEN
    NEW.counted_at := clock_timestamp();
    SELECT COALESCE(sum(w.quantity), 0)::int INTO NEW.reserved_at_count
      FROM public.opname_owed_by_notes(v_row.tenant_id, v_outlet, v_row.product_id) w;
  ELSE
    NEW.counted_at := OLD.counted_at;
    NEW.reserved_at_count := OLD.reserved_at_count;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.opname_owed_by_notes(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.opname_owed_by_notes(UUID, UUID, UUID) TO service_role;
REVOKE ALL ON FUNCTION public.stock_opname_lines_guard() FROM PUBLIC, anon, authenticated;

COMMIT;
