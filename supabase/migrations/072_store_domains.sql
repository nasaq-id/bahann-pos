-- 072_store_domains.sql
--
-- A store's own domain (mrbengkel.com for Mr Bengkel, 29 Nov 2026). The domain is attached to the Vercel project and
-- listed in src/lib/business/storeHosts.ts (the proxy sends its root to /login); this column says which store it
-- belongs to, so its login page shows that store's name and logo (tenants.display_name / logo_url, 071).
-- Stored lower case, without "www.".

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS custom_domain TEXT;
DO $$ BEGIN
  ALTER TABLE public.tenants ADD CONSTRAINT tenants_custom_domain_format
    CHECK (custom_domain IS NULL OR (custom_domain = lower(custom_domain) AND custom_domain !~ '^www\.' AND custom_domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS tenants_custom_domain_key ON public.tenants (custom_domain) WHERE custom_domain IS NOT NULL;
