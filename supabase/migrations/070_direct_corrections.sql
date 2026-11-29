-- 070_direct_corrections.sql
--
-- Voids, refunds and exchanges without the owner's PIN, for stores whose owner is rarely there (asked by Mr Bengkel,
-- 30 Nov 2026), with the owner told about each one.
--
--   tenants.corrections_need_approval   true (default, as before): a cashier asks and a manager approves with a PIN.
--                                       false: the cashier's request runs at once.
--   pos_apply_correction                the false case: the request and its approval in one transaction, approved by
--                                       the cashier, marked {"direct": true}; the same rules apply (a void only on the
--                                       sale's day while its shift is open, a refund up to what is left) and the
--                                       sale's history records it as always. Refused while the store needs approval.
--   owner_notices                       what cashiers did to sales, read from the append-only history (voids,
--                                       refunds, exchanges) and the sales themselves (manual discounts), so nobody
--                                       can take an entry out of it
--   owner_notice_reads                  when each manager last opened the notices (the unread count)

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS corrections_need_approval BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS public.owner_notice_reads (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  user_id   UUID NOT NULL,
  seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
ALTER TABLE public.owner_notice_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.owner_notice_reads FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.owner_notice_reads TO service_role;

CREATE OR REPLACE FUNCTION public.pos_apply_correction(
  p_tenant_id UUID, p_transaction_id UUID, p_action TEXT, p_reason TEXT, p_actor_id UUID, p_amount NUMERIC, p_lines JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  v_request JSONB;
  v_outcome JSONB;
  v_id UUID;
BEGIN
  IF COALESCE((SELECT corrections_need_approval FROM public.tenants WHERE id = p_tenant_id), true) THEN
    RAISE EXCEPTION 'APPROVAL_REQUIRED';
  END IF;
  v_request := public.pos_request_approval(p_tenant_id, p_transaction_id, p_action, p_reason, p_actor_id, p_amount, p_lines);
  v_id := (v_request->>'id')::uuid;
  v_outcome := public.pos_decide_approval(p_tenant_id, v_id, p_actor_id, true, NULL);
  UPDATE public.transaction_approvals
    SET pin_verified_at = NULL, details = COALESCE(details, '{}'::jsonb) || '{"direct": true}'::jsonb
    WHERE id = v_id;
  RETURN v_outcome || jsonb_build_object('approvalId', v_id, 'direct', true);
END;
$function$;

-- Newest first. kind: void | refund | exchange | discount. Exchanges also refund their returned lines; that refund
-- is shown as the exchange, not twice.
CREATE OR REPLACE FUNCTION public.owner_notices(p_tenant_id UUID, p_before TIMESTAMPTZ DEFAULT NULL, p_limit INTEGER DEFAULT 50)
RETURNS TABLE (
  at TIMESTAMPTZ, kind TEXT, transaction_id UUID, sale_number TEXT, outlet_name TEXT, actor_id UUID, actor_name TEXT,
  amount NUMERIC, reason TEXT, details JSONB
)
LANGUAGE sql
STABLE
AS $function$
  SELECT n.* FROM (
    SELECT e.occurred_at, 'void', t.id, t.transaction_id, o.name, COALESCE(a.requested_by, e.actor_id), u.name,
           t.total_amount, e.reason,
           jsonb_build_object('direct', COALESCE((a.details->>'direct')::boolean, false), 'approvedBy', ap.name)
    FROM public.transaction_events e
    JOIN public.transactions t ON t.id = e.transaction_id
    LEFT JOIN public.transaction_approvals a ON a.id::text = e.operation_id
    LEFT JOIN public.outlets o ON o.id = t.outlet_id
    LEFT JOIN public.users u ON u.id = COALESCE(a.requested_by, e.actor_id)
    LEFT JOIN public.users ap ON ap.id = a.approved_by
    WHERE e.tenant_id = p_tenant_id AND e.event_type = 'SALE_VOIDED'
    UNION ALL
    SELECT e.occurred_at, 'refund', t.id, t.transaction_id, o.name, COALESCE(r.requested_by, e.actor_id), u.name,
           (e.changes->>'amount')::numeric, e.reason,
           jsonb_build_object('lines', e.changes->'lines', 'direct', COALESCE((a.details->>'direct')::boolean, false),
                              'approvedBy', ap.name)
    FROM public.transaction_events e
    JOIN public.transactions t ON t.id = e.transaction_id
    LEFT JOIN public.transaction_refunds r ON r.id = (e.changes->>'refundId')::uuid
    LEFT JOIN public.transaction_approvals a ON a.id = r.approval_id
    LEFT JOIN public.outlets o ON o.id = t.outlet_id
    LEFT JOIN public.users u ON u.id = COALESCE(r.requested_by, e.actor_id)
    LEFT JOIN public.users ap ON ap.id = a.approved_by
    WHERE e.tenant_id = p_tenant_id AND e.event_type = 'REFUND_ISSUED'
      AND NOT EXISTS (SELECT 1 FROM public.transaction_exchanges x WHERE x.refund_id = (e.changes->>'refundId')::uuid)
    UNION ALL
    SELECT e.occurred_at, 'exchange', t.id, t.transaction_id, o.name, x.created_by, u.name,
           x.difference, e.reason,
           jsonb_build_object('returned', x.returned_amount, 'newTotal', x.new_amount, 'newNumber', e.changes->>'newNumber',
                              'direct', COALESCE((a.details->>'direct')::boolean, false), 'approvedBy', ap.name)
    FROM public.transaction_events e
    JOIN public.transactions t ON t.id = e.transaction_id
    JOIN public.transaction_exchanges x ON x.id = (e.changes->>'exchangeId')::uuid
    LEFT JOIN public.transaction_approvals a ON a.id = x.approval_id
    LEFT JOIN public.outlets o ON o.id = t.outlet_id
    LEFT JOIN public.users u ON u.id = x.created_by
    LEFT JOIN public.users ap ON ap.id = a.approved_by
    WHERE e.tenant_id = p_tenant_id AND e.event_type = 'EXCHANGE_ISSUED' AND e.changes ? 'newSaleId'
    UNION ALL
    SELECT t.created_at, 'discount', t.id, t.transaction_id, o.name, t.cashier_id, u.name,
           COALESCE(t.manual_discount, 0) + COALESCE((
             SELECT SUM((i.list_price - i.unit_price) * i.quantity) FROM public.transaction_items i
             WHERE i.transaction_id = t.id AND i.list_price > i.unit_price), 0),
           COALESCE(t.discount_note, (SELECT i.discount_note FROM public.transaction_items i
                                       WHERE i.transaction_id = t.id AND i.discount_note IS NOT NULL LIMIT 1)),
           jsonb_build_object('reasons', to_jsonb(array_remove(ARRAY[t.discount_reason] || ARRAY(
             SELECT DISTINCT i.discount_reason FROM public.transaction_items i
             WHERE i.transaction_id = t.id AND i.discount_reason IS NOT NULL), NULL)))
    FROM public.transactions t
    LEFT JOIN public.outlets o ON o.id = t.outlet_id
    LEFT JOIN public.users u ON u.id = t.cashier_id
    WHERE t.tenant_id = p_tenant_id AND t.status IN ('completed', 'refunded', 'voided')
      AND (COALESCE(t.manual_discount, 0) > 0
           OR EXISTS (SELECT 1 FROM public.transaction_items i WHERE i.transaction_id = t.id AND i.discount_reason IS NOT NULL))
  ) AS n(at, kind, transaction_id, sale_number, outlet_name, actor_id, actor_name, amount, reason, details)
  WHERE p_before IS NULL OR n.at < p_before
  ORDER BY n.at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 200);
$function$;

-- How many notices a manager has not seen: newer than their last visit, and done by someone else.
CREATE OR REPLACE FUNCTION public.owner_notices_unread(p_tenant_id UUID, p_user_id UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
AS $function$
  SELECT count(*)::int FROM public.owner_notices(p_tenant_id, NULL, 200) n
  WHERE n.at > COALESCE((SELECT seen_at FROM public.owner_notice_reads WHERE tenant_id = p_tenant_id AND user_id = p_user_id),
                        now() - interval '30 days')
    AND n.actor_id IS DISTINCT FROM p_user_id;
$function$;

-- The trial store reset also clears who saw what.
DO $$
DECLARE v_def TEXT;
BEGIN
  v_def := pg_get_functiondef('public.pos_reset_trial_tenant(uuid)'::regprocedure);
  IF position('owner_notice_reads' IN v_def) = 0 THEN
    v_def := replace(v_def,
      '  DELETE FROM public.transaction_exchanges WHERE tenant_id = p_tenant_id;',
      '  DELETE FROM public.transaction_exchanges WHERE tenant_id = p_tenant_id;
  DELETE FROM public.owner_notice_reads WHERE tenant_id = p_tenant_id;');
    IF position('owner_notice_reads' IN v_def) = 0 THEN RAISE EXCEPTION 'pos_reset_trial_tenant was not as expected'; END IF;
    EXECUTE v_def;
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.pos_apply_correction(UUID, UUID, TEXT, TEXT, UUID, NUMERIC, JSONB),
  public.owner_notices(UUID, TIMESTAMPTZ, INTEGER), public.owner_notices_unread(UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_apply_correction(UUID, UUID, TEXT, TEXT, UUID, NUMERIC, JSONB),
  public.owner_notices(UUID, TIMESTAMPTZ, INTEGER), public.owner_notices_unread(UUID, UUID)
  TO service_role;
