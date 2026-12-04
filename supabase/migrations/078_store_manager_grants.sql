-- 078_store_manager_grants.sql
--
-- A store manager (Kepala Toko, role STORE_MANAGER) runs the store day to day, as Square's default Manager role:
-- everything a cashier does, approving voids, refunds and shift differences, the catalogue, prices, promotions and
-- stock, and the reports; not the store's settings, payment details, team or billing. 035 left out the counter's
-- own requests (a manager could approve a void but not ask for one) and the catalogue, which the app's permission
-- map already promised. Added here; nothing is taken away.

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.key IN (
  'pos.transaction.void.request',
  'pos.refund.request',
  'product.manage',
  'price.manage',
  'inventory.transfer'
)
WHERE r.key = 'STORE_MANAGER' AND r.is_system = true AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;
