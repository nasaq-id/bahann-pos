-- 067_device_sync_status.sql
--
-- What each device last reported about its offline queues (docs/ACID_AUDIT_REPORT.md backlog 2): sales and
-- service-note operations still waiting to be sent, and ones the server refused. The server cannot see work that
-- never reached it; this is what the device says, when it was last seen, so the owner can spot a device that has
-- unsent sales or has gone quiet.

CREATE TABLE IF NOT EXISTS public.device_sync_status (
  tenant_id     UUID NOT NULL REFERENCES public.tenants(id),
  -- The device's own id (kept in its IndexedDB), not a pos_devices row.
  device_key    TEXT NOT NULL CHECK (length(device_key) BETWEEN 8 AND 64),
  user_id       UUID REFERENCES public.users(id),
  outlet_id     UUID REFERENCES public.outlets(id),
  pending_sales INTEGER NOT NULL DEFAULT 0 CHECK (pending_sales >= 0),
  failed_sales  INTEGER NOT NULL DEFAULT 0 CHECK (failed_sales >= 0),
  pending_ops   INTEGER NOT NULL DEFAULT 0 CHECK (pending_ops >= 0),
  failed_ops    INTEGER NOT NULL DEFAULT 0 CHECK (failed_ops >= 0),
  -- Oldest sale still waiting on the device, to say how long it has been waiting.
  oldest_pending_at TIMESTAMPTZ,
  user_agent    TEXT,
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, device_key)
);
CREATE INDEX IF NOT EXISTS device_sync_status_tenant_seen ON public.device_sync_status (tenant_id, last_seen_at DESC);

ALTER TABLE public.device_sync_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.device_sync_status FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.device_sync_status TO service_role;
