-- Access tokens ended by a logout. Access tokens are stateless JWTs valid for 15 minutes; before this, one copied
-- before its logout kept working until it expired. Logout now records the token's hash here until that expiry and
-- createContext (src/server/trpc.ts) refuses it. Only the server (service role) reads or writes it.
BEGIN;

CREATE TABLE IF NOT EXISTS public.revoked_access_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    UUID,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS revoked_access_tokens_expires_idx ON public.revoked_access_tokens (expires_at);

ALTER TABLE public.revoked_access_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.revoked_access_tokens FROM anon, authenticated;

COMMIT;
