-- 089: stock opname (a stock count) per outlet, posted in one transaction.
--
-- A count is opened for an outlet (one open count per outlet), the counted quantity of each product is typed in while
-- the store keeps selling, and posting sets every counted product to what was found:
--
--   stock_opnames        one count: outlet, status counting → posted | cancelled, who opened, posted or cancelled it
--   stock_opname_lines   per product: the quantity counted, the level the app showed when it was counted, when and by
--                        whom; on posting, the level before and after and the difference applied
--   stock_opname_post    posts a count: for each line, under the same per product/outlet lock as every other stock
--                        change, the new level is what was counted plus whatever moved after it was counted (a sale
--                        made after the shelf was counted is not undone), the difference goes through stock_apply
--                        as reference_type 'opname' with the count's id, so the stock history and the ledger chain
--                        hold it like any other change. A product never counted at the outlet gets its first row, even
--                        at 0, so the cashier screens stop asking to fill it.
--
-- Lines change only while their count is open (trigger), and a count is posted or cancelled once (row lock and
-- status check), so a double tap or a retry never applies a count twice. Service role only, as the other stock tables.

BEGIN;

CREATE TABLE IF NOT EXISTS public.stock_opnames (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id),
  outlet_id     UUID NOT NULL REFERENCES public.outlets(id),
  status        TEXT NOT NULL DEFAULT 'counting' CHECK (status IN ('counting', 'posted', 'cancelled')),
  note          TEXT CHECK (note IS NULL OR length(note) <= 300),
  created_by    UUID NOT NULL REFERENCES public.users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_by     UUID REFERENCES public.users(id),
  posted_at     TIMESTAMPTZ,
  cancelled_by  UUID REFERENCES public.users(id),
  cancelled_at  TIMESTAMPTZ,
  -- Filled when posted: products counted, products whose level changed, units added and taken out.
  lines_count   INTEGER,
  lines_changed INTEGER,
  units_in      INTEGER,
  units_out     INTEGER,
  CHECK ((status = 'posted') = (posted_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

-- One open count per outlet.
CREATE UNIQUE INDEX IF NOT EXISTS stock_opnames_one_open
  ON public.stock_opnames (tenant_id, outlet_id) WHERE status = 'counting';
CREATE INDEX IF NOT EXISTS stock_opnames_tenant_created ON public.stock_opnames (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.stock_opname_lines (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  opname_id       UUID NOT NULL REFERENCES public.stock_opnames(id),
  tenant_id       UUID NOT NULL REFERENCES public.tenants(id),
  product_id      UUID NOT NULL REFERENCES public.products(id),
  counted         INTEGER NOT NULL CHECK (counted >= 0 AND counted <= 999999),
  -- The level the app showed when the product was counted (null: never counted at the outlet), for the report.
  system_at_count INTEGER,
  counted_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  counted_by      UUID NOT NULL REFERENCES public.users(id),
  -- Filled when posted.
  previous_stock  INTEGER,
  new_stock       INTEGER,
  difference      INTEGER,
  UNIQUE (opname_id, product_id)
);
CREATE INDEX IF NOT EXISTS stock_opname_lines_tenant ON public.stock_opname_lines (tenant_id, opname_id);

ALTER TABLE public.stock_opnames ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_opname_lines ENABLE ROW LEVEL SECURITY;

-- A line belongs to its count's tenant and changes only while the count is open (posting fills the result columns
-- before it closes the count); counted_at is the database's time of the (re)count.
CREATE OR REPLACE FUNCTION public.stock_opname_lines_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
DECLARE
  v_row    public.stock_opname_lines%ROWTYPE;
  v_status TEXT;
  v_tenant UUID;
BEGIN
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  SELECT status, tenant_id INTO v_status, v_tenant FROM public.stock_opnames WHERE id = v_row.opname_id;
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
  -- with like whatever the app server's clock says. Posting fills only the result columns and keeps the stamp.
  IF TG_OP = 'INSERT' OR NEW.counted IS DISTINCT FROM OLD.counted THEN
    NEW.counted_at := clock_timestamp();
  ELSE
    NEW.counted_at := OLD.counted_at;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS stock_opname_lines_guard ON public.stock_opname_lines;
CREATE TRIGGER stock_opname_lines_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.stock_opname_lines
  FOR EACH ROW EXECUTE FUNCTION public.stock_opname_lines_guard();

-- A finished count stays as it was posted or cancelled.
CREATE OR REPLACE FUNCTION public.stock_opnames_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'counting' THEN
      RAISE EXCEPTION 'OPNAME_NOT_OPEN';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'counting' THEN
    RAISE EXCEPTION 'OPNAME_NOT_OPEN';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.outlet_id <> OLD.outlet_id THEN
    RAISE EXCEPTION 'OPNAME_NOT_OPEN';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS stock_opnames_guard ON public.stock_opnames;
CREATE TRIGGER stock_opnames_guard
  BEFORE UPDATE OR DELETE ON public.stock_opnames
  FOR EACH ROW EXECUTE FUNCTION public.stock_opnames_guard();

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

    SELECT COALESCE(sum(CASE WHEN m.movement_type IN ('IN', 'RETURN') THEN m.quantity ELSE -m.quantity END), 0)
      INTO v_since
      FROM public.stock_movements m
      WHERE m.tenant_id = p_tenant_id AND m.outlet_id = o.outlet_id AND m.product_id = l.product_id
        AND m.created_at > l.counted_at;

    v_target := l.counted + v_since;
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
REVOKE ALL ON FUNCTION public.stock_opnames_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.stock_opnames, public.stock_opname_lines FROM anon, authenticated;
GRANT ALL ON public.stock_opnames, public.stock_opname_lines TO service_role;

COMMIT;
