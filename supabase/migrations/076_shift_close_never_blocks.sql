-- 076_shift_close_never_blocks.sql
--
-- Closing a shift always ends it. Before, a count that did not match the expected cash left the shift
-- 'pending_approval' with closed_at NULL, and uq_shift_active (cashier, outlet, closed_at NULLS NOT DISTINCT) then
-- refused the cashier's next shift at that outlet until someone approved, with no screen to approve it on. As in
-- Square and Moka, the count is recorded with its difference and the drawer is closed; 'pending_approval' now means
-- "the owner has not looked at this difference yet", and approving it marks it checked.
--
-- Also: approving keeps the expected cash and close time recorded at the count instead of recomputing them later.

CREATE OR REPLACE FUNCTION public.submit_shift(p_shift_id uuid, p_actual_cash numeric, p_cashier_note text DEFAULT NULL::text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  v_sales numeric := public.shift_cash_sales(p_shift_id);
  v_refunds numeric := public.shift_cash_refunds(p_shift_id);
  v_expected numeric := public.compute_expected_cash(p_shift_id);
  v_diff numeric := p_actual_cash - v_expected;
BEGIN
  UPDATE public.shifts
  SET
    status = CASE WHEN v_diff = 0 THEN 'closed' ELSE 'pending_approval' END,
    cash_sales = v_sales,
    cash_refunds = v_refunds,
    expected_cash = v_expected,
    actual_cash = p_actual_cash,
    cashier_note = p_cashier_note,
    submitted_at = now(),
    closed_at = now()
  WHERE id = p_shift_id AND status = 'open';
END;
$function$;

CREATE OR REPLACE FUNCTION public.approve_shift(
  p_shift_id uuid,
  p_approver_id uuid,
  p_manager_note text DEFAULT NULL,
  p_action text DEFAULT 'approve'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  v_shift RECORD;
BEGIN
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id;

  IF v_shift IS NULL THEN
    RAISE EXCEPTION 'Shift not found';
  END IF;

  IF v_shift.status != 'pending_approval' THEN
    RAISE EXCEPTION 'Shift is not pending approval (current status: %)', v_shift.status;
  END IF;

  IF p_action = 'approve' THEN
    UPDATE public.shifts
    SET
      status = 'closed',
      approved_by = p_approver_id,
      approved_at = now(),
      closed_at = COALESCE(closed_at, now()),
      manager_note = p_manager_note,
      expected_cash = COALESCE(expected_cash, public.compute_expected_cash(p_shift_id))
    WHERE id = p_shift_id;
  ELSIF p_action = 'reject' THEN
    UPDATE public.shifts
    SET
      status = 'rejected',
      closed_at = COALESCE(closed_at, now()),
      manager_note = p_manager_note
    WHERE id = p_shift_id;
  ELSE
    RAISE EXCEPTION 'Invalid action: %', p_action;
  END IF;
END;
$function$;

-- Closes left waiting before this migration end at the time they were counted.
UPDATE public.shifts SET closed_at = COALESCE(submitted_at, now())
WHERE status IN ('pending_approval', 'rejected') AND closed_at IS NULL;

REVOKE ALL ON FUNCTION public.submit_shift(uuid, numeric, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.approve_shift(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_shift(uuid, numeric, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_shift(uuid, uuid, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
