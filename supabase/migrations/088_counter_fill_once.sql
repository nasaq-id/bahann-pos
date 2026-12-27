-- 088: an offline stock fill counts once, whatever happens between applying it and marking it done.
--
-- An offline fill (stock.fillAtCounter with a fill id, or the station's stock.fill operation) is claimed in
-- offline_ops, applied, then marked done in a separate statement. If the server stopped in between, the claim is
-- taken over after two minutes and the fill applied again: the goods were counted twice (finding F12 of
-- docs/ACID_AUDIT_REPORT.md, harmless for every other operation, which repeats without effect).
--
-- The fill id now travels to the database as the movement's reference_id: stock_record_movement returns the
-- movement already recorded under that id instead of applying it again, and a unique index refuses a second one
-- should two attempts ever race. Called without a reference id it behaves as before; the old signature is dropped
-- in the same transaction so the API call is not ambiguous (named arguments reach the new one, its last argument
-- has a default).

BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS stock_movements_counter_fill_once
  ON public.stock_movements (tenant_id, reference_id)
  WHERE reference_type = 'counter_fill' AND reference_id IS NOT NULL;

DROP FUNCTION IF EXISTS public.stock_record_movement(UUID, UUID, UUID, INTEGER, INTEGER, UUID, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.stock_record_movement(
  p_tenant_id      UUID,
  p_outlet_id      UUID,
  p_product_id     UUID,
  p_in             INTEGER,
  p_out            INTEGER,
  p_user_id        UUID,
  p_reference_type TEXT DEFAULT NULL,
  p_reason         TEXT DEFAULT NULL,
  p_reference_id   UUID DEFAULT NULL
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
  IF p_reference_type IS NOT NULL AND p_reference_type NOT IN ('receive', 'adjustment', 'counter_fill') THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;
  IF p_reference_type = 'counter_fill' AND p_out <> 0 THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;
  -- Only a fill carries its own id; the warehouse screens never send one.
  IF p_reference_id IS NOT NULL AND p_reference_type IS DISTINCT FROM 'counter_fill' THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;

  IF p_reference_id IS NOT NULL THEN
    RETURN QUERY
      SELECT m.previous_stock, m.new_stock FROM public.stock_movements m
      WHERE m.tenant_id = p_tenant_id AND m.reference_type = 'counter_fill' AND m.reference_id = p_reference_id
      LIMIT 1;
    IF FOUND THEN
      RETURN;
    END IF;
  END IF;

  SELECT * INTO r FROM public.stock_apply(p_tenant_id, p_outlet_id, p_product_id,
    (now() AT TIME ZONE 'Asia/Jakarta')::date, p_in, p_out, 0, false, true, p_user_id,
    p_reference_type, p_reference_id, nullif(left(btrim(coalesce(p_reason, '')), 200), ''));

  RETURN QUERY SELECT r.previous_stock, r.new_stock;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_record_movement(UUID, UUID, UUID, INTEGER, INTEGER, UUID, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_record_movement(UUID, UUID, UUID, INTEGER, INTEGER, UUID, TEXT, TEXT, UUID) TO service_role;

COMMIT;
