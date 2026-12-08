-- 082: audit entries that could not be written, kept to be written again.
--
-- createAuditLog (src/lib/audit.ts) tries an entry up to three times. An entry still refused lands here whole
-- (its id, so writing it again later cannot make a second copy), with the database's error. The nightly cron
-- /api/cron/audit-retry and the superadmin panel write the waiting entries into audit_logs again and stamp
-- written_at; an entry that keeps failing stays here with its last error for a person to look at.
-- Before this, a refused entry existed only as an error line in Sentry: the trail had a hole.
--
-- Not tenant data shown to tenants: RLS on with no policies, only the service role. Rows are never deleted by
-- the app. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.audit_log_failures (
  audit_id       UUID PRIMARY KEY,
  entry          JSONB NOT NULL,
  error_code     TEXT,
  error_message  TEXT,
  attempts       INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  failed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_tried_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  written_at     TIMESTAMPTZ
);

COMMENT ON TABLE public.audit_log_failures IS
  'Audit entries refused by audit_logs, kept whole and written again by /api/cron/audit-retry (migration 082)';

CREATE INDEX IF NOT EXISTS audit_log_failures_waiting_idx
  ON public.audit_log_failures (failed_at) WHERE written_at IS NULL;

ALTER TABLE public.audit_log_failures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.audit_log_failures FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.audit_log_failures TO service_role;
