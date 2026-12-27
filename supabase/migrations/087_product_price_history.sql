-- 087: every change of a product's selling price or cost, kept in the same transaction as the change.
--
-- product_price_history holds one row per change: the product (its id, SKU and name at the time, no foreign key,
-- so the row outlives the product), old and new selling price, old and new cost, who changed it (the session's
-- user and the real person behind an impersonation), why, from where ('product_form' or 'catalog_import', with
-- the import's batch id) and when. A BEFORE UPDATE trigger on products writes it, so no path that changes a price
-- can skip it; the app passes who / why / where in three helper columns of the same UPDATE, which the trigger
-- clears again so they never carry over to a later change.
--
-- Like transaction_events (062) it is append-only for every role; only a purge of a whole throwaway tenant with
-- SET LOCAL lakupos.ledger_purge = 'on' may delete rows.
--
-- price_change_notices / price_change_notices_unread give the owner's notices: one line per change made on the
-- product form, one line per import that changed prices (how many products).

BEGIN;

CREATE TABLE IF NOT EXISTS public.product_price_history (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES public.tenants(id),
  product_id     UUID NOT NULL,
  product_sku    TEXT,
  product_name   TEXT,
  old_price      NUMERIC,
  new_price      NUMERIC,
  old_cost       NUMERIC,
  new_cost       NUMERIC,
  changed_by     UUID,
  actor_user_id  UUID,
  reason         TEXT,
  source         TEXT NOT NULL DEFAULT 'other' CHECK (source IN ('product_form', 'catalog_import', 'other')),
  batch_id       UUID,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS product_price_history_tenant_created
  ON public.product_price_history (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS product_price_history_product
  ON public.product_price_history (product_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.product_price_history_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('lakupos.ledger_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'product_price_history is append-only: % is not allowed', TG_OP;
END;
$function$;

DROP TRIGGER IF EXISTS product_price_history_no_change ON public.product_price_history;
CREATE TRIGGER product_price_history_no_change
  BEFORE UPDATE OR DELETE ON public.product_price_history
  FOR EACH ROW EXECUTE FUNCTION public.product_price_history_append_only();
DROP TRIGGER IF EXISTS product_price_history_no_truncate ON public.product_price_history;
CREATE TRIGGER product_price_history_no_truncate
  BEFORE TRUNCATE ON public.product_price_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.product_price_history_append_only();

ALTER TABLE public.product_price_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_price_history FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON public.product_price_history FROM service_role;
GRANT SELECT, INSERT ON public.product_price_history TO service_role;

-- ─── Who / why / where, passed in the same UPDATE ────────────────────────────

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS price_change_by     UUID,
  ADD COLUMN IF NOT EXISTS price_change_actor  UUID,
  ADD COLUMN IF NOT EXISTS price_change_reason TEXT,
  ADD COLUMN IF NOT EXISTS price_change_source TEXT,
  ADD COLUMN IF NOT EXISTS price_change_batch  UUID;

CREATE OR REPLACE FUNCTION public.products_record_price_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.price IS DISTINCT FROM OLD.price OR NEW.cost_price IS DISTINCT FROM OLD.cost_price THEN
    INSERT INTO public.product_price_history (
      tenant_id, product_id, product_sku, product_name, old_price, new_price, old_cost, new_cost,
      changed_by, actor_user_id, reason, source, batch_id)
    VALUES (
      NEW.tenant_id, NEW.id, NEW.sku, NEW.name, OLD.price, NEW.price, OLD.cost_price, NEW.cost_price,
      NEW.price_change_by, COALESCE(NEW.price_change_actor, NEW.price_change_by),
      nullif(left(btrim(coalesce(NEW.price_change_reason, '')), 200), ''),
      CASE WHEN NEW.price_change_source IN ('product_form', 'catalog_import') THEN NEW.price_change_source
           ELSE 'other' END,
      NEW.price_change_batch);
  END IF;
  -- Never kept: the next change brings its own.
  NEW.price_change_by := NULL;
  NEW.price_change_actor := NULL;
  NEW.price_change_reason := NULL;
  NEW.price_change_source := NULL;
  NEW.price_change_batch := NULL;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS products_price_history ON public.products;
CREATE TRIGGER products_price_history
  BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_record_price_change();

-- ─── The owner's notices ─────────────────────────────────────────────────────

-- Newest first: each change from the product form (and any other path), and each import as one line.
CREATE OR REPLACE FUNCTION public.price_change_notices(p_tenant_id UUID, p_before TIMESTAMPTZ, p_limit INTEGER)
RETURNS TABLE (
  at TIMESTAMPTZ, id UUID, actor_id UUID, actor_name TEXT, product_name TEXT, product_count INTEGER,
  old_price NUMERIC, new_price NUMERIC, old_cost NUMERIC, new_cost NUMERIC, reason TEXT, source TEXT)
LANGUAGE sql
STABLE
AS $function$
  SELECT x.at, x.id, x.actor_id, u.name, x.product_name, x.product_count,
         x.old_price, x.new_price, x.old_cost, x.new_cost, x.reason, x.source
  FROM (
    SELECT h.created_at AS at, h.id, h.actor_user_id AS actor_id, h.product_name, 1 AS product_count,
           h.old_price, h.new_price, h.old_cost, h.new_cost, h.reason, h.source
    FROM public.product_price_history h
    WHERE h.tenant_id = p_tenant_id AND h.batch_id IS NULL
      AND (p_before IS NULL OR h.created_at < p_before)
    UNION ALL
    SELECT max(h.created_at), h.batch_id, (array_agg(h.actor_user_id))[1], NULL, count(*)::int,
           NULL, NULL, NULL, NULL, (array_agg(h.reason))[1], 'catalog_import'
    FROM public.product_price_history h
    WHERE h.tenant_id = p_tenant_id AND h.batch_id IS NOT NULL
    GROUP BY h.batch_id
    HAVING p_before IS NULL OR max(h.created_at) < p_before
  ) x
  LEFT JOIN public.users u ON u.id = x.actor_id
  ORDER BY x.at DESC
  LIMIT p_limit;
$function$;

CREATE OR REPLACE FUNCTION public.price_change_notices_unread(p_tenant_id UUID, p_user_id UUID, p_since TIMESTAMPTZ)
RETURNS INTEGER
LANGUAGE sql
STABLE
AS $function$
  SELECT count(DISTINCT coalesce(h.batch_id, h.id))::int
  FROM public.product_price_history h
  WHERE h.tenant_id = p_tenant_id
    AND h.actor_user_id IS DISTINCT FROM p_user_id
    AND (p_since IS NULL OR h.created_at > p_since);
$function$;

REVOKE ALL ON FUNCTION public.price_change_notices(UUID, TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.price_change_notices(UUID, TIMESTAMPTZ, INTEGER) TO service_role;
REVOKE ALL ON FUNCTION public.price_change_notices_unread(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.price_change_notices_unread(UUID, UUID, TIMESTAMPTZ) TO service_role;

COMMIT;
