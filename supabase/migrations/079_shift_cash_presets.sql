-- 079_shift_cash_presets.sql
--
-- The amounts offered as one tap when a shift opens (the drawer's float), per store, so every cashier device shows
-- the same ones. The owner or store manager edits them from the shift modal (shifts.setCashPresets, shift.approve).

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS shift_cash_presets integer[] NOT NULL DEFAULT '{50000,100000,200000,500000,1000000}';

ALTER TABLE public.tenants DROP CONSTRAINT IF EXISTS tenants_shift_cash_presets_check;
ALTER TABLE public.tenants ADD CONSTRAINT tenants_shift_cash_presets_check CHECK (
  cardinality(shift_cash_presets) BETWEEN 1 AND 8
  AND 0 < ALL (shift_cash_presets)
  AND 100000000 >= ALL (shift_cash_presets)
);

NOTIFY pgrst, 'reload schema';
