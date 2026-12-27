-- 086: stock filled in from the cashier screen.
--
-- A tracked product is sold only from stock that was counted: one with no stock at the outlet, or none ever
-- recorded, has to be filled in first. Any cashier may do that from the quick cashier or the service note
-- (`stock.fillAtCounter`, the station's `stock.fill` operation), online or offline. The movement is kept apart
-- from the warehouse's own goods in as reference_type 'counter_fill', so the stock history names it and the
-- owner's notices list every one with who did it.
--
-- Only stock_record_movement changes: it accepts 'counter_fill' next to 'receive' and 'adjustment'. Same
-- signature, so the API call stays unambiguous and nothing else needs a grant.

BEGIN;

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
  IF p_reference_type IS NOT NULL AND p_reference_type NOT IN ('receive', 'adjustment', 'counter_fill') THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;
  -- A fill from the counter only ever brings goods in.
  IF p_reference_type = 'counter_fill' AND p_out <> 0 THEN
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
