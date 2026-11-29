-- 065_integrity_constraints.sql
--
-- The database refuses data that breaks the sale rules, whatever code writes it (docs/ACID_AUDIT_REPORT.md F9):
--   * CHECKs on statuses, amounts, quantities and refunds;
--   * child rows must belong to the same tenant as their sale, payment or refund (triggers);
--   * a sale's status only moves forward: pending -> completed | voided, completed -> voided | refunded;
--     a payment's: pending -> paid | cancelled | expired | failed;
--   * once a sale is no longer pending, its amounts do not change (refunds are recorded on their own rows),
--     its items are never edited, and neither sales nor items are deleted, except by a purge of a whole tenant
--     with SET LOCAL lakupos.ledger_purge = 'on' (as migration 062 allows for the history).
-- Production data was checked first: no row breaks any of these. Each CHECK is added NOT VALID and then
-- validated, so a failure names the constraint without leaving it half applied.

-- ─── Amounts, quantities, statuses ───────────────────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'transactions_status_known') THEN
    ALTER TABLE public.transactions ADD CONSTRAINT transactions_status_known
      CHECK (status IN ('pending', 'completed', 'voided', 'refunded')) NOT VALID;
    ALTER TABLE public.transactions ADD CONSTRAINT transactions_amounts_not_negative
      CHECK (subtotal >= 0 AND total_amount >= 0 AND COALESCE(discount_amount, 0) >= 0 AND COALESCE(tax_amount, 0) >= 0
             AND amount_paid >= 0 AND COALESCE(change_amount, 0) >= 0) NOT VALID;
    ALTER TABLE public.transactions ADD CONSTRAINT transactions_refund_within_total
      CHECK (refund_amount IS NULL OR (refund_amount >= 0 AND refund_amount <= total_amount)) NOT VALID;
    ALTER TABLE public.transactions ADD CONSTRAINT transactions_completed_paid
      CHECK (status NOT IN ('completed', 'refunded') OR amount_paid >= total_amount) NOT VALID;

    ALTER TABLE public.transaction_items ADD CONSTRAINT transaction_items_quantity_positive CHECK (quantity > 0) NOT VALID;
    ALTER TABLE public.transaction_items ADD CONSTRAINT transaction_items_amounts_not_negative
      CHECK (unit_price >= 0 AND line_total >= 0 AND (list_price IS NULL OR list_price >= 0)) NOT VALID;
    ALTER TABLE public.transaction_items ADD CONSTRAINT transaction_items_line_total
      CHECK (abs(line_total - quantity * unit_price) <= 0.01) NOT VALID;

    ALTER TABLE public.payments ADD CONSTRAINT payments_status_known
      CHECK (status IN ('pending', 'paid', 'cancelled', 'expired', 'failed')) NOT VALID;
    ALTER TABLE public.payments ADD CONSTRAINT payments_amount_not_negative CHECK (amount >= 0) NOT VALID;
    ALTER TABLE public.payments ADD CONSTRAINT payments_tenant_required CHECK (tenant_id IS NOT NULL) NOT VALID;

    ALTER TABLE public.stock_movements ADD CONSTRAINT stock_movements_quantity_positive CHECK (quantity > 0) NOT VALID;
    ALTER TABLE public.daily_stock ADD CONSTRAINT daily_stock_balances
      CHECK (COALESCE(stock_in, 0) >= 0 AND COALESCE(stock_out, 0) >= 0
             AND stock_akhir = COALESCE(stock_awal, 0) + COALESCE(stock_in, 0) - COALESCE(stock_out, 0)) NOT VALID;
  END IF;
END $$;

ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_status_known;
ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_amounts_not_negative;
ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_refund_within_total;
ALTER TABLE public.transactions VALIDATE CONSTRAINT transactions_completed_paid;
ALTER TABLE public.transaction_items VALIDATE CONSTRAINT transaction_items_quantity_positive;
ALTER TABLE public.transaction_items VALIDATE CONSTRAINT transaction_items_amounts_not_negative;
ALTER TABLE public.transaction_items VALIDATE CONSTRAINT transaction_items_line_total;
ALTER TABLE public.payments VALIDATE CONSTRAINT payments_status_known;
ALTER TABLE public.payments VALIDATE CONSTRAINT payments_amount_not_negative;
ALTER TABLE public.payments VALIDATE CONSTRAINT payments_tenant_required;
ALTER TABLE public.stock_movements VALIDATE CONSTRAINT stock_movements_quantity_positive;
ALTER TABLE public.daily_stock VALIDATE CONSTRAINT daily_stock_balances;

-- ─── Same tenant as the sale ─────────────────────────────────────────────────

-- A trigger rather than composite foreign keys: a second foreign key between the same tables makes the API's
-- embedded reads (transactions with their items, approvals with their sale) ambiguous, and they fail. The first
-- version of this migration did that on production for about 25 minutes (log entry 40); these drops undo it.
ALTER TABLE public.transaction_items DROP CONSTRAINT IF EXISTS transaction_items_same_tenant;
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_same_tenant;
ALTER TABLE public.payment_confirmations DROP CONSTRAINT IF EXISTS payment_confirmations_same_tenant;
ALTER TABLE public.transaction_approvals DROP CONSTRAINT IF EXISTS transaction_approvals_same_tenant;
ALTER TABLE public.transaction_events DROP CONSTRAINT IF EXISTS transaction_events_same_tenant;
ALTER TABLE public.transaction_refunds DROP CONSTRAINT IF EXISTS transaction_refunds_same_tenant;
ALTER TABLE public.transaction_refund_items DROP CONSTRAINT IF EXISTS transaction_refund_items_same_tenant;
ALTER TABLE public.promotion_usage DROP CONSTRAINT IF EXISTS promotion_usage_same_tenant;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_id_tenant_key;
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_id_tenant_key;
ALTER TABLE public.transaction_refunds DROP CONSTRAINT IF EXISTS transaction_refunds_id_tenant_key;

-- Rows that hang off a sale carry the sale's tenant.
CREATE OR REPLACE FUNCTION public.same_tenant_as_sale()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.transaction_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM
     (SELECT tenant_id FROM public.transactions WHERE id = NEW.transaction_id) THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: % row does not belong to the sale''s tenant', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$function$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['transaction_items', 'payments', 'transaction_approvals', 'transaction_events',
                           'transaction_refunds', 'promotion_usage'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_same_tenant', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF tenant_id, transaction_id ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION public.same_tenant_as_sale()', t || '_same_tenant', t);
  END LOOP;
END $$;

-- Confirmations and refund lines hang off a payment and a refund.
CREATE OR REPLACE FUNCTION public.same_tenant_as_parent()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
DECLARE
  v_parent UUID;
BEGIN
  IF TG_TABLE_NAME = 'payment_confirmations' THEN
    SELECT tenant_id INTO v_parent FROM public.payments WHERE id = NEW.payment_id;
  ELSE
    SELECT tenant_id INTO v_parent FROM public.transaction_refunds WHERE id = NEW.refund_id;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM v_parent THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: % row does not belong to its parent''s tenant', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS payment_confirmations_same_tenant ON public.payment_confirmations;
CREATE TRIGGER payment_confirmations_same_tenant BEFORE INSERT OR UPDATE ON public.payment_confirmations
  FOR EACH ROW EXECUTE FUNCTION public.same_tenant_as_parent();
DROP TRIGGER IF EXISTS transaction_refund_items_same_tenant ON public.transaction_refund_items;
CREATE TRIGGER transaction_refund_items_same_tenant BEFORE INSERT OR UPDATE ON public.transaction_refund_items
  FOR EACH ROW EXECUTE FUNCTION public.same_tenant_as_parent();

-- ─── Status moves forward; a finished sale keeps its amounts and items ───────

CREATE OR REPLACE FUNCTION public.transactions_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('lakupos.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Sales are never deleted (void or refund them)';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'pending'   AND NEW.status IN ('completed', 'voided'))
    OR (OLD.status = 'completed' AND NEW.status IN ('voided', 'refunded'))
  ) THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION:%:%', OLD.status, NEW.status;
  END IF;

  IF OLD.status <> 'pending' AND (
       NEW.subtotal IS DISTINCT FROM OLD.subtotal OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
    OR NEW.discount_amount IS DISTINCT FROM OLD.discount_amount OR NEW.tax_amount IS DISTINCT FROM OLD.tax_amount
    OR NEW.amount_paid IS DISTINCT FROM OLD.amount_paid OR NEW.change_amount IS DISTINCT FROM OLD.change_amount
    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.outlet_id IS DISTINCT FROM OLD.outlet_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
  ) THEN
    RAISE EXCEPTION 'A finished sale keeps its amounts (record a refund instead)';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS transactions_guard ON public.transactions;
CREATE TRIGGER transactions_guard
  BEFORE UPDATE OR DELETE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.transactions_guard();

CREATE OR REPLACE FUNCTION public.transaction_items_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('lakupos.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Sale items are never changed or deleted (refund them instead)';
END;
$function$;

DROP TRIGGER IF EXISTS transaction_items_guard ON public.transaction_items;
CREATE TRIGGER transaction_items_guard
  BEFORE UPDATE OR DELETE ON public.transaction_items
  FOR EACH ROW EXECUTE FUNCTION public.transaction_items_guard();

CREATE OR REPLACE FUNCTION public.payments_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('lakupos.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Payments are never deleted';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'pending' AND NEW.status IN ('paid', 'cancelled', 'expired', 'failed')) THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION:%:%', OLD.status, NEW.status;
  END IF;
  IF NEW.amount IS DISTINCT FROM OLD.amount OR NEW.transaction_id IS DISTINCT FROM OLD.transaction_id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'A payment keeps its amount and sale';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS payments_guard ON public.payments;
CREATE TRIGGER payments_guard
  BEFORE UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.payments_guard();

-- Refund records are append-only too.
CREATE OR REPLACE FUNCTION public.refunds_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('lakupos.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Refunds are never changed or deleted';
END;
$function$;

DROP TRIGGER IF EXISTS transaction_refunds_append_only ON public.transaction_refunds;
CREATE TRIGGER transaction_refunds_append_only
  BEFORE UPDATE OR DELETE ON public.transaction_refunds
  FOR EACH ROW EXECUTE FUNCTION public.refunds_append_only();
DROP TRIGGER IF EXISTS transaction_refund_items_append_only ON public.transaction_refund_items;
CREATE TRIGGER transaction_refund_items_append_only
  BEFORE UPDATE OR DELETE ON public.transaction_refund_items
  FOR EACH ROW EXECUTE FUNCTION public.refunds_append_only();

REVOKE ALL ON FUNCTION public.transactions_guard(), public.transaction_items_guard(), public.payments_guard(),
  public.refunds_append_only(), public.same_tenant_as_sale(), public.same_tenant_as_parent() FROM PUBLIC, anon, authenticated;
