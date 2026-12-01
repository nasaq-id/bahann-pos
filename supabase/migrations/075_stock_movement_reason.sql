-- 075_stock_movement_reason.sql
--
-- The stock page records why stock went in or out (asked 1 Dec 2026, with the page's redesign). It used to send only
-- the quantities, so an adjustment's reason ("rusak", "hilang") was dropped. stock_record_movement now takes:
--
--   p_reference_type   'receive' (goods in) or 'adjustment' (taken out by hand); kept on stock_movements.reference_type
--   p_reason           the reason or note (supplier, invoice, "rusak"…); kept on stock_movements.reason
--
-- Both default to null, so callers that send only the quantities keep working. The old six-argument version is
-- dropped in the same transaction: two versions would make the API's call ambiguous.

BEGIN;

DROP FUNCTION IF EXISTS public.stock_record_movement(UUID, UUID, UUID, INTEGER, INTEGER, UUID);

CREATE OR REPLACE FUNCTION public.stock_record_movement(
  p_tenant_id      UUID,
  p_outlet_id      UUID,
  p_product_id     UUID,
  p_in             INTEGER,
  p_out            INTEGER,
  p_user_id        UUID,
  p_reference_type TEXT DEFAULT NULL,
  p_reason         TEXT DEFAULT NULL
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
  IF p_reference_type IS NOT NULL AND p_reference_type NOT IN ('receive', 'adjustment') THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;

  SELECT * INTO r FROM public.stock_apply(p_tenant_id, p_outlet_id, p_product_id,
    (now() AT TIME ZONE 'Asia/Jakarta')::date, p_in, p_out, 0, false, true, p_user_id,
    p_reference_type, NULL, nullif(left(btrim(coalesce(p_reason, '')), 200), ''));

  RETURN QUERY SELECT r.previous_stock, r.new_stock;
END;
$function$;

REVOKE ALL ON FUNCTION public.stock_record_movement(UUID, UUID, UUID, INTEGER, INTEGER, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stock_record_movement(UUID, UUID, UUID, INTEGER, INTEGER, UUID, TEXT, TEXT) TO service_role;

COMMIT;
