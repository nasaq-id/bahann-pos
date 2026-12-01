-- 074_qris_tracking.sql
--
-- Telling which QRIS payment paid which sale without a payment gateway (asked 1 Dec 2026). A static QRIS reports
-- nothing to the app: the payment only shows up in the store's bank or e-wallet app. So:
--
--   payment_methods (qris_static).account_details.qrisPayload   the store's QRIS as text, read from its image when the
--                                       owner uploads it; checkout shows it with the sale's amount filled in, so the
--                                       customer cannot mistype it (src/lib/payment/qrisPayload.ts)
--   payments.unique_code                rupiah added to the QRIS amount only when another QRIS payment of the same
--                                       amount is still waiting, so each notification points at one sale; the sale and
--                                       the payment amount stay at the sale total, the code is kept here beside them
--   payments.reference_code             the reference the cashier types from the payment notification when confirming
--   pos_confirm_qris                    confirms with a reference: required, and one reference pays one sale only
--   owner_notices                       also lists QRIS confirmations (kind 'qris', not counted as unread)

ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS unique_code SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS reference_code TEXT;
DO $$ BEGIN
  ALTER TABLE public.payments ADD CONSTRAINT payments_unique_code_range CHECK (unique_code BETWEEN 0 AND 999);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.payments ADD CONSTRAINT payments_reference_code_format CHECK (reference_code IS NULL OR reference_code ~ '^[A-Z0-9]{4,40}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS payments_tenant_reference ON public.payments (tenant_id, reference_code) WHERE reference_code IS NOT NULL;

CREATE OR REPLACE FUNCTION public.pos_confirm_qris(
  p_tenant_id UUID, p_payment_id UUID, p_actor_id UUID, p_reference TEXT, p_notes TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  v_ref TEXT := upper(regexp_replace(coalesce(p_reference, ''), '[^A-Za-z0-9]', '', 'g'));
  v_pay public.payments%ROWTYPE;
  v_used TEXT;
BEGIN
  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF v_pay.status = 'paid' THEN
    RETURN public.pos_confirm_payment(p_tenant_id, p_payment_id, p_actor_id, NULL, p_notes);
  END IF;
  IF length(v_ref) < 4 OR length(v_ref) > 40 THEN RAISE EXCEPTION 'QRIS_REFERENCE_REQUIRED'; END IF;
  SELECT t.transaction_id INTO v_used
    FROM public.payments p JOIN public.transactions t ON t.id = p.transaction_id
    WHERE p.tenant_id = p_tenant_id AND p.reference_code = v_ref AND p.id <> p_payment_id AND p.status = 'paid'
      AND p.confirmed_at > now() - interval '90 days'
    LIMIT 1;
  IF v_used IS NOT NULL THEN RAISE EXCEPTION 'QRIS_REFERENCE_USED:%', v_used; END IF;
  UPDATE public.payments SET reference_code = v_ref WHERE id = p_payment_id;
  RETURN public.pos_confirm_payment(p_tenant_id, p_payment_id, p_actor_id, NULL,
    trim(both ' ' FROM 'Ref ' || v_ref || coalesce(' · ' || nullif(btrim(p_notes), ''), '')));
END;
$function$;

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
    UNION ALL
    -- A QRIS payment confirmed by hand, with the reference typed from the payment notification (migration 074).
    SELECT p.confirmed_at, 'qris', t.id, t.transaction_id, o.name, p.confirmed_by, u.name,
           p.amount + p.unique_code, 'Ref ' || p.reference_code,
           jsonb_build_object('reference', p.reference_code, 'uniqueCode', p.unique_code)
    FROM public.payments p
    JOIN public.transactions t ON t.id = p.transaction_id
    LEFT JOIN public.outlets o ON o.id = t.outlet_id
    LEFT JOIN public.users u ON u.id = p.confirmed_by
    WHERE p.tenant_id = p_tenant_id AND p.status = 'paid' AND p.reference_code IS NOT NULL AND p.confirmed_at IS NOT NULL
  ) AS n(at, kind, transaction_id, sale_number, outlet_name, actor_id, actor_name, amount, reason, details)
  WHERE p_before IS NULL OR n.at < p_before
  ORDER BY n.at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 200);
$function$;


CREATE OR REPLACE FUNCTION public.owner_notices_unread(p_tenant_id UUID, p_user_id UUID)
RETURNS INTEGER
LANGUAGE sql
STABLE
AS $function$
  SELECT count(*)::int FROM public.owner_notices(p_tenant_id, NULL, 200) n
  WHERE n.at > COALESCE((SELECT seen_at FROM public.owner_notice_reads WHERE tenant_id = p_tenant_id AND user_id = p_user_id),
                        now() - interval '30 days')
    AND n.actor_id IS DISTINCT FROM p_user_id
    AND n.kind <> 'qris';
$function$;


REVOKE ALL ON FUNCTION public.pos_confirm_qris(UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pos_confirm_qris(UUID, UUID, UUID, TEXT, TEXT) TO service_role;
