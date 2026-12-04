-- 080_service_reminders.sql
--
-- Service reminders for a workshop's customers, sent by hand from the cashier's own WhatsApp (no API cost): the app
-- lists the motors due for their next service and opens WhatsApp with the message written; whoever sends it marks it.
-- When a motor is due is decided in src/domain/services/ServiceReminder.ts (its own rhythm, its mileage, or the
-- store's interval below). docs/BENGKEL_MODULE.md, "Service reminders".

-- The store's interval for a motor with no history of its own, the mileage between services, and its own message
-- (NULL = the app's default text).
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS service_reminder_days INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN IF NOT EXISTS service_reminder_km INTEGER NOT NULL DEFAULT 2000,
  ADD COLUMN IF NOT EXISTS service_reminder_message TEXT;

ALTER TABLE public.tenants DROP CONSTRAINT IF EXISTS tenants_service_reminder_check;
ALTER TABLE public.tenants ADD CONSTRAINT tenants_service_reminder_check CHECK (
  service_reminder_days BETWEEN 14 AND 365
  AND service_reminder_km BETWEEN 500 AND 20000
  AND (service_reminder_message IS NULL OR char_length(service_reminder_message) BETWEEN 1 AND 1000)
);

-- A customer who asked not to be reminded.
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS service_reminders_off BOOLEAN NOT NULL DEFAULT false;

-- What was done about the reminder that follows a visit (one paid service note): sent, put off until a date, or
-- skipped. A motor is not listed again for that visit once sent or skipped; its next visit starts a new one.
CREATE TABLE IF NOT EXISTS public.service_reminders (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  vehicle_id       UUID NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  service_order_id UUID NOT NULL REFERENCES public.service_orders(id) ON DELETE CASCADE,
  action           TEXT NOT NULL CHECK (action IN ('sent', 'snoozed', 'skipped')),
  snooze_until     DATE,
  created_by       UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT service_reminders_snooze_date CHECK ((action = 'snoozed') = (snooze_until IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS service_reminders_visit_idx ON public.service_reminders (tenant_id, service_order_id);

ALTER TABLE public.service_reminders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_reminders_tenant_isolation ON public.service_reminders;
CREATE POLICY service_reminders_tenant_isolation ON public.service_reminders FOR ALL TO authenticated
  USING (tenant_id = (auth.jwt() ->> 'tenant_id')::uuid)
  WITH CHECK (tenant_id = (auth.jwt() ->> 'tenant_id')::uuid);

NOTIFY pgrst, 'reload schema';
