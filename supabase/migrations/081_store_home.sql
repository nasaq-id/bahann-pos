-- A store's own home page on its domain (tenants.custom_domain, migration 072). Off by default: the domain's root keeps
-- opening the login page until the superadmin turns the page on for that store (the store has agreed to it). Until
-- then the superadmin can preview it at /beranda?toko=<domain>.
alter table public.tenants
  add column if not exists store_home_enabled boolean not null default false;

comment on column public.tenants.store_home_enabled is
  'Shows the store home page (/beranda) at the root of the store''s own domain instead of the login page.';
