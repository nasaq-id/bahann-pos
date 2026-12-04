-- 077_one_open_shift_index.sql
--
-- Follows 076: a closed count with a difference ends the shift ('pending_approval' = the owner has not checked the
-- difference yet), but idx_shifts_one_active_per_cashier_outlet (039) still counted those rows as active and refused
-- the cashier's next shift. The rule it keeps is one OPEN shift per cashier and outlet; it now says exactly that.

DROP INDEX IF EXISTS public.idx_shifts_one_active_per_cashier_outlet;
CREATE UNIQUE INDEX idx_shifts_one_active_per_cashier_outlet
  ON public.shifts (cashier_user_id, outlet_id)
  WHERE status = 'open';
