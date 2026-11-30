-- 073_whatsapp_notifications.sql
--
-- WhatsApp messages from the store (asked for Mr Bengkel, 30 Nov 2026): the owner hears about every void, refund and
-- exchange, and a customer gets a paid sale's receipt as text (not an image, to keep it light).
--
--   tenants.wa_owner_numbers        up to 3 numbers that get the corrections, 62… without + or spaces
--   tenants.wa_notify_corrections   send voids, refunds and exchanges to those numbers
--   tenants.wa_send_receipts        send a paid sale's receipt to the customer on the sale (customers.phone)
--   whatsapp_outbox                 what is to be sent: written by a trigger on the sale history in the same transaction
--                                   as the void, refund, exchange or payment, so a message is never lost and never
--                                   queued for something that rolled back; sent by the server (src/server/lib/whatsapp.ts)
--                                   through the WhatsApp Cloud API. One row per message and number (dedupe_key).
--   whatsapp_claim                  hands pending rows to one sender at a time
--
-- The trigger never fails a sale: anything wrong in it is a warning and no message.

ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS wa_owner_numbers TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS wa_notify_corrections BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS wa_send_receipts BOOLEAN NOT NULL DEFAULT false;
DO $$ BEGIN
  ALTER TABLE public.tenants ADD CONSTRAINT tenants_wa_owner_numbers_check
    CHECK (cardinality(wa_owner_numbers) <= 3
           AND array_to_string(wa_owner_numbers, ',') ~ '^(62[0-9]{8,13}(,62[0-9]{8,13})*)?$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.whatsapp_outbox (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('correction', 'receipt', 'test')),
  to_number           TEXT NOT NULL CHECK (to_number ~ '^62[0-9]{8,13}$'),
  transaction_id      UUID REFERENCES public.transactions(id) ON DELETE CASCADE,
  dedupe_key          TEXT NOT NULL UNIQUE,
  payload             JSONB NOT NULL DEFAULT '{}'::jsonb,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts            INTEGER NOT NULL DEFAULT 0,
  last_error          TEXT,
  provider_message_id TEXT,
  created_by          UUID,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at          TIMESTAMPTZ,
  sent_at             TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS whatsapp_outbox_due ON public.whatsapp_outbox (next_attempt_at) WHERE status IN ('pending', 'sending');
CREATE INDEX IF NOT EXISTS whatsapp_outbox_tenant ON public.whatsapp_outbox (tenant_id, created_at DESC);
ALTER TABLE public.whatsapp_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_outbox TO service_role;

-- 08…, +62…, 62…, 8… with spaces or dashes → 62…; anything else → null.
CREATE OR REPLACE FUNCTION public.wa_normalize_number(p_raw TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT CASE
    WHEN d ~ '^62[0-9]{8,13}$' THEN d
    WHEN d ~ '^0[0-9]{8,13}$' THEN '62' || substr(d, 2)
    WHEN d ~ '^8[0-9]{7,12}$' THEN '62' || d
  END
  FROM (SELECT regexp_replace(coalesce(p_raw, ''), '[^0-9]', '', 'g') AS d) x;
$function$;

-- Runs at commit (deferred), when the whole operation is in place: an exchange's refund is recognised by its
-- transaction_exchanges row, and a direct correction carries its {"direct": true} mark.
CREATE OR REPLACE FUNCTION public.whatsapp_enqueue_from_ledger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_sale public.transactions%ROWTYPE;
  v_store TEXT;
  v_action TEXT;
  v_amount NUMERIC;
  v_actor UUID;
  v_direct BOOLEAN := false;
  v_approver TEXT;
  v_extra JSONB := '{}'::jsonb;
  v_payload JSONB;
  v_phone TEXT;
  v_number TEXT;
  x public.transaction_exchanges%ROWTYPE;
BEGIN
  IF NEW.event_type NOT IN ('SALE_CREATED', 'SALE_COMPLETED', 'SALE_VOIDED', 'REFUND_ISSUED', 'EXCHANGE_ISSUED') THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_tenant FROM public.tenants WHERE id = NEW.tenant_id;
  IF NOT FOUND OR NOT (v_tenant.wa_notify_corrections OR v_tenant.wa_send_receipts) THEN RETURN NULL; END IF;
  SELECT * INTO v_sale FROM public.transactions WHERE id = NEW.transaction_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_store := coalesce(nullif(btrim(v_tenant.display_name), ''), v_tenant.name);

  -- A paid sale: its receipt to the customer on it. Old offline sales arriving days later are not sent.
  IF NEW.event_type IN ('SALE_CREATED', 'SALE_COMPLETED') THEN
    IF NOT v_tenant.wa_send_receipts OR v_sale.customer_id IS NULL OR NEW.occurred_at < now() - interval '3 days'
       OR (NEW.event_type = 'SALE_CREATED' AND NEW.snapshot->>'status' IS DISTINCT FROM 'completed') THEN
      RETURN NULL;
    END IF;
    SELECT public.wa_normalize_number(c.phone) INTO v_phone FROM public.customers c
      WHERE c.id = v_sale.customer_id AND c.tenant_id = NEW.tenant_id;
    IF v_phone IS NOT NULL THEN
      INSERT INTO public.whatsapp_outbox (tenant_id, kind, to_number, transaction_id, dedupe_key, payload)
      VALUES (NEW.tenant_id, 'receipt', v_phone, v_sale.id, 'receipt:' || v_sale.id || ':' || v_phone,
              jsonb_build_object('store', v_store, 'saleNumber', v_sale.transaction_id))
      ON CONFLICT (dedupe_key) DO NOTHING;
    END IF;
    RETURN NULL;
  END IF;

  IF NOT v_tenant.wa_notify_corrections OR cardinality(v_tenant.wa_owner_numbers) = 0 THEN RETURN NULL; END IF;

  IF NEW.event_type = 'SALE_VOIDED' THEN
    v_action := 'void';
    v_amount := v_sale.total_amount;
    SELECT a.requested_by, coalesce((a.details->>'direct')::boolean, false), ap.name
      INTO v_actor, v_direct, v_approver
      FROM public.transaction_approvals a LEFT JOIN public.users ap ON ap.id = a.approved_by
      WHERE a.id::text = NEW.operation_id;
  ELSIF NEW.event_type = 'REFUND_ISSUED' THEN
    -- The refund half of an exchange is told as the exchange.
    IF EXISTS (SELECT 1 FROM public.transaction_exchanges e WHERE e.refund_id = (NEW.changes->>'refundId')::uuid) THEN
      RETURN NULL;
    END IF;
    v_action := 'refund';
    v_amount := (NEW.changes->>'amount')::numeric;
    SELECT r.requested_by, coalesce((a.details->>'direct')::boolean, false), ap.name
      INTO v_actor, v_direct, v_approver
      FROM public.transaction_refunds r
      LEFT JOIN public.transaction_approvals a ON a.id = r.approval_id
      LEFT JOIN public.users ap ON ap.id = a.approved_by
      WHERE r.id = (NEW.changes->>'refundId')::uuid;
  ELSE
    IF NOT NEW.changes ? 'newSaleId' THEN RETURN NULL; END IF;
    SELECT * INTO x FROM public.transaction_exchanges WHERE id = (NEW.changes->>'exchangeId')::uuid;
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_action := 'exchange';
    v_amount := x.difference;
    v_actor := x.created_by;
    v_extra := jsonb_build_object('returned', x.returned_amount, 'newTotal', x.new_amount, 'newNumber', NEW.changes->>'newNumber');
    SELECT coalesce((a.details->>'direct')::boolean, false), ap.name INTO v_direct, v_approver
      FROM public.transaction_approvals a LEFT JOIN public.users ap ON ap.id = a.approved_by
      WHERE a.id = x.approval_id;
  END IF;

  v_actor := coalesce(v_actor, NEW.actor_id);
  v_payload := jsonb_build_object(
    'store', v_store, 'action', v_action, 'saleNumber', v_sale.transaction_id, 'amount', coalesce(v_amount, 0),
    'reason', NEW.reason, 'at', NEW.occurred_at,
    'actor', (SELECT u.name FROM public.users u WHERE u.id = v_actor),
    'outlet', (SELECT o.name FROM public.outlets o WHERE o.id = v_sale.outlet_id),
    'direct', coalesce(v_direct, false),
    'approvedBy', CASE WHEN coalesce(v_direct, false) THEN NULL ELSE v_approver END
  ) || v_extra;

  FOREACH v_number IN ARRAY v_tenant.wa_owner_numbers LOOP
    INSERT INTO public.whatsapp_outbox (tenant_id, kind, to_number, transaction_id, dedupe_key, payload)
    VALUES (NEW.tenant_id, 'correction', v_number, v_sale.id, 'correction:' || NEW.event_id || ':' || v_number, v_payload)
    ON CONFLICT (dedupe_key) DO NOTHING;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'whatsapp_enqueue_from_ledger: % (event %)', SQLERRM, NEW.event_id;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS transaction_events_whatsapp ON public.transaction_events;
CREATE CONSTRAINT TRIGGER transaction_events_whatsapp
  AFTER INSERT ON public.transaction_events
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_enqueue_from_ledger();

-- Pending rows for one sender: due ones, and ones a crashed sender left in 'sending' for 5 minutes.
-- Rows older than 3 days are given up (the sender was not set up, or kept failing).
CREATE OR REPLACE FUNCTION public.whatsapp_claim(p_limit INTEGER DEFAULT 20, p_tenant_id UUID DEFAULT NULL)
RETURNS SETOF public.whatsapp_outbox
LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.whatsapp_outbox SET status = 'failed', last_error = coalesce(last_error, 'EXPIRED')
    WHERE status IN ('pending', 'sending') AND created_at < now() - interval '3 days'
      AND (p_tenant_id IS NULL OR tenant_id = p_tenant_id);
  RETURN QUERY
  UPDATE public.whatsapp_outbox o
    SET status = 'sending', claimed_at = now(), attempts = o.attempts + 1
    WHERE o.id IN (
      SELECT w.id FROM public.whatsapp_outbox w
      WHERE ((w.status = 'pending' AND w.next_attempt_at <= now())
             OR (w.status = 'sending' AND w.claimed_at < now() - interval '5 minutes'))
        AND (p_tenant_id IS NULL OR w.tenant_id = p_tenant_id)
      ORDER BY w.created_at
      LIMIT LEAST(GREATEST(p_limit, 1), 100)
      FOR UPDATE SKIP LOCKED)
    RETURNING o.*;
END;
$function$;

REVOKE ALL ON FUNCTION public.whatsapp_claim(INTEGER, UUID), public.whatsapp_enqueue_from_ledger(),
  public.wa_normalize_number(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_claim(INTEGER, UUID), public.wa_normalize_number(TEXT) TO service_role;
