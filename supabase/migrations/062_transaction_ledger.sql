-- 062_transaction_ledger.sql
--
-- Append-only history of every sale: transaction_events. Each event is written by the same database function,
-- in the same transaction, as the change it records, so a change and its event exist together or not at all.
-- `transactions` stays the current state; this table is the authoritative history (see docs/ACID_AUDIT_REPORT.md).
--
-- Events here: SALE_CREATED (snapshot status pending or completed), SALE_COMPLETED (a pending sale paid),
-- SALE_VOIDED, STOCK_SHORTAGE (a paid sale sold more than was in stock), LEGACY_SNAPSHOT (one per sale made
-- before this migration: its state today, not its history). Payment, refund and approval events come with the
-- functions that write those (later migrations).
--
-- Nothing may change or delete an event: a trigger refuses UPDATE, DELETE and TRUNCATE for every role, service_role
-- included. The one exception is a purge of a whole tenant's history, which a superadmin reset of a trial tenant
-- will do from a function owned by the table owner (service_role has no DELETE here) that sets
-- lakupos.ledger_purge for its own transaction.
--
-- Snapshots hold ids, amounts and the cashier's discount reasons, not customer names, phone numbers or free-text
-- sale notes.

CREATE TABLE IF NOT EXISTS public.transaction_events (
  event_id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES public.tenants(id),
  transaction_id UUID NOT NULL REFERENCES public.transactions(id),
  seq            INTEGER NOT NULL CHECK (seq > 0),
  event_type     TEXT NOT NULL CHECK (event_type IN (
                   'SALE_CREATED', 'SALE_COMPLETED', 'SALE_VOIDED', 'STOCK_SHORTAGE', 'LEGACY_SNAPSHOT')),
  -- The key of the operation that caused the event; the same operation never records the same event twice.
  operation_id   TEXT,
  actor_id       UUID REFERENCES public.users(id),
  -- When it happened (for an offline sale: on the device); recorded_at is when the server stored it.
  occurred_at    TIMESTAMPTZ NOT NULL,
  recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  schema_version SMALLINT NOT NULL DEFAULT 1,
  snapshot       JSONB NOT NULL,
  changes        JSONB,
  reason         TEXT,
  metadata       JSONB,
  UNIQUE (transaction_id, seq)
);

CREATE UNIQUE INDEX IF NOT EXISTS transaction_events_once_per_operation
  ON public.transaction_events (tenant_id, event_type, operation_id) WHERE operation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS transaction_events_tenant_recorded ON public.transaction_events (tenant_id, recorded_at DESC);

-- ─── Append-only ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.transaction_events_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('lakupos.ledger_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'transaction_events is append-only: % is not allowed', TG_OP;
END;
$function$;

DROP TRIGGER IF EXISTS transaction_events_no_change ON public.transaction_events;
CREATE TRIGGER transaction_events_no_change
  BEFORE UPDATE OR DELETE ON public.transaction_events
  FOR EACH ROW EXECUTE FUNCTION public.transaction_events_append_only();
DROP TRIGGER IF EXISTS transaction_events_no_truncate ON public.transaction_events;
CREATE TRIGGER transaction_events_no_truncate
  BEFORE TRUNCATE ON public.transaction_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.transaction_events_append_only();

ALTER TABLE public.transaction_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.transaction_events FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE, TRUNCATE ON public.transaction_events FROM service_role;
GRANT SELECT, INSERT ON public.transaction_events TO service_role;

-- ─── Writing events ──────────────────────────────────────────────────────────

-- A sale as it stands: what a receipt and a later dispute need, without personal data.
CREATE OR REPLACE FUNCTION public.ledger_snapshot(p_transaction_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $function$
  SELECT jsonb_build_object(
    'id', t.id, 'number', t.transaction_id, 'status', t.status,
    'outletId', t.outlet_id, 'cashierId', t.cashier_id, 'shiftId', t.shift_id, 'deviceId', t.device_id,
    'customerId', t.customer_id, 'vehicleId', t.vehicle_id, 'serviceOrderId', t.service_order_id,
    'voucherId', t.voucher_id, 'voucherDiscount', t.voucher_discount,
    'subtotal', t.subtotal, 'discountAmount', t.discount_amount,
    'manualDiscount', t.manual_discount, 'discountReason', t.discount_reason, 'discountNote', t.discount_note,
    'taxAmount', t.tax_amount, 'totalAmount', t.total_amount,
    'paymentMethod', t.payment_method, 'amountPaid', t.amount_paid, 'changeAmount', t.change_amount,
    'refundAmount', t.refund_amount, 'createdAt', t.created_at,
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'productId', i.product_id, 'name', i.product_name, 'sku', i.product_sku, 'quantity', i.quantity,
        'unitPrice', i.unit_price, 'listPrice', i.list_price, 'unitCost', i.unit_cost, 'lineTotal', i.line_total,
        'discountReason', i.discount_reason, 'discountNote', i.discount_note) ORDER BY i.created_at, i.id)
      FROM public.transaction_items i WHERE i.transaction_id = t.id), '[]'::jsonb)
  )
  FROM public.transactions t WHERE t.id = p_transaction_id;
$function$;

-- Appends one event with the sale's snapshot after the change. Holds the sale's row lock, so events of one sale
-- are numbered without gaps or clashes. An operation that already recorded this event gets the existing one back.
CREATE OR REPLACE FUNCTION public.ledger_append(
  p_transaction_id UUID,
  p_event_type     TEXT,
  p_actor_id       UUID,
  p_occurred_at    TIMESTAMPTZ,
  p_operation_id   TEXT,
  p_changes        JSONB,
  p_reason         TEXT,
  p_metadata       JSONB
)
RETURNS UUID
LANGUAGE plpgsql
AS $function$
DECLARE
  v_tenant UUID;
  v_seq    INTEGER;
  v_id     UUID;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.transactions WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;

  IF p_operation_id IS NOT NULL THEN
    SELECT event_id INTO v_id FROM public.transaction_events
      WHERE tenant_id = v_tenant AND event_type = p_event_type AND operation_id = p_operation_id;
    IF FOUND THEN
      RETURN v_id;
    END IF;
  END IF;

  SELECT COALESCE(max(seq), 0) + 1 INTO v_seq FROM public.transaction_events WHERE transaction_id = p_transaction_id;

  INSERT INTO public.transaction_events (
    tenant_id, transaction_id, seq, event_type, operation_id, actor_id, occurred_at, snapshot, changes, reason, metadata
  ) VALUES (
    v_tenant, p_transaction_id, v_seq, p_event_type, p_operation_id, p_actor_id, COALESCE(p_occurred_at, now()),
    public.ledger_snapshot(p_transaction_id), p_changes, p_reason, p_metadata
  )
  RETURNING event_id INTO v_id;

  RETURN v_id;
END;
$function$;

-- ─── The sale functions of 061, now recording their events ──────────────────

CREATE OR REPLACE FUNCTION public.pos_create_sale(p_tx JSONB, p_items JSONB, p_allow_short BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  v_id UUID;
  v_tenant UUID := (p_tx->>'tenant_id')::uuid;
  v_shortages JSONB := '[]'::jsonb;
  v_created TIMESTAMPTZ;
BEGIN
  IF jsonb_array_length(COALESCE(p_items, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'A sale needs at least one item';
  END IF;

  INSERT INTO public.transactions (
    transaction_id, tenant_id, outlet_id, cashier_id, device_id, shift_id, status,
    subtotal, discount_amount, manual_discount, discount_reason, discount_note, tax_amount, total_amount,
    payment_method, amount_paid, change_amount, notes, created_at
  ) VALUES (
    p_tx->>'transaction_id', v_tenant, (p_tx->>'outlet_id')::uuid, (p_tx->>'cashier_id')::uuid,
    (p_tx->>'device_id')::uuid, (p_tx->>'shift_id')::uuid, p_tx->>'status',
    (p_tx->>'subtotal')::numeric, (p_tx->>'discount_amount')::numeric, COALESCE((p_tx->>'manual_discount')::numeric, 0),
    p_tx->>'discount_reason', p_tx->>'discount_note', COALESCE((p_tx->>'tax_amount')::numeric, 0),
    (p_tx->>'total_amount')::numeric, p_tx->>'payment_method', (p_tx->>'amount_paid')::numeric,
    COALESCE((p_tx->>'change_amount')::numeric, 0), p_tx->>'notes',
    COALESCE((p_tx->>'created_at')::timestamptz, now())
  )
  ON CONFLICT (tenant_id, transaction_id) DO NOTHING
  RETURNING id, created_at INTO v_id, v_created;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.transactions WHERE tenant_id = v_tenant AND transaction_id = p_tx->>'transaction_id';
    RETURN jsonb_build_object('id', v_id, 'replayed', true, 'shortages', '[]'::jsonb);
  END IF;

  INSERT INTO public.transaction_items (
    tenant_id, transaction_id, product_id, product_name, product_sku, quantity, unit_price, line_total,
    unit_cost, list_price, discount_reason, discount_note
  )
  SELECT v_tenant, v_id, i.product_id, i.product_name, i.product_sku, i.quantity, i.unit_price, i.line_total,
         i.unit_cost, i.list_price, i.discount_reason, i.discount_note
  FROM jsonb_to_recordset(p_items) AS i(
    product_id UUID, product_name TEXT, product_sku TEXT, quantity INTEGER, unit_price NUMERIC, line_total NUMERIC,
    unit_cost NUMERIC, list_price NUMERIC, discount_reason TEXT, discount_note TEXT
  );

  -- The sale number is the operation key: a retried sale is the replay above and records nothing.
  PERFORM public.ledger_append(v_id, 'SALE_CREATED', (p_tx->>'cashier_id')::uuid, v_created,
    p_tx->>'transaction_id', NULL, NULL,
    CASE WHEN p_tx->>'created_at' IS NOT NULL THEN jsonb_build_object('offline', true) END);

  IF p_tx->>'status' = 'completed' THEN
    v_shortages := public.pos_apply_sale(v_id, p_allow_short);
  END IF;

  RETURN jsonb_build_object('id', v_id, 'replayed', false, 'shortages', v_shortages);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pos_apply_sale(p_transaction_id UUID, p_allow_short BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  t   public.transactions%ROWTYPE;
  i   RECORD;
  r   RECORD;
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_shortages JSONB := '[]'::jsonb;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;

  -- Product order, so two sales locking the same products cannot wait on each other.
  FOR i IN
    SELECT ti.product_id, ti.product_name, ti.quantity, ti.line_total,
           COALESCE(p.stock_behavior, 'TRACKED') AS stock_behavior
    FROM public.transaction_items ti
    LEFT JOIN public.products p ON p.id = ti.product_id
    WHERE ti.transaction_id = p_transaction_id AND ti.product_id IS NOT NULL
    ORDER BY ti.product_id
  LOOP
    IF i.stock_behavior = 'TRACKED' THEN
      SELECT * INTO r FROM public.stock_apply(t.tenant_id, t.outlet_id, i.product_id, v_today,
        0, i.quantity, 0, p_allow_short, false);
      IF r.short_by > 0 THEN
        v_shortages := v_shortages || jsonb_build_object(
          'productId', i.product_id, 'productName', i.product_name,
          'available', r.previous_stock, 'sold', i.quantity);
      END IF;
    END IF;

    -- The day the sale was made (an offline sale can arrive later).
    PERFORM public.add_daily_sale(t.tenant_id, i.product_id, t.outlet_id,
      (t.created_at AT TIME ZONE 'Asia/Jakarta')::date, i.quantity, i.line_total);
  END LOOP;

  IF jsonb_array_length(v_shortages) > 0 THEN
    PERFORM public.ledger_append(p_transaction_id, 'STOCK_SHORTAGE', NULL, now(), t.transaction_id,
      jsonb_build_object('lines', v_shortages), NULL, NULL);
  END IF;

  RETURN v_shortages;
END;
$function$;

-- Adds the actor. The old three-argument version is replaced, not overloaded, so a call by name stays unambiguous.
DROP FUNCTION IF EXISTS public.pos_finalize_sale(UUID, UUID, NUMERIC);
CREATE OR REPLACE FUNCTION public.pos_finalize_sale(p_tenant_id UUID, p_id UUID, p_amount_paid NUMERIC, p_actor_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
AS $function$
DECLARE
  t public.transactions%ROWTYPE;
  v_paid NUMERIC;
  v_shortages JSONB;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  IF t.status = 'completed' THEN
    RETURN jsonb_build_object('alreadyCompleted', true, 'shortages', '[]'::jsonb);
  END IF;
  IF t.status <> 'pending' THEN
    RAISE EXCEPTION 'Cannot finalize transaction with status %', t.status;
  END IF;

  v_paid := COALESCE(p_amount_paid, t.total_amount);
  IF v_paid < t.total_amount THEN
    RAISE EXCEPTION 'Insufficient payment amount';
  END IF;

  UPDATE public.transactions
    SET status = 'completed', amount_paid = v_paid, change_amount = v_paid - t.total_amount
    WHERE id = p_id;

  PERFORM public.ledger_append(p_id, 'SALE_COMPLETED', p_actor_id, now(), t.transaction_id,
    jsonb_build_object('status', jsonb_build_array('pending', 'completed'), 'amountPaid', v_paid), NULL, NULL);
  v_shortages := public.pos_apply_sale(p_id, true);

  RETURN jsonb_build_object('alreadyCompleted', false, 'shortages', v_shortages);
END;
$function$;

-- Adds the operation key (the approval that decided the void).
DROP FUNCTION IF EXISTS public.pos_void_sale(UUID, UUID, TEXT, UUID);
CREATE OR REPLACE FUNCTION public.pos_void_sale(
  p_tenant_id UUID, p_id UUID, p_reason TEXT, p_voided_by UUID, p_operation_id TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
AS $function$
DECLARE
  t public.transactions%ROWTYPE;
  i RECORD;
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaction not found';
  END IF;
  IF t.status = 'voided' THEN
    RETURN t.status;
  END IF;

  UPDATE public.transactions
    SET status = 'voided', void_reason = p_reason, voided_by = p_voided_by, voided_at = now()
    WHERE id = p_id;

  IF t.status = 'completed' THEN
    FOR i IN
      SELECT ti.product_id, ti.quantity, ti.line_total, COALESCE(p.stock_behavior, 'TRACKED') AS stock_behavior
      FROM public.transaction_items ti
      LEFT JOIN public.products p ON p.id = ti.product_id
      WHERE ti.transaction_id = p_id AND ti.product_id IS NOT NULL
      ORDER BY ti.product_id
    LOOP
      IF i.stock_behavior = 'TRACKED' THEN
        PERFORM public.stock_apply(t.tenant_id, t.outlet_id, i.product_id, v_today, 0, 0, i.quantity, true, false);
      END IF;
      PERFORM public.add_daily_sale(t.tenant_id, i.product_id, t.outlet_id,
        (t.created_at AT TIME ZONE 'Asia/Jakarta')::date, -i.quantity, -i.line_total);
    END LOOP;
  END IF;

  PERFORM public.ledger_append(p_id, 'SALE_VOIDED', p_voided_by, now(), COALESCE(p_operation_id, t.transaction_id),
    jsonb_build_object('status', jsonb_build_array(t.status, 'voided'), 'stockReturned', t.status = 'completed'),
    p_reason, NULL);

  RETURN t.status;
END;
$function$;

-- ─── Sales made before this migration ────────────────────────────────────────

-- One LEGACY_SNAPSHOT per existing sale: its state now, dated when it was made. Its earlier history is not known.
INSERT INTO public.transaction_events (tenant_id, transaction_id, seq, event_type, operation_id, actor_id,
                                       occurred_at, snapshot, metadata)
SELECT t.tenant_id, t.id, 1, 'LEGACY_SNAPSHOT', 'legacy:' || t.transaction_id, t.cashier_id,
       COALESCE(t.created_at, now()), public.ledger_snapshot(t.id), jsonb_build_object('backfilled', true)
FROM public.transactions t
WHERE NOT EXISTS (SELECT 1 FROM public.transaction_events e WHERE e.transaction_id = t.id);

-- ─── Permissions ─────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.ledger_snapshot(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ledger_append(UUID, TEXT, UUID, TIMESTAMPTZ, TEXT, JSONB, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.transaction_events_append_only() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_create_sale(JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_apply_sale(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_finalize_sale(UUID, UUID, NUMERIC, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pos_void_sale(UUID, UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ledger_snapshot(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.ledger_append(UUID, TEXT, UUID, TIMESTAMPTZ, TEXT, JSONB, TEXT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_create_sale(JSONB, JSONB, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_apply_sale(UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_finalize_sale(UUID, UUID, NUMERIC, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.pos_void_sale(UUID, UUID, TEXT, UUID, TEXT) TO service_role;
