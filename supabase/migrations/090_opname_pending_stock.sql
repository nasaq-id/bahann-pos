-- Stock opname: goods that left the shelf before it was counted are not taken twice.
--
-- Two cases the 089 count got wrong (found by an audit and shown by e2e/workshop/26-stock-opname.spec.ts):
--  1. A part already on an open service note. It is on the motor, not on the shelf, but its stock is taken only when
--     the note is paid. Counting the shelf (without it) and paying the note afterwards took it twice: 10 on the books,
--     1 on a note, 9 counted, posted 9, paid 8.
--  2. A sale made offline before the count that reaches the server after it. Its stock movement is stamped when it
--     arrives, so posting counted it as sold after the shelf was counted and took it off again.
--
-- Now:
--  * each counted line keeps reserved_at_count, the units of the product on the outlet's open service notes when it
--    was (re)counted (stamped by the same trigger, on the database clock), and posting adds them back: the books
--    keep what the notes still owe, and paying a note later brings the level to what is on the shelf;
--  * a sale movement recorded after the count is left out when its sale was made at or before the count (an offline
--    sale arriving late), unless the product was on that sale's service note when the shelf was counted (then it is
--    in reserved_at_count and its payment must come off).
-- A sale still waiting on a device when the count is posted cannot be seen; the count screen warns about devices
-- with sales or note operations not sent yet (device_sync_status, migration 067).

BEGIN;

ALTER TABLE public.stock_opname_lines
  ADD COLUMN IF NOT EXISTS reserved_at_count INTEGER NOT NULL DEFAULT 0 CHECK (reserved_at_count >= 0);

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
  -- with like whatever the app server's clock says; with it, what the outlet's open notes hold of the product then.
  -- Posting fills only the result columns and keeps both.
  IF TG_OP = 'INSERT' OR NEW.counted IS DISTINCT FROM OLD.counted THEN
    NEW.counted_at := clock_timestamp();
    SELECT COALESCE(sum(i.quantity), 0)::int INTO NEW.reserved_at_count
      FROM public.service_order_items i
      JOIN public.service_orders so ON so.id = i.service_order_id
      WHERE so.tenant_id = v_row.tenant_id AND so.outlet_id = v_outlet AND so.status = 'open'
        AND i.product_id = v_row.product_id;
  ELSE
    NEW.counted_at := OLD.counted_at;
    NEW.reserved_at_count := OLD.reserved_at_count;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stock_opname_post(p_tenant_id UUID, p_opname_id UUID, p_user_id UUID)
RETURNS TABLE (lines_count INTEGER, lines_changed INTEGER, units_in INTEGER, units_out INTEGER)
LANGUAGE plpgsql
AS $function$
DECLARE
  o        public.stock_opnames%ROWTYPE;
  l        RECORD;
  v_day    DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_level  INTEGER;
  v_has    BOOLEAN;
  v_since  INTEGER;
  v_target INTEGER;
  v_diff   INTEGER;
  r        RECORD;
  v_count  INTEGER := 0;
  v_change INTEGER := 0;
  v_in     INTEGER := 0;
  v_out    INTEGER := 0;
  v_note   TEXT;
BEGIN
  SELECT * INTO o FROM public.stock_opnames WHERE id = p_opname_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'OPNAME_NOT_FOUND';
  END IF;
  IF o.status <> 'counting' THEN
    RAISE EXCEPTION 'OPNAME_NOT_OPEN';
  END IF;
  v_note := left('Stock opname' || CASE WHEN nullif(btrim(coalesce(o.note, '')), '') IS NULL THEN ''
                                        ELSE ': ' || btrim(o.note) END, 200);

  -- In product order, so two posts touching the same products never wait on each other in a cycle.
  FOR l IN
    SELECT * FROM public.stock_opname_lines WHERE opname_id = o.id ORDER BY product_id
  LOOP
    -- The lock stock_apply takes, taken first so the level and what moved since the count are read under it.
    PERFORM pg_advisory_xact_lock(hashtextextended('daily_stock:' || o.outlet_id::text || ':' || l.product_id::text, 0));

    SELECT d.stock_akhir INTO v_level FROM public.daily_stock d
      WHERE d.tenant_id = p_tenant_id AND d.outlet_id = o.outlet_id AND d.product_id = l.product_id AND d.stock_date <= v_day
      ORDER BY d.stock_date DESC LIMIT 1;
    v_has := FOUND;
    v_level := COALESCE(v_level, 0);

    -- What moved after the shelf was counted, except a sale made before it that was recorded late (offline). A late
    -- sale of a part that was on its note at the count stays: that part is in reserved_at_count.
    SELECT COALESCE(sum(CASE WHEN m.movement_type IN ('IN', 'RETURN') THEN m.quantity ELSE -m.quantity END), 0)
      INTO v_since
      FROM public.stock_movements m
      LEFT JOIN public.transactions t
        ON m.reference_type = 'sale' AND t.id = m.reference_id AND t.tenant_id = m.tenant_id
      WHERE m.tenant_id = p_tenant_id AND m.outlet_id = o.outlet_id AND m.product_id = l.product_id
        AND m.created_at > l.counted_at
        AND NOT (
          t.id IS NOT NULL AND t.created_at <= l.counted_at
          AND NOT EXISTS (
            SELECT 1 FROM public.service_order_items i
            WHERE t.service_order_id IS NOT NULL AND i.service_order_id = t.service_order_id
              AND i.product_id = m.product_id AND i.created_at <= l.counted_at
          )
        );

    v_target := l.counted + l.reserved_at_count + v_since;
    v_diff := v_target - v_level;

    IF v_diff <> 0 OR NOT v_has THEN
      SELECT * INTO r FROM public.stock_apply(p_tenant_id, o.outlet_id, l.product_id, v_day,
        GREATEST(v_diff, 0), GREATEST(-v_diff, 0), 0, true, true, p_user_id, 'opname', o.id, v_note);
    END IF;

    UPDATE public.stock_opname_lines
      SET previous_stock = CASE WHEN v_has THEN v_level ELSE NULL END, new_stock = v_target, difference = v_diff
      WHERE id = l.id;

    v_count := v_count + 1;
    IF v_diff <> 0 THEN
      v_change := v_change + 1;
    END IF;
    v_in := v_in + GREATEST(v_diff, 0);
    v_out := v_out + GREATEST(-v_diff, 0);
  END LOOP;

  IF v_count = 0 THEN
    RAISE EXCEPTION 'OPNAME_EMPTY';
  END IF;

  UPDATE public.stock_opnames
    SET status = 'posted', posted_by = p_user_id, posted_at = now(),
        lines_count = v_count, lines_changed = v_change, units_in = v_in, units_out = v_out
    WHERE id = o.id;

  RETURN QUERY SELECT v_count, v_change, v_in, v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_opname_post(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_opname_post(UUID, UUID, UUID) TO service_role;
REVOKE ALL ON FUNCTION public.stock_opname_lines_guard() FROM PUBLIC, anon, authenticated;

COMMIT;
