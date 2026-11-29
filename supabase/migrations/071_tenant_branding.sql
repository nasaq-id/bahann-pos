-- 071_tenant_branding.sql
--
-- A store's own name and logo at the top of the sidebar, set by its owner or admin (asked for Mr Bengkel,
-- 29 Nov 2026). tenants.name, which the platform uses, stays as it is.
--
--   tenants.display_name   shown in the sidebar instead of "Laku POS"; null shows "Laku POS"
--   tenants.logo_url       public URL of the logo in the tenant-logos bucket; null shows the Laku POS logo
--   storage tenant-logos   public read; PNG, JPEG or WebP up to 512 KB (no SVG, which can carry scripts);
--                          written only by the server with the service role, under <tenant id>/

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS display_name TEXT;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS logo_url TEXT;
DO $$ BEGIN
  ALTER TABLE public.tenants ADD CONSTRAINT tenants_display_name_length
    CHECK (display_name IS NULL OR char_length(btrim(display_name)) BETWEEN 1 AND 40);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('tenant-logos', 'tenant-logos', true, 524288, ARRAY['image/png', 'image/jpeg', 'image/webp'])
ON CONFLICT (id) DO UPDATE
  SET public = true, file_size_limit = 524288, allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp'];
