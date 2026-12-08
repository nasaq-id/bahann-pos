


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE TYPE "public"."business_type" AS ENUM (
    'FNB',
    'RETAIL',
    'SERVICE',
    'HYBRID'
);


ALTER TYPE "public"."business_type" OWNER TO "postgres";


CREATE TYPE "public"."item_type" AS ENUM (
    'PRODUCT',
    'MENU',
    'SERVICE',
    'PACKAGE'
);


ALTER TYPE "public"."item_type" OWNER TO "postgres";


CREATE TYPE "public"."pricing_model" AS ENUM (
    'FIXED',
    'TIERED',
    'TIME_BASED'
);


ALTER TYPE "public"."pricing_model" OWNER TO "postgres";


CREATE TYPE "public"."stock_behavior" AS ENUM (
    'TRACKED',
    'UNTRACKED',
    'CONSUMED'
);


ALTER TYPE "public"."stock_behavior" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."add_daily_sale"("p_tenant_id" "uuid", "p_product_id" "uuid", "p_outlet_id" "uuid", "p_sale_date" "date", "p_quantity" integer, "p_revenue" numeric) RETURNS "void"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  INSERT INTO public.daily_sales (tenant_id, product_id, outlet_id, sale_date, quantity_sold, revenue)
    VALUES (p_tenant_id, p_product_id, p_outlet_id, p_sale_date, GREATEST(p_quantity, 0), GREATEST(p_revenue, 0))
    ON CONFLICT (product_id, outlet_id, sale_date) DO UPDATE
      SET quantity_sold = GREATEST(public.daily_sales.quantity_sold + p_quantity, 0),
          revenue       = GREATEST(COALESCE(public.daily_sales.revenue, 0) + p_revenue, 0)
      WHERE public.daily_sales.tenant_id = p_tenant_id;
END;
$$;


ALTER FUNCTION "public"."add_daily_sale"("p_tenant_id" "uuid", "p_product_id" "uuid", "p_outlet_id" "uuid", "p_sale_date" "date", "p_quantity" integer, "p_revenue" numeric) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."approve_shift"("p_shift_id" "uuid", "p_approver_id" "uuid", "p_manager_note" "text" DEFAULT NULL::"text", "p_action" "text" DEFAULT 'approve'::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_shift RECORD;
BEGIN
  SELECT * INTO v_shift FROM public.shifts WHERE id = p_shift_id;

  IF v_shift IS NULL THEN
    RAISE EXCEPTION 'Shift not found';
  END IF;

  IF v_shift.status != 'pending_approval' THEN
    RAISE EXCEPTION 'Shift is not pending approval (current status: %)', v_shift.status;
  END IF;

  IF p_action = 'approve' THEN
    UPDATE public.shifts
    SET
      status = 'closed',
      approved_by = p_approver_id,
      approved_at = now(),
      closed_at = COALESCE(closed_at, now()),
      manager_note = p_manager_note,
      expected_cash = COALESCE(expected_cash, public.compute_expected_cash(p_shift_id))
    WHERE id = p_shift_id;
  ELSIF p_action = 'reject' THEN
    UPDATE public.shifts
    SET
      status = 'rejected',
      closed_at = COALESCE(closed_at, now()),
      manager_note = p_manager_note
    WHERE id = p_shift_id;
  ELSE
    RAISE EXCEPTION 'Invalid action: %', p_action;
  END IF;
END;
$$;


ALTER FUNCTION "public"."approve_shift"("p_shift_id" "uuid", "p_approver_id" "uuid", "p_manager_note" "text", "p_action" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assign_missing_barcodes"("p_tenant_id" "uuid", "p_product_ids" "uuid"[] DEFAULT NULL::"uuid"[]) RETURNS TABLE("product_id" "uuid", "barcode" "text")
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_product UUID;
  v_code    TEXT;
BEGIN
  FOR v_product IN
    SELECT p.id FROM public.products p
    WHERE p.tenant_id = p_tenant_id
      AND (p.barcode IS NULL OR p.barcode = '')
      AND (p_product_ids IS NULL OR p.id = ANY (p_product_ids))
    ORDER BY p.name
    FOR UPDATE
  LOOP
    LOOP
      SELECT public.internal_ean13(n) INTO v_code FROM public.next_product_codes(p_tenant_id, 'barcode', 1) AS n;
      EXIT WHEN NOT EXISTS (
        SELECT 1 FROM public.products x WHERE x.tenant_id = p_tenant_id AND x.barcode = v_code
      );
    END LOOP;
    UPDATE public.products SET barcode = v_code WHERE id = v_product;
    product_id := v_product;
    barcode := v_code;
    RETURN NEXT;
  END LOOP;
END;
$$;


ALTER FUNCTION "public"."assign_missing_barcodes"("p_tenant_id" "uuid", "p_product_ids" "uuid"[]) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."check_rate_limit"("p_key" "text", "p_window_seconds" integer, "p_max_requests" integer) RETURNS TABLE("allowed" boolean, "remaining" integer, "reset_at" timestamp with time zone)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_now    timestamptz := now();
  v_window interval    := make_interval(secs => p_window_seconds);
  v_row    public.rate_limits%ROWTYPE;
BEGIN
  INSERT INTO public.rate_limits AS rl (key, window_start, count, updated_at)
  VALUES (p_key, v_now, 1, v_now)
  ON CONFLICT (key) DO UPDATE
    SET count = CASE
          WHEN rl.window_start <= v_now - v_window THEN 1
          ELSE rl.count + 1
        END,
        window_start = CASE
          WHEN rl.window_start <= v_now - v_window THEN v_now
          ELSE rl.window_start
        END,
        updated_at = v_now
  RETURNING * INTO v_row;

  RETURN QUERY
    SELECT v_row.count <= p_max_requests,
           GREATEST(p_max_requests - v_row.count, 0),
           v_row.window_start + v_window;
END;
$$;


ALTER FUNCTION "public"."check_rate_limit"("p_key" "text", "p_window_seconds" integer, "p_max_requests" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."claim_member_voucher"("p_tenant_id" "uuid", "p_customer_id" "uuid", "p_code" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v public.member_vouchers;
BEGIN
  SELECT * INTO v FROM public.member_vouchers
    WHERE tenant_id = p_tenant_id AND code = upper(btrim(p_code))
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'VOUCHER_NOT_FOUND'; END IF;
  IF v.customer_id <> p_customer_id THEN RAISE EXCEPTION 'VOUCHER_OTHER_CUSTOMER'; END IF;
  IF v.status <> 'issued' THEN RAISE EXCEPTION 'VOUCHER_NOT_AVAILABLE'; END IF;
  IF v.expires_at IS NOT NULL AND v.expires_at < now() THEN RAISE EXCEPTION 'VOUCHER_EXPIRED'; END IF;

  UPDATE public.member_vouchers SET status = 'redeemed', redeemed_at = now() WHERE id = v.id;
  RETURN jsonb_build_object('id', v.id, 'code', v.code, 'reward', v.reward);
END;
$$;


ALTER FUNCTION "public"."claim_member_voucher"("p_tenant_id" "uuid", "p_customer_id" "uuid", "p_code" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."claim_offline_op"("p_tenant_id" "uuid", "p_op_id" "uuid", "p_kind" "text", "p_user_id" "uuid", "p_device_id" "text", "p_occurred_at" timestamp with time zone) RETURNS TABLE("claimed" boolean, "status" "text", "result" "jsonb", "error" "text")
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  INSERT INTO public.offline_ops (tenant_id, op_id, kind, user_id, device_id, status, occurred_at)
    VALUES (p_tenant_id, p_op_id, p_kind, p_user_id, p_device_id, 'processing', p_occurred_at)
    ON CONFLICT (tenant_id, op_id) DO NOTHING;
  IF FOUND THEN
    RETURN QUERY SELECT true, 'processing'::TEXT, NULL::JSONB, NULL::TEXT;
    RETURN;
  END IF;

  -- Take over a claim abandoned by a crashed request.
  UPDATE public.offline_ops o SET updated_at = now()
    WHERE o.tenant_id = p_tenant_id AND o.op_id = p_op_id
      AND o.status = 'processing' AND o.updated_at < now() - interval '2 minutes';
  IF FOUND THEN
    RETURN QUERY SELECT true, 'processing'::TEXT, NULL::JSONB, NULL::TEXT;
    RETURN;
  END IF;

  RETURN QUERY SELECT false, o.status, o.result, o.error
    FROM public.offline_ops o WHERE o.tenant_id = p_tenant_id AND o.op_id = p_op_id;
END;
$$;


ALTER FUNCTION "public"."claim_offline_op"("p_tenant_id" "uuid", "p_op_id" "uuid", "p_kind" "text", "p_user_id" "uuid", "p_device_id" "text", "p_occurred_at" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."cleanup_expired_refresh_tokens"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  DELETE FROM refresh_tokens
  WHERE expires_at < NOW()
    OR (used_at IS NOT NULL AND used_at < NOW() - INTERVAL '7 days')
    OR (revoked_at IS NOT NULL AND revoked_at < NOW() - INTERVAL '30 days');
END;
$$;


ALTER FUNCTION "public"."cleanup_expired_refresh_tokens"() OWNER TO "postgres";


COMMENT ON FUNCTION "public"."cleanup_expired_refresh_tokens"() IS 'Cleanup expired, used, and revoked refresh tokens';



CREATE OR REPLACE FUNCTION "public"."compute_expected_cash"("p_shift_id" "uuid") RETURNS numeric
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  SELECT
    s.opening_cash
    + public.shift_cash_sales(s.id)
    - public.shift_cash_refunds(s.id)
    + COALESCE(s.cash_in, 0)
    - COALESCE(s.cash_out, 0)
  FROM public.shifts s
  WHERE s.id = p_shift_id;
$$;


ALTER FUNCTION "public"."compute_expected_cash"("p_shift_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."current_stock_levels"("p_tenant_id" "uuid") RETURNS TABLE("product_id" "uuid", "outlet_id" "uuid", "stock" integer, "stock_date" "date")
    LANGUAGE "sql" STABLE
    AS $$
  SELECT DISTINCT ON (d.product_id, d.outlet_id) d.product_id, d.outlet_id, d.stock_akhir, d.stock_date
  FROM public.daily_stock d
  WHERE d.tenant_id = p_tenant_id
  ORDER BY d.product_id, d.outlet_id, d.stock_date DESC;
$$;


ALTER FUNCTION "public"."current_stock_levels"("p_tenant_id" "uuid") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."users" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "email" character varying(255) NOT NULL,
    "name" character varying(255) NOT NULL,
    "password_hash" character varying(255) NOT NULL,
    "outlet_id" "uuid",
    "role" character varying(50) DEFAULT 'user'::character varying,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "permissions" "jsonb" DEFAULT '{}'::"jsonb",
    "plan" character varying(20) DEFAULT 'free'::character varying NOT NULL,
    "whatsapp_number" character varying(20),
    "is_trial" boolean DEFAULT false NOT NULL,
    "trial_ends_at" timestamp with time zone,
    "email_verified_at" timestamp with time zone,
    "email_verify_token" character varying(128),
    "is_suspended" boolean DEFAULT false NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "pin_code_hash" character varying(255),
    "plan_expires_at" timestamp with time zone,
    CONSTRAINT "valid_plan" CHECK ((("plan")::"text" = ANY ((ARRAY['free'::character varying, 'warung'::character varying, 'starter'::character varying, 'professional'::character varying, 'business'::character varying, 'enterprise'::character varying, 'custom'::character varying])::"text"[])))
);


ALTER TABLE "public"."users" OWNER TO "postgres";


COMMENT ON TABLE "public"."users" IS 'User accounts for authentication and authorization';



COMMENT ON COLUMN "public"."users"."email" IS 'User email address (unique)';



COMMENT ON COLUMN "public"."users"."password_hash" IS 'Bcrypt hashed password';



COMMENT ON COLUMN "public"."users"."outlet_id" IS 'Associated outlet for the user';



COMMENT ON COLUMN "public"."users"."role" IS 'User role (admin, manager, user, etc.)';



COMMENT ON COLUMN "public"."users"."pin_code_hash" IS 'Bcrypt hash of 4-6 digit PIN for approval verification (kepala toko)';



CREATE OR REPLACE FUNCTION "public"."effective_plan"("u" "public"."users") RETURNS "text"
    LANGUAGE "sql" STABLE
    AS $$
  SELECT CASE
    WHEN u.plan IS NULL OR u.plan = 'free' THEN 'free'
    WHEN u.is_trial AND u.trial_ends_at IS NOT NULL
         AND now() > u.trial_ends_at + public.plan_grace_period() THEN 'free'
    WHEN NOT COALESCE(u.is_trial, false) AND u.plan_expires_at IS NOT NULL
         AND now() > u.plan_expires_at + public.plan_grace_period() THEN 'free'
    ELSE u.plan
  END;
$$;


ALTER FUNCTION "public"."effective_plan"("u" "public"."users") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_daily_expense_summary"("p_outlet_id" "uuid", "p_date" "date" DEFAULT CURRENT_DATE) RETURNS TABLE("category" "text", "total" numeric, "count" bigint)
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    oe.category,
    SUM(oe.amount) as total,
    COUNT(*) as count
  FROM operational_expenses oe
  WHERE oe.outlet_id = p_outlet_id
    AND oe.expense_date = p_date
    AND oe.is_voided = false
  GROUP BY oe.category
  ORDER BY total DESC;
END;
$$;


ALTER FUNCTION "public"."get_daily_expense_summary"("p_outlet_id" "uuid", "p_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_expense_summary"("p_outlet_ids" "uuid"[], "p_start_date" "date", "p_end_date" "date") RETURNS TABLE("total_expenses" numeric, "expense_count" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  SELECT
    COALESCE(SUM(e.amount), 0) AS total_expenses,
    COUNT(e.id)                AS expense_count
  FROM operational_expenses e
  WHERE e.is_voided    = false
    AND e.outlet_id    = ANY(p_outlet_ids)
    AND e.expense_date >= p_start_date
    AND e.expense_date <= p_end_date;
$$;


ALTER FUNCTION "public"."get_expense_summary"("p_outlet_ids" "uuid"[], "p_start_date" "date", "p_end_date" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_sales_summary"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) RETURNS TABLE("total_revenue" numeric, "transaction_count" bigint, "total_items_sold" bigint, "total_cogs" numeric, "uncosted_lines" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  WITH sales AS (
    SELECT
      COALESCE(SUM(t.total_amount), 0)     AS revenue,
      COUNT(t.id)                           AS cnt,
      COALESCE(SUM(ti.qty), 0)              AS qty,
      COALESCE(SUM(ti.cogs), 0)             AS cogs,
      COALESCE(SUM(ti.uncosted), 0)         AS uncosted
    FROM public.transactions t
    LEFT JOIN (
      SELECT transaction_id, SUM(quantity) AS qty, SUM(quantity * unit_cost) AS cogs,
             COUNT(*) FILTER (WHERE unit_cost IS NULL) AS uncosted
      FROM public.transaction_items GROUP BY transaction_id
    ) ti ON ti.transaction_id = t.id
    WHERE t.status IN ('completed', 'refunded') AND t.outlet_id = ANY(p_outlet_ids)
      AND t.created_at >= p_start_date AND t.created_at <= p_end_date
  ), refund_rows AS (
    SELECT r.id, r.amount
    FROM public.transaction_refunds r
    JOIN public.transactions t ON t.id = r.transaction_id
    WHERE t.outlet_id = ANY(p_outlet_ids) AND r.created_at >= p_start_date AND r.created_at <= p_end_date
  ), refunds AS (
    SELECT
      (SELECT COALESCE(SUM(amount), 0) FROM refund_rows) AS amount,
      (SELECT COALESCE(SUM(ri.quantity), 0) FROM public.transaction_refund_items ri WHERE ri.refund_id IN (SELECT id FROM refund_rows)) AS qty,
      -- Returned to stock: its cost is no longer a cost of what was sold.
      (SELECT COALESCE(SUM(ri.quantity * i.unit_cost), 0) FROM public.transaction_refund_items ri
         JOIN public.transaction_items i ON i.id = ri.transaction_item_id
         WHERE ri.refund_id IN (SELECT id FROM refund_rows) AND ri.restock) AS cogs
  )
  SELECT s.revenue - r.amount, s.cnt, (s.qty - r.qty)::bigint, s.cogs - r.cogs, s.uncosted::bigint
  FROM sales s, refunds r;
$$;


ALTER FUNCTION "public"."get_sales_summary"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_sales_trend"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) RETURNS TABLE("sale_date" "date", "revenue" numeric, "items_sold" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  WITH moves AS (
    SELECT (t.created_at AT TIME ZONE 'Asia/Jakarta')::date AS d, t.total_amount AS revenue,
           COALESCE((SELECT SUM(quantity) FROM public.transaction_items i WHERE i.transaction_id = t.id), 0) AS qty
    FROM public.transactions t
    WHERE t.status IN ('completed', 'refunded') AND t.outlet_id = ANY(p_outlet_ids)
      AND t.created_at >= p_start_date AND t.created_at <= p_end_date
    UNION ALL
    SELECT (r.created_at AT TIME ZONE 'Asia/Jakarta')::date, -r.amount,
           -COALESCE((SELECT SUM(quantity) FROM public.transaction_refund_items ri WHERE ri.refund_id = r.id), 0)
    FROM public.transaction_refunds r
    JOIN public.transactions t ON t.id = r.transaction_id
    WHERE t.outlet_id = ANY(p_outlet_ids) AND r.created_at >= p_start_date AND r.created_at <= p_end_date
  )
  SELECT d, SUM(revenue), SUM(qty)::bigint FROM moves GROUP BY d ORDER BY d;
$$;


ALTER FUNCTION "public"."get_sales_trend"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_top_products"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone, "p_limit" integer DEFAULT 5) RETURNS TABLE("product_id" "uuid", "product_name" "text", "product_sku" "text", "total_quantity" bigint, "total_revenue" numeric)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  WITH moves AS (
    SELECT ti.product_id, ti.product_name, ti.product_sku, ti.quantity AS qty, ti.line_total AS revenue
    FROM public.transaction_items ti
    JOIN public.transactions t ON t.id = ti.transaction_id
    WHERE t.status IN ('completed', 'refunded') AND t.outlet_id = ANY(p_outlet_ids)
      AND t.created_at >= p_start_date AND t.created_at <= p_end_date
    UNION ALL
    SELECT i.product_id, i.product_name, i.product_sku, -ri.quantity, -ri.amount
    FROM public.transaction_refund_items ri
    JOIN public.transaction_refunds r ON r.id = ri.refund_id
    JOIN public.transaction_items i ON i.id = ri.transaction_item_id
    JOIN public.transactions t ON t.id = r.transaction_id
    WHERE t.outlet_id = ANY(p_outlet_ids) AND r.created_at >= p_start_date AND r.created_at <= p_end_date
  )
  SELECT product_id, product_name, product_sku, SUM(qty)::bigint, SUM(revenue)
  FROM moves
  GROUP BY product_id, product_name, product_sku
  HAVING SUM(qty) > 0
  ORDER BY SUM(qty) DESC
  LIMIT p_limit;
$$;


ALTER FUNCTION "public"."get_top_products"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone, "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."get_user_outlet_ids"("p_user_id" "uuid", "p_tenant_id" "uuid") RETURNS "uuid"[]
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  SELECT COALESCE(
    -- If user has TENANT scope, return ALL outlets in tenant
    (SELECT array_agg(DISTINCT o.id)
     FROM public.user_role_assignments ura
     JOIN public.roles r ON r.id = ura.role_id
     CROSS JOIN public.outlets o
     WHERE ura.user_id = p_user_id
       AND ura.tenant_id = p_tenant_id
       AND ura.scope_type = 'TENANT'
       AND o.tenant_id = p_tenant_id
    ),
    -- Otherwise return only assigned outlets
    (SELECT array_agg(DISTINCT
      CASE
        WHEN ura.scope_type = 'OUTLET' THEN ura.outlet_id
        WHEN ura.scope_type = 'OUTLET_GROUP' THEN ogm.outlet_id
      END
     )
     FROM public.user_role_assignments ura
     LEFT JOIN public.outlet_group_members ogm ON ogm.outlet_group_id = ura.outlet_group_id
     WHERE ura.user_id = p_user_id
       AND ura.tenant_id = p_tenant_id
       AND ura.scope_type IN ('OUTLET', 'OUTLET_GROUP')
    ),
    ARRAY[]::uuid[]
  );
$$;


ALTER FUNCTION "public"."get_user_outlet_ids"("p_user_id" "uuid", "p_tenant_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."grant_plan"("p_user_id" "uuid", "p_plan" "text", "p_days" integer DEFAULT 30) RETURNS timestamp with time zone
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_user public.users;
  v_expires timestamptz;
BEGIN
  SELECT * INTO v_user FROM public.users WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found: %', p_user_id;
  END IF;

  -- 'free' never ends; 'custom' ends only when the contract does, by hand.
  IF p_plan IN ('free', 'custom') THEN
    v_expires := NULL;
  ELSIF v_user.plan = p_plan
        AND NOT COALESCE(v_user.is_trial, false)
        AND v_user.plan_expires_at IS NOT NULL
        AND v_user.plan_expires_at > now() THEN
    v_expires := v_user.plan_expires_at + make_interval(days => p_days);
  ELSE
    v_expires := now() + make_interval(days => p_days);
  END IF;

  UPDATE public.users
  SET plan = p_plan,
      is_trial = false,
      trial_ends_at = NULL,
      plan_expires_at = v_expires
  WHERE id = p_user_id;

  -- Keep the tenant's copy in step for the tenant this user owns.
  UPDATE public.tenants SET plan = p_plan WHERE owner_user_id = p_user_id;

  RETURN v_expires;
END;
$$;


ALTER FUNCTION "public"."grant_plan"("p_user_id" "uuid", "p_plan" "text", "p_days" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."internal_ean13"("p_n" bigint) RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    AS $$
DECLARE
  v_body TEXT;
  v_sum  INTEGER := 0;
  i      INTEGER;
BEGIN
  IF p_n < 1 OR p_n > 9999999999 THEN
    RAISE EXCEPTION 'barcode number out of range: %', p_n;
  END IF;
  v_body := '20' || lpad(p_n::TEXT, 10, '0');
  FOR i IN 1..12 LOOP
    v_sum := v_sum + substr(v_body, i, 1)::INTEGER * CASE WHEN i % 2 = 1 THEN 1 ELSE 3 END;
  END LOOP;
  RETURN v_body || ((10 - v_sum % 10) % 10)::TEXT;
END;
$$;


ALTER FUNCTION "public"."internal_ean13"("p_n" bigint) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."ledger_append"("p_transaction_id" "uuid", "p_event_type" "text", "p_actor_id" "uuid", "p_occurred_at" timestamp with time zone, "p_operation_id" "text", "p_changes" "jsonb", "p_reason" "text", "p_metadata" "jsonb") RETURNS "uuid"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."ledger_append"("p_transaction_id" "uuid", "p_event_type" "text", "p_actor_id" "uuid", "p_occurred_at" timestamp with time zone, "p_operation_id" "text", "p_changes" "jsonb", "p_reason" "text", "p_metadata" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."ledger_snapshot"("p_transaction_id" "uuid") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    AS $$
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
$$;


ALTER FUNCTION "public"."ledger_snapshot"("p_transaction_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."link_voucher_to_sale"("p_voucher_id" "uuid", "p_transaction_id" "uuid") RETURNS "void"
    LANGUAGE "sql"
    AS $$
  UPDATE public.member_vouchers SET redeemed_transaction_id = p_transaction_id
    WHERE id = p_voucher_id AND status = 'redeemed' AND redeemed_transaction_id IS NULL;
$$;


ALTER FUNCTION "public"."link_voucher_to_sale"("p_voucher_id" "uuid", "p_transaction_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."loyalty_award_stamps"("p_transaction_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_tx        public.transactions;
  v_program   public.loyalty_programs;
  v_required  INTEGER;
  v_min_spend NUMERIC;
  v_valid     INTEGER;
  v_inserted  INTEGER;
  v_balance   INTEGER;
  v_voucher   UUID;
  v_code      TEXT;
  v_codes     TEXT[] := ARRAY[]::TEXT[];
BEGIN
  SELECT * INTO v_tx FROM public.transactions WHERE id = p_transaction_id;
  IF NOT FOUND OR v_tx.status <> 'completed' OR v_tx.customer_id IS NULL THEN
    RETURN jsonb_build_object('awarded', false, 'reason', 'not_eligible_sale');
  END IF;

  -- Serialise awards for this customer so concurrent sales cannot both cross the target.
  PERFORM 1 FROM public.customers
    WHERE id = v_tx.customer_id AND tenant_id = v_tx.tenant_id AND is_member
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('awarded', false, 'reason', 'not_member');
  END IF;

  SELECT * INTO v_program FROM public.loyalty_programs
    WHERE tenant_id = v_tx.tenant_id AND type = 'stamp' AND is_active;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('awarded', false, 'reason', 'no_program');
  END IF;

  v_required  := GREATEST(COALESCE((v_program.config ->> 'requiredStamps')::INTEGER, 10), 1);
  v_min_spend := COALESCE((v_program.config ->> 'minSpend')::NUMERIC, 0);
  v_valid     := NULLIF((v_program.config ->> 'voucherValidDays')::INTEGER, 0);

  -- A visit counts when the sale has at least one labour (SERVICE) line.
  IF v_tx.total_amount < v_min_spend OR NOT EXISTS (
    SELECT 1 FROM public.transaction_items ti
    JOIN public.products p ON p.id = ti.product_id
    WHERE ti.transaction_id = v_tx.id AND p.item_type = 'SERVICE'
  ) THEN
    RETURN jsonb_build_object('awarded', false, 'reason', 'not_qualifying');
  END IF;

  INSERT INTO public.loyalty_ledger (tenant_id, program_id, customer_id, transaction_id, delta, reason)
    VALUES (v_tx.tenant_id, v_program.id, v_tx.customer_id, v_tx.id, 1, 'earn')
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  SELECT COALESCE(SUM(delta), 0) INTO v_balance FROM public.loyalty_ledger
    WHERE program_id = v_program.id AND customer_id = v_tx.customer_id;

  WHILE v_inserted > 0 AND v_balance >= v_required LOOP
    v_code := 'SRV-' || upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 8));
    INSERT INTO public.member_vouchers
      (tenant_id, customer_id, program_id, code, reward, source, source_transaction_id, expires_at)
    VALUES
      (v_tx.tenant_id, v_tx.customer_id, v_program.id, v_code,
       COALESCE(v_program.config -> 'reward', '{"type": "free_service"}'::jsonb),
       'stamp_reward', v_tx.id,
       CASE WHEN v_valid IS NULL THEN NULL ELSE now() + make_interval(days => v_valid) END)
    RETURNING id INTO v_voucher;

    INSERT INTO public.loyalty_ledger (tenant_id, program_id, customer_id, transaction_id, voucher_id, delta, reason)
      VALUES (v_tx.tenant_id, v_program.id, v_tx.customer_id, NULL, v_voucher, -v_required, 'reward');

    v_balance := v_balance - v_required;
    v_codes := v_codes || v_code;
  END LOOP;

  RETURN jsonb_build_object(
    'awarded', v_inserted > 0, 'balance', v_balance, 'required', v_required, 'vouchers', to_jsonb(v_codes));
END;
$$;


ALTER FUNCTION "public"."loyalty_award_stamps"("p_transaction_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."loyalty_reverse_sale"("p_transaction_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_tx       public.transactions;
  v_earn     public.loyalty_ledger;
  v_reward   RECORD;
  v_reversed INTEGER := 0;
  v_voided   INTEGER := 0;
  v_returned INTEGER := 0;
BEGIN
  SELECT * INTO v_tx FROM public.transactions WHERE id = p_transaction_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('reversed', 0, 'voided', 0, 'returned', 0);
  END IF;

  IF v_tx.customer_id IS NOT NULL THEN
    PERFORM 1 FROM public.customers WHERE id = v_tx.customer_id FOR UPDATE;
  END IF;

  FOR v_earn IN
    SELECT * FROM public.loyalty_ledger WHERE transaction_id = v_tx.id AND reason = 'earn'
  LOOP
    INSERT INTO public.loyalty_ledger (tenant_id, program_id, customer_id, transaction_id, delta, reason)
      VALUES (v_earn.tenant_id, v_earn.program_id, v_earn.customer_id, v_tx.id, -v_earn.delta, 'reverse')
      ON CONFLICT DO NOTHING;
    IF FOUND THEN v_reversed := v_reversed + 1; END IF;
  END LOOP;

  FOR v_reward IN
    SELECT mv.id, mv.tenant_id, mv.program_id, mv.customer_id, l.delta
    FROM public.member_vouchers mv
    JOIN public.loyalty_ledger l ON l.voucher_id = mv.id AND l.reason = 'reward'
    WHERE mv.source_transaction_id = v_tx.id AND mv.status = 'issued'
    FOR UPDATE OF mv
  LOOP
    UPDATE public.member_vouchers
      SET status = 'void', voided_at = now(), void_reason = 'source sale voided or refunded'
      WHERE id = v_reward.id;
    INSERT INTO public.loyalty_ledger (tenant_id, program_id, customer_id, voucher_id, delta, reason)
      VALUES (v_reward.tenant_id, v_reward.program_id, v_reward.customer_id, v_reward.id, -v_reward.delta, 'restore');
    v_voided := v_voided + 1;
  END LOOP;

  UPDATE public.member_vouchers
    SET status = 'issued', redeemed_at = NULL, redeemed_transaction_id = NULL
    WHERE redeemed_transaction_id = v_tx.id AND status = 'redeemed';
  GET DIAGNOSTICS v_returned = ROW_COUNT;

  RETURN jsonb_build_object('reversed', v_reversed, 'voided', v_voided, 'returned', v_returned);
END;
$$;


ALTER FUNCTION "public"."loyalty_reverse_sale"("p_transaction_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."next_product_codes"("p_tenant_id" "uuid", "p_kind" "text", "p_count" integer DEFAULT 1) RETURNS SETOF bigint
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_last BIGINT;
BEGIN
  IF p_count < 1 OR p_count > 5000 THEN
    RAISE EXCEPTION 'p_count must be 1..5000';
  END IF;

  INSERT INTO public.product_code_counters (tenant_id, kind, last_value)
    VALUES (p_tenant_id, p_kind, p_count)
    ON CONFLICT (tenant_id, kind)
    DO UPDATE SET last_value = public.product_code_counters.last_value + p_count, updated_at = now()
    RETURNING last_value INTO v_last;

  RETURN QUERY SELECT generate_series(v_last - p_count + 1, v_last);
END;
$$;


ALTER FUNCTION "public"."next_product_codes"("p_tenant_id" "uuid", "p_kind" "text", "p_count" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."owner_notices"("p_tenant_id" "uuid", "p_before" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_limit" integer DEFAULT 50) RETURNS TABLE("at" timestamp with time zone, "kind" "text", "transaction_id" "uuid", "sale_number" "text", "outlet_name" "text", "actor_id" "uuid", "actor_name" "text", "amount" numeric, "reason" "text", "details" "jsonb")
    LANGUAGE "sql" STABLE
    AS $$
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
$$;


ALTER FUNCTION "public"."owner_notices"("p_tenant_id" "uuid", "p_before" timestamp with time zone, "p_limit" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."owner_notices_unread"("p_tenant_id" "uuid", "p_user_id" "uuid") RETURNS integer
    LANGUAGE "sql" STABLE
    AS $$
  SELECT count(*)::int FROM public.owner_notices(p_tenant_id, NULL, 200) n
  WHERE n.at > COALESCE((SELECT seen_at FROM public.owner_notice_reads WHERE tenant_id = p_tenant_id AND user_id = p_user_id),
                        now() - interval '30 days')
    AND n.actor_id IS DISTINCT FROM p_user_id
    AND n.kind <> 'qris';
$$;


ALTER FUNCTION "public"."owner_notices_unread"("p_tenant_id" "uuid", "p_user_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."payments_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."payments_guard"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."plan_grace_period"() RETURNS interval
    LANGUAGE "sql" IMMUTABLE
    AS $$ SELECT interval '3 days' $$;


ALTER FUNCTION "public"."plan_grace_period"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."plan_period_ends_at"("u" "public"."users") RETURNS timestamp with time zone
    LANGUAGE "sql" STABLE
    AS $$
  SELECT CASE WHEN u.is_trial THEN u.trial_ends_at ELSE u.plan_expires_at END;
$$;


ALTER FUNCTION "public"."plan_period_ends_at"("u" "public"."users") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_after_payment"("p_transaction_id" "uuid", "p_actor_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_loyalty JSONB;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;
  IF t.status <> 'completed' THEN
    RETURN NULL;
  END IF;

  IF t.service_order_id IS NOT NULL THEN
    UPDATE public.service_orders SET status = 'paid', transaction_id = t.id, closed_at = now()
      WHERE id = t.service_order_id AND tenant_id = t.tenant_id AND status = 'open';
  END IF;

  IF t.customer_id IS NULL THEN
    RETURN NULL;
  END IF;
  BEGIN
    v_loyalty := public.loyalty_award_stamps(t.id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.ledger_append(t.id, 'LOYALTY_PENDING', p_actor_id, now(), t.transaction_id,
      jsonb_build_object('error', SQLERRM), NULL, NULL);
    v_loyalty := NULL;
  END;
  RETURN v_loyalty;
END;
$$;


ALTER FUNCTION "public"."pos_after_payment"("p_transaction_id" "uuid", "p_actor_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_apply_correction"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_action" "text", "p_reason" "text", "p_actor_id" "uuid", "p_amount" numeric, "p_lines" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."pos_apply_correction"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_action" "text", "p_reason" "text", "p_actor_id" "uuid", "p_amount" numeric, "p_lines" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_apply_sale"("p_transaction_id" "uuid", "p_allow_short" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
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
        0, i.quantity, 0, p_allow_short, false, t.cashier_id, 'sale', t.id, t.transaction_id);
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
$$;


ALTER FUNCTION "public"."pos_apply_sale"("p_transaction_id" "uuid", "p_allow_short" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_cancel_note_checkouts"("p_tenant_id" "uuid", "p_service_order_id" "uuid", "p_except_number" "text", "p_only_payment" "uuid", "p_actor_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_ids UUID[];
  v_id  UUID;
BEGIN
  SELECT array_agg(t.id ORDER BY t.id) INTO v_ids
  FROM public.transactions t
  WHERE t.tenant_id = p_tenant_id AND t.service_order_id = p_service_order_id AND t.status = 'pending'
    AND (p_except_number IS NULL OR t.transaction_id <> p_except_number)
    AND (p_only_payment IS NULL OR EXISTS (
      SELECT 1 FROM public.payments p WHERE p.id = p_only_payment AND p.transaction_id = t.id AND p.status = 'pending'));
  IF v_ids IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM public.payments WHERE transaction_id = ANY (v_ids) AND status = 'pending' ORDER BY id FOR UPDATE;
  UPDATE public.payments SET status = 'cancelled', updated_at = now()
    WHERE tenant_id = p_tenant_id AND transaction_id = ANY (v_ids) AND status = 'pending';

  FOREACH v_id IN ARRAY v_ids LOOP
    UPDATE public.transactions
      SET status = 'voided', void_reason = 'Checkout nota dibatalkan sebelum dibayar', voided_by = p_actor_id, voided_at = now()
      WHERE id = v_id AND status = 'pending';
    IF FOUND THEN
      PERFORM public.ledger_append(v_id, 'SALE_VOIDED', p_actor_id, now(), 'cancel:' || v_id::text,
        jsonb_build_object('status', jsonb_build_array('pending', 'voided'), 'stockReturned', false),
        'Checkout nota dibatalkan sebelum dibayar', NULL);
    END IF;
  END LOOP;

  UPDATE public.member_vouchers SET status = 'issued', redeemed_at = NULL, redeemed_transaction_id = NULL
    WHERE tenant_id = p_tenant_id AND redeemed_transaction_id = ANY (v_ids) AND status = 'redeemed';

  RETURN array_length(v_ids, 1);
END;
$$;


ALTER FUNCTION "public"."pos_cancel_note_checkouts"("p_tenant_id" "uuid", "p_service_order_id" "uuid", "p_except_number" "text", "p_only_payment" "uuid", "p_actor_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_checkout"("p_tx" "jsonb", "p_items" "jsonb", "p_payment" "jsonb", "p_note" "jsonb", "p_promo" "jsonb", "p_allow_short" boolean, "p_actor_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_tenant   UUID := (p_tx->>'tenant_id')::uuid;
  v_number   TEXT := p_tx->>'transaction_id';
  v_instant  BOOLEAN := COALESCE((p_payment->>'instant')::boolean, false);
  v_existing public.transactions%ROWTYPE;
  v_order    public.service_orders%ROWTYPE;
  v_claimed  JSONB;
  v_sale     JSONB;
  v_id       UUID;
  v_total    NUMERIC;
  v_pay      public.payments%ROWTYPE;
  v_loyalty  JSONB;
BEGIN
  -- A note is paid by one checkout at a time: its row lock comes first, so a concurrent retry waits here and then
  -- finds the sale below.
  IF p_note IS NOT NULL THEN
    SELECT * INTO v_order FROM public.service_orders
      WHERE id = (p_note->>'service_order_id')::uuid AND tenant_id = v_tenant FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SERVICE_ORDER_NOT_FOUND'; END IF;
  END IF;

  -- A retry of a checkout that already happened: return it, write nothing.
  SELECT * INTO v_existing FROM public.transactions WHERE tenant_id = v_tenant AND transaction_id = v_number;
  IF FOUND THEN
    RETURN public.pos_checkout_replay(v_existing.id);
  END IF;

  IF p_note IS NOT NULL THEN
    IF v_order.status <> 'open' THEN RAISE EXCEPTION 'SERVICE_ORDER_NOT_OPEN'; END IF;
    PERFORM public.pos_cancel_note_checkouts(v_tenant, v_order.id, v_number, NULL, p_actor_id);

    IF p_note->>'voucher_id' IS NOT NULL THEN
      v_claimed := public.claim_member_voucher(v_tenant, (p_note->>'customer_id')::uuid, p_note->>'voucher_code');
      IF (v_claimed->>'id')::uuid <> (p_note->>'voucher_id')::uuid THEN
        RAISE EXCEPTION 'VOUCHER_NOT_AVAILABLE';
      END IF;
    END IF;
  END IF;

  v_sale := public.pos_create_sale(p_tx, p_items, p_allow_short);
  v_id := (v_sale->>'id')::uuid;
  IF (v_sale->>'replayed')::boolean THEN
    -- A concurrent request with the same number committed first (the insert waited for it).
    RETURN public.pos_checkout_replay(v_id);
  END IF;
  SELECT total_amount INTO v_total FROM public.transactions WHERE id = v_id;

  IF p_note IS NOT NULL AND p_note->>'voucher_id' IS NOT NULL THEN
    PERFORM public.link_voucher_to_sale((p_note->>'voucher_id')::uuid, v_id);
  END IF;

  IF p_promo IS NOT NULL THEN
    PERFORM public.promo_record_usage(v_tenant, (p_promo->>'promotion_id')::uuid, v_id, p_actor_id,
      (p_promo->>'discount')::numeric, COALESCE((p_promo->>'enforce_limit')::boolean, true));
    PERFORM public.ledger_append(v_id, 'PROMO_APPLIED', p_actor_id, now(), v_number,
      jsonb_build_object('promotionId', p_promo->>'promotion_id', 'discount', (p_promo->>'discount')::numeric), NULL, NULL);
  END IF;

  INSERT INTO public.payments (
    tenant_id, transaction_id, payment_method_id, amount, qris_content, status, confirmed_by, confirmed_at,
    confirmation_notes, customer_name, customer_phone, expired_at
  ) VALUES (
    v_tenant, v_id, (p_payment->>'payment_method_id')::uuid, v_total, p_payment->>'qris_content',
    CASE WHEN v_instant THEN 'paid' ELSE 'pending' END,
    CASE WHEN v_instant THEN p_actor_id END, CASE WHEN v_instant THEN now() END,
    p_payment->>'notes', p_payment->>'customer_name', p_payment->>'customer_phone', (p_payment->>'expired_at')::timestamptz
  )
  RETURNING * INTO v_pay;

  PERFORM public.ledger_append(v_id, 'PAYMENT_RECORDED', p_actor_id, now(), 'payment:' || v_pay.id::text,
    jsonb_build_object('paymentId', v_pay.id, 'method', p_payment->>'method_code', 'amount', v_total, 'status', v_pay.status),
    NULL, NULL);

  IF v_instant THEN
    INSERT INTO public.payment_confirmations (tenant_id, payment_id, action, performed_by, reason, metadata)
      VALUES (v_tenant, v_pay.id, 'confirmed', p_actor_id, 'Instant checkout',
              jsonb_build_object('method', p_payment->>'method_code'));
    v_loyalty := public.pos_after_payment(v_id, p_actor_id);
  END IF;

  RETURN jsonb_build_object('id', v_id, 'replayed', false, 'shortages', v_sale->'shortages',
    'paymentId', v_pay.id, 'paymentStatus', v_pay.status, 'amount', v_total, 'loyalty', v_loyalty);
END;
$$;


ALTER FUNCTION "public"."pos_checkout"("p_tx" "jsonb", "p_items" "jsonb", "p_payment" "jsonb", "p_note" "jsonb", "p_promo" "jsonb", "p_allow_short" boolean, "p_actor_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_checkout_replay"("p_transaction_id" "uuid") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    AS $$
  SELECT jsonb_build_object('id', t.id, 'replayed', true, 'shortages', '[]'::jsonb,
    'paymentId', p.id, 'paymentStatus', p.status, 'amount', t.total_amount, 'loyalty', NULL)
  FROM public.transactions t
  LEFT JOIN LATERAL (SELECT id, status FROM public.payments WHERE transaction_id = t.id ORDER BY created_at, id LIMIT 1) p ON true
  WHERE t.id = p_transaction_id;
$$;


ALTER FUNCTION "public"."pos_checkout_replay"("p_transaction_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_confirm_payment"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_proof_url" "text", "p_notes" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_pay public.payments%ROWTYPE;
  v_fin JSONB;
  v_loyalty JSONB;
BEGIN
  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF v_pay.status = 'paid' THEN
    RETURN jsonb_build_object('alreadyPaid', true, 'transactionId', v_pay.transaction_id, 'shortages', '[]'::jsonb, 'loyalty', NULL);
  END IF;
  IF v_pay.status = 'expired' OR (v_pay.expired_at IS NOT NULL AND v_pay.expired_at < now()) THEN
    RAISE EXCEPTION 'Payment has expired';
  END IF;
  IF v_pay.status <> 'pending' THEN RAISE EXCEPTION 'Payment is not pending'; END IF;
  IF v_pay.transaction_id IS NULL THEN RAISE EXCEPTION 'Payment is not linked to a transaction'; END IF;

  UPDATE public.payments
    SET status = 'paid', confirmed_by = p_actor_id, confirmed_at = now(), payment_proof_url = p_proof_url,
        confirmation_notes = p_notes, updated_at = now()
    WHERE id = v_pay.id;
  INSERT INTO public.payment_confirmations (tenant_id, payment_id, action, performed_by, reason, metadata)
    VALUES (p_tenant_id, v_pay.id, 'confirmed', p_actor_id, p_notes,
            CASE WHEN p_proof_url IS NOT NULL THEN jsonb_build_object('proof_url', p_proof_url) END);

  v_fin := public.pos_finalize_sale(p_tenant_id, v_pay.transaction_id, v_pay.amount, p_actor_id);
  PERFORM public.ledger_append(v_pay.transaction_id, 'PAYMENT_CONFIRMED', p_actor_id, now(), 'payment:' || v_pay.id::text,
    jsonb_build_object('paymentId', v_pay.id, 'status', jsonb_build_array('pending', 'paid')), NULL, NULL);
  v_loyalty := public.pos_after_payment(v_pay.transaction_id, p_actor_id);

  RETURN jsonb_build_object('alreadyPaid', false, 'transactionId', v_pay.transaction_id,
    'shortages', v_fin->'shortages', 'loyalty', v_loyalty);
END;
$$;


ALTER FUNCTION "public"."pos_confirm_payment"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_proof_url" "text", "p_notes" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_confirm_qris"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_reference" "text", "p_notes" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."pos_confirm_qris"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_reference" "text", "p_notes" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_create_sale"("p_tx" "jsonb", "p_items" "jsonb", "p_allow_short" boolean) RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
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
    payment_method, amount_paid, change_amount, notes, created_at,
    customer_id, vehicle_id, service_order_id, voucher_id, voucher_discount, exchange_credit
  ) VALUES (
    p_tx->>'transaction_id', v_tenant, (p_tx->>'outlet_id')::uuid, (p_tx->>'cashier_id')::uuid,
    (p_tx->>'device_id')::uuid, (p_tx->>'shift_id')::uuid, p_tx->>'status',
    (p_tx->>'subtotal')::numeric, (p_tx->>'discount_amount')::numeric, COALESCE((p_tx->>'manual_discount')::numeric, 0),
    p_tx->>'discount_reason', p_tx->>'discount_note', COALESCE((p_tx->>'tax_amount')::numeric, 0),
    (p_tx->>'total_amount')::numeric, p_tx->>'payment_method', (p_tx->>'amount_paid')::numeric,
    COALESCE((p_tx->>'change_amount')::numeric, 0), p_tx->>'notes',
    COALESCE((p_tx->>'created_at')::timestamptz, now()),
    (p_tx->>'customer_id')::uuid, (p_tx->>'vehicle_id')::uuid, (p_tx->>'service_order_id')::uuid,
    (p_tx->>'voucher_id')::uuid, COALESCE((p_tx->>'voucher_discount')::numeric, 0),
    COALESCE((p_tx->>'exchange_credit')::numeric, 0)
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

  PERFORM public.ledger_append(v_id, 'SALE_CREATED', (p_tx->>'cashier_id')::uuid, v_created,
    p_tx->>'transaction_id', NULL, NULL,
    CASE WHEN p_tx->>'created_at' IS NOT NULL THEN jsonb_build_object('offline', true) END);

  IF p_tx->>'status' = 'completed' THEN
    v_shortages := public.pos_apply_sale(v_id, p_allow_short);
  END IF;

  RETURN jsonb_build_object('id', v_id, 'replayed', false, 'shortages', v_shortages);
END;
$$;


ALTER FUNCTION "public"."pos_create_sale"("p_tx" "jsonb", "p_items" "jsonb", "p_allow_short" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_decide_approval"("p_tenant_id" "uuid", "p_approval_id" "uuid", "p_decided_by" "uuid", "p_approve" boolean, "p_note" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  a public.transaction_approvals%ROWTYPE;
  v_prev TEXT;
  v_refund JSONB;
BEGIN
  SELECT * INTO a FROM public.transaction_approvals WHERE id = p_approval_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Approval request not found'; END IF;
  IF a.status <> 'pending' THEN RAISE EXCEPTION 'Approval request is not pending'; END IF;
  IF NOT p_approve THEN
    -- The reason for a rejection is kept in the sale's history (the event below).
    UPDATE public.transaction_approvals
      SET status = 'rejected', approved_by = p_decided_by, decided_at = now()
      WHERE id = a.id;
    PERFORM public.ledger_append(a.transaction_id, 'APPROVAL_REJECTED', p_decided_by, now(), 'approval:' || a.id::text,
      jsonb_build_object('approvalId', a.id, 'action', a.action_type), p_note, NULL);
    RETURN jsonb_build_object('status', 'rejected', 'action', a.action_type);
  END IF;
  UPDATE public.transaction_approvals
    SET status = 'approved', approved_by = p_decided_by, decided_at = now(), pin_verified_at = now()
    WHERE id = a.id;
  IF a.action_type = 'void' THEN
    IF (SELECT COALESCE(refund_amount, 0) FROM public.transactions WHERE id = a.transaction_id) > 0 THEN
      RAISE EXCEPTION 'VOID_AFTER_REFUND';
    END IF;
    IF (SELECT exchange_credit FROM public.transactions WHERE id = a.transaction_id) > 0 THEN
      RAISE EXCEPTION 'VOID_EXCHANGE_SALE';
    END IF;
    IF NOT public.pos_void_allowed(a.transaction_id) THEN RAISE EXCEPTION 'VOID_WINDOW_CLOSED'; END IF;
    v_prev := public.pos_void_sale(p_tenant_id, a.transaction_id, a.reason, p_decided_by, a.id::text);
    IF v_prev = 'completed' THEN
      PERFORM public.pos_reverse_loyalty(a.transaction_id, p_decided_by, true);
    ELSE
      RAISE EXCEPTION 'Can only void completed transactions';
    END IF;
    RETURN jsonb_build_object('status', 'approved', 'action', 'void', 'previousStatus', v_prev);
  END IF;
  IF a.action_type = 'exchange' THEN
    RETURN jsonb_build_object('status', 'approved', 'action', 'exchange',
      'exchange', public.pos_exchange_sale(p_tenant_id, a.transaction_id, a.details->>'number', a.details, NULL, NULL,
                                           a.reason, a.requested_by, p_decided_by, a.id));
  END IF;
  v_refund := public.pos_refund_sale(p_tenant_id, a.transaction_id, a.details->'lines',
    CASE WHEN jsonb_array_length(COALESCE(a.details->'lines', '[]'::jsonb)) = 0 THEN a.amount END,
    a.reason, a.requested_by, p_decided_by, a.id);
  RETURN jsonb_build_object('status', 'approved', 'action', 'refund', 'refund', v_refund);
END;
$$;


ALTER FUNCTION "public"."pos_decide_approval"("p_tenant_id" "uuid", "p_approval_id" "uuid", "p_decided_by" "uuid", "p_approve" boolean, "p_note" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_exchange_plan"("p_transaction_id" "uuid", "p_return_lines" "jsonb", "p_new_items" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_refund JSONB;
  v_items JSONB;
  v_total NUMERIC;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF t.status <> 'completed' THEN RAISE EXCEPTION 'EXCHANGE_SALE_NOT_COMPLETED'; END IF;
  IF jsonb_array_length(COALESCE(p_return_lines, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'EXCHANGE_NOTHING_RETURNED'; END IF;
  IF jsonb_array_length(COALESCE(p_new_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'EXCHANGE_NOTHING_NEW'; END IF;

  v_refund := public.pos_refund_plan(p_transaction_id, p_return_lines, NULL);

  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_new_items) AS n(quantity INTEGER) WHERE n.quantity IS NULL OR n.quantity <= 0) THEN
    RAISE EXCEPTION 'EXCHANGE_BAD_QUANTITY';
  END IF;

  SELECT jsonb_agg(jsonb_build_object('productId', p.id, 'productName', p.name, 'productSku', p.sku,
           'quantity', n.qty, 'unitPrice', p.price, 'lineTotal', p.price * n.qty, 'unitCost', p.cost_price)
           ORDER BY p.name),
         COALESCE(SUM(p.price * n.qty), 0)
    INTO v_items, v_total
    FROM (SELECT (x->>'productId')::uuid AS product_id, SUM((x->>'quantity')::int) AS qty
          FROM jsonb_array_elements(p_new_items) x GROUP BY 1) n
    JOIN public.products p ON p.id = n.product_id AND p.tenant_id = t.tenant_id;

  IF COALESCE(jsonb_array_length(v_items), 0) <> (SELECT count(DISTINCT x->>'productId') FROM jsonb_array_elements(p_new_items) x) THEN
    RAISE EXCEPTION 'Product not found';
  END IF;
  IF v_total <= 0 THEN RAISE EXCEPTION 'EXCHANGE_NOTHING_NEW'; END IF;

  RETURN jsonb_build_object(
    'returnRequest', p_return_lines,
    'lines', v_refund->'lines',
    'returned', (v_refund->>'amount')::numeric,
    'newItems', v_items,
    'newTotal', v_total,
    'difference', v_total - (v_refund->>'amount')::numeric
  );
END;
$$;


ALTER FUNCTION "public"."pos_exchange_plan"("p_transaction_id" "uuid", "p_return_lines" "jsonb", "p_new_items" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_exchange_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_number" "text", "p_plan" "jsonb", "p_payment_method" "text", "p_tendered" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_decided_by" "uuid", "p_approval_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_existing UUID;
  v_ex public.transaction_exchanges%ROWTYPE;
  v_returned NUMERIC;
  v_total NUMERIC := (p_plan->>'newTotal')::numeric;
  v_diff NUMERIC;
  v_credit NUMERIC;
  v_paid NUMERIC := 0;
  v_change NUMERIC := 0;
  v_method TEXT;
  v_refund JSONB;
  v_sale JSONB;
  v_new UUID;
  v_pay UUID;
  v_actor UUID := COALESCE(p_decided_by, p_requested_by);
BEGIN
  IF p_number IS NULL OR length(btrim(p_number)) = 0 THEN RAISE EXCEPTION 'EXCHANGE_NO_NUMBER'; END IF;
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;

  -- A retry of an exchange that already happened returns it.
  SELECT id INTO v_existing FROM public.transactions WHERE tenant_id = p_tenant_id AND transaction_id = p_number;
  IF FOUND THEN
    SELECT * INTO v_ex FROM public.transaction_exchanges WHERE new_transaction_id = v_existing;
    IF NOT FOUND OR v_ex.transaction_id <> t.id THEN RAISE EXCEPTION 'Transaction ID conflict'; END IF;
    RETURN jsonb_build_object('exchangeId', v_ex.id, 'replayed', true, 'newSaleId', v_ex.new_transaction_id,
      'newNumber', p_number, 'returned', v_ex.returned_amount, 'newTotal', v_ex.new_amount, 'difference', v_ex.difference,
      'change', (SELECT change_amount FROM public.transactions WHERE id = v_existing));
  END IF;

  IF p_reason IS NULL OR length(btrim(p_reason)) < 10 THEN RAISE EXCEPTION 'Reason must be at least 10 characters'; END IF;
  IF t.status <> 'completed' THEN RAISE EXCEPTION 'EXCHANGE_SALE_NOT_COMPLETED'; END IF;

  -- What comes back is priced now, from the sale (as a refund would be).
  v_returned := (public.pos_refund_plan(t.id, p_plan->'returnRequest', NULL)->>'amount')::numeric;
  v_diff := v_total - v_returned;
  IF v_diff < 0 AND p_approval_id IS NULL THEN RAISE EXCEPTION 'EXCHANGE_NEEDS_APPROVAL'; END IF;
  v_credit := LEAST(v_returned, v_total);

  IF v_diff > 0 THEN
    IF p_payment_method IS NULL OR p_payment_method NOT IN ('cash', 'card', 'transfer', 'ewallet') THEN
      RAISE EXCEPTION 'EXCHANGE_PAYMENT_METHOD';
    END IF;
    v_method := p_payment_method;
    v_paid := CASE WHEN v_method = 'cash' THEN COALESCE(p_tendered, v_diff) ELSE v_diff END;
    IF v_paid < v_diff THEN RAISE EXCEPTION 'Insufficient payment amount'; END IF;
    v_change := v_paid - v_diff;
  ELSE
    v_method := t.payment_method;
  END IF;

  v_refund := public.pos_refund_sale(p_tenant_id, t.id, p_plan->'returnRequest', NULL, p_reason, p_requested_by, v_actor,
    p_approval_id,
    CASE WHEN v_diff < 0 AND t.payment_method = 'cash' THEN -v_diff ELSE 0 END,
    true);

  v_sale := public.pos_create_sale(
    jsonb_build_object(
      'transaction_id', p_number, 'tenant_id', p_tenant_id, 'outlet_id', t.outlet_id, 'cashier_id', p_requested_by,
      'shift_id', v_refund->>'shiftId', 'status', 'completed',
      'subtotal', v_total, 'discount_amount', 0, 'total_amount', v_total,
      'payment_method', v_method, 'amount_paid', v_credit + v_paid, 'change_amount', v_change,
      'customer_id', t.customer_id, 'vehicle_id', t.vehicle_id, 'exchange_credit', v_credit),
    (SELECT jsonb_agg(jsonb_build_object('product_id', i->>'productId', 'product_name', i->>'productName',
              'product_sku', i->>'productSku', 'quantity', (i->>'quantity')::int, 'unit_price', (i->>'unitPrice')::numeric,
              'line_total', (i->>'lineTotal')::numeric, 'unit_cost', (i->>'unitCost')::numeric))
       FROM jsonb_array_elements(p_plan->'newItems') i),
    false);
  v_new := (v_sale->>'id')::uuid;

  IF v_diff > 0 THEN
    INSERT INTO public.payments (tenant_id, transaction_id, amount, status, confirmed_by, confirmed_at, confirmation_notes)
      VALUES (p_tenant_id, v_new, v_diff, 'paid', p_requested_by, now(), 'Exchange difference')
      RETURNING id INTO v_pay;
    INSERT INTO public.payment_confirmations (tenant_id, payment_id, action, performed_by, reason, metadata)
      VALUES (p_tenant_id, v_pay, 'confirmed', p_requested_by, 'Exchange difference', jsonb_build_object('method', v_method));
    PERFORM public.ledger_append(v_new, 'PAYMENT_RECORDED', p_requested_by, now(), 'payment:' || v_pay::text,
      jsonb_build_object('paymentId', v_pay, 'method', v_method, 'amount', v_diff, 'status', 'paid'), NULL, NULL);
  END IF;

  INSERT INTO public.transaction_exchanges (tenant_id, transaction_id, refund_id, new_transaction_id, approval_id,
                                            returned_amount, new_amount, difference, payment_method, created_by)
    VALUES (p_tenant_id, t.id, (v_refund->>'refundId')::uuid, v_new, p_approval_id, v_returned, v_total, v_diff,
            CASE WHEN v_diff > 0 THEN v_method WHEN v_diff < 0 THEN t.payment_method END, p_requested_by)
    RETURNING * INTO v_ex;

  PERFORM public.ledger_append(t.id, 'EXCHANGE_ISSUED', v_actor, now(), 'exchange:' || v_ex.id::text,
    jsonb_build_object('exchangeId', v_ex.id, 'newSaleId', v_new, 'newNumber', p_number, 'returned', v_returned,
                       'newTotal', v_total, 'difference', v_diff), p_reason, NULL);
  PERFORM public.ledger_append(v_new, 'EXCHANGE_ISSUED', v_actor, now(), 'exchange-sale:' || v_ex.id::text,
    jsonb_build_object('exchangeId', v_ex.id, 'originalSaleId', t.id, 'originalNumber', t.transaction_id,
                       'credit', v_credit, 'difference', v_diff), p_reason, NULL);

  RETURN jsonb_build_object('exchangeId', v_ex.id, 'replayed', false, 'newSaleId', v_new, 'newNumber', p_number,
    'returned', v_returned, 'newTotal', v_total, 'difference', v_diff, 'change', v_change,
    'refundId', v_refund->>'refundId');
END;
$$;


ALTER FUNCTION "public"."pos_exchange_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_number" "text", "p_plan" "jsonb", "p_payment_method" "text", "p_tendered" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_decided_by" "uuid", "p_approval_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_finalize_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_amount_paid" numeric, "p_actor_id" "uuid" DEFAULT NULL::"uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."pos_finalize_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_amount_paid" numeric, "p_actor_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_refund_plan"("p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_left NUMERIC;
  v_lines JSONB := '[]'::jsonb;
  v_amount NUMERIC := 0;
  l RECORD;
  v_ratio NUMERIC;
  v_all_back BOOLEAN;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;
  IF t.status NOT IN ('completed', 'refunded') THEN
    RAISE EXCEPTION 'Can only refund completed transactions';
  END IF;
  v_left := t.total_amount - COALESCE(t.refund_amount, 0);
  IF v_left <= 0 THEN
    RAISE EXCEPTION 'REFUND_NOTHING_LEFT';
  END IF;

  IF p_lines IS NULL OR jsonb_array_length(p_lines) = 0 THEN
    v_amount := COALESCE(p_amount, v_left);
    IF v_amount <= 0 OR v_amount > v_left THEN
      RAISE EXCEPTION 'REFUND_TOO_LARGE:%', v_left;
    END IF;
    RETURN jsonb_build_object('amount', v_amount, 'lines', '[]'::jsonb);
  END IF;

  v_ratio := CASE WHEN t.subtotal > 0 THEN t.total_amount / t.subtotal ELSE 0 END;
  FOR l IN
    SELECT i.id, i.product_id, i.product_name, i.quantity AS sold, i.unit_price, req.quantity, req.restock,
           COALESCE((SELECT sum(ri.quantity) FROM public.transaction_refund_items ri WHERE ri.transaction_item_id = i.id), 0) AS refunded
    FROM jsonb_to_recordset(p_lines) AS req("itemId" UUID, quantity INTEGER, restock BOOLEAN)
    JOIN public.transaction_items i ON i.id = req."itemId" AND i.transaction_id = p_transaction_id
    ORDER BY i.id
  LOOP
    IF l.quantity IS NULL OR l.quantity <= 0 OR l.quantity > l.sold - l.refunded THEN
      RAISE EXCEPTION 'REFUND_ITEM_TOO_MANY:%:%', l.product_name, l.sold - l.refunded;
    END IF;
    v_lines := v_lines || jsonb_build_object('itemId', l.id, 'productId', l.product_id, 'name', l.product_name,
      'quantity', l.quantity, 'restock', COALESCE(l.restock, true),
      'amount', round(l.unit_price * l.quantity * v_ratio, 2));
    v_amount := v_amount + round(l.unit_price * l.quantity * v_ratio, 2);
  END LOOP;
  IF jsonb_array_length(v_lines) <> jsonb_array_length(p_lines) THEN
    RAISE EXCEPTION 'REFUND_ITEM_NOT_IN_SALE';
  END IF;

  -- Does this refund take back every unit still unrefunded?
  SELECT bool_and(i.quantity - COALESCE((SELECT sum(ri.quantity) FROM public.transaction_refund_items ri WHERE ri.transaction_item_id = i.id), 0)
                  = COALESCE((SELECT (x->>'quantity')::int FROM jsonb_array_elements(v_lines) x WHERE (x->>'itemId')::uuid = i.id), 0))
    INTO v_all_back
  FROM public.transaction_items i WHERE i.transaction_id = p_transaction_id;
  IF v_all_back OR v_amount > v_left THEN
    v_amount := v_left;
  END IF;

  RETURN jsonb_build_object('amount', v_amount, 'lines', v_lines);
END;
$$;


ALTER FUNCTION "public"."pos_refund_plan"("p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_refund_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_refunded_by" "uuid", "p_approval_id" "uuid", "p_cash_amount" numeric DEFAULT NULL::numeric, "p_keep_loyalty" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_plan JSONB;
  v_amount NUMERIC;
  v_shift UUID;
  v_refund UUID;
  x JSONB;
  v_full BOOLEAN;
  v_behavior TEXT;
  v_today DATE := (now() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;

  v_plan := public.pos_refund_plan(p_transaction_id, p_lines, p_amount);
  v_amount := (v_plan->>'amount')::numeric;

  -- The drawer that pays it out: the requesting cashier's open shift at this outlet, else the approver's.
  SELECT s.id INTO v_shift FROM public.shifts s
    WHERE s.outlet_id = t.outlet_id AND s.status = 'open' AND s.cashier_user_id IN (p_requested_by, p_refunded_by)
    ORDER BY (s.cashier_user_id = p_requested_by) DESC, s.opened_at DESC
    LIMIT 1;

  INSERT INTO public.transaction_refunds (tenant_id, transaction_id, approval_id, amount, cash_amount, payment_method,
                                          reason, requested_by, refunded_by, shift_id)
    VALUES (p_tenant_id, t.id, p_approval_id, v_amount,
            COALESCE(p_cash_amount, CASE WHEN t.payment_method = 'cash' THEN v_amount ELSE 0 END),
            t.payment_method, p_reason, p_requested_by, p_refunded_by, v_shift)
    RETURNING id INTO v_refund;

  FOR x IN SELECT * FROM jsonb_array_elements(v_plan->'lines') ORDER BY value->>'productId' LOOP
    INSERT INTO public.transaction_refund_items (tenant_id, refund_id, transaction_item_id, product_id, quantity, amount, restock)
      VALUES (p_tenant_id, v_refund, (x->>'itemId')::uuid, (x->>'productId')::uuid, (x->>'quantity')::int,
              (x->>'amount')::numeric, (x->>'restock')::boolean);
    IF (x->>'restock')::boolean AND x->>'productId' IS NOT NULL THEN
      SELECT COALESCE(stock_behavior, 'TRACKED') INTO v_behavior FROM public.products WHERE id = (x->>'productId')::uuid;
      IF COALESCE(v_behavior, 'TRACKED') = 'TRACKED' THEN
        PERFORM public.stock_apply(p_tenant_id, t.outlet_id, (x->>'productId')::uuid, v_today, 0, 0, (x->>'quantity')::int, true, false,
          p_refunded_by, 'refund', t.id, t.transaction_id);
      END IF;
    END IF;
  END LOOP;

  v_full := COALESCE(t.refund_amount, 0) + v_amount >= t.total_amount;
  UPDATE public.transactions
    SET refund_amount = COALESCE(refund_amount, 0) + v_amount,
        refund_reason = p_reason, refunded_by = p_refunded_by, refunded_at = now(),
        status = CASE WHEN v_full THEN 'refunded' ELSE status END
    WHERE id = t.id;

  PERFORM public.ledger_append(t.id, 'REFUND_ISSUED', p_refunded_by, now(), 'refund:' || v_refund::text,
    jsonb_build_object('refundId', v_refund, 'amount', v_amount, 'lines', v_plan->'lines', 'shiftId', v_shift,
                       'full', v_full, 'status', jsonb_build_array(t.status, CASE WHEN v_full THEN 'refunded' ELSE t.status END)),
    p_reason, NULL);

  IF v_full AND NOT p_keep_loyalty THEN
    PERFORM public.pos_reverse_loyalty(t.id, p_refunded_by, false);
  END IF;

  RETURN jsonb_build_object('refundId', v_refund, 'amount', v_amount, 'full', v_full, 'shiftId', v_shift,
                            'lines', v_plan->'lines');
END;
$$;


ALTER FUNCTION "public"."pos_refund_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_refunded_by" "uuid", "p_approval_id" "uuid", "p_cash_amount" numeric, "p_keep_loyalty" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_request_approval"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_action" "text", "p_reason" "text", "p_requested_by" "uuid", "p_amount" numeric, "p_lines" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
  v_plan JSONB;
  v_amount NUMERIC;
  v_row public.transaction_approvals%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Transaction not found'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 10 THEN RAISE EXCEPTION 'Reason must be at least 10 characters'; END IF;

  IF p_action = 'void' THEN
    IF t.status <> 'completed' THEN RAISE EXCEPTION 'Can only request approval for completed transactions'; END IF;
    IF COALESCE(t.refund_amount, 0) > 0 THEN RAISE EXCEPTION 'VOID_AFTER_REFUND'; END IF;
    IF t.exchange_credit > 0 THEN RAISE EXCEPTION 'VOID_EXCHANGE_SALE'; END IF;
    IF NOT public.pos_void_allowed(t.id) THEN RAISE EXCEPTION 'VOID_WINDOW_CLOSED'; END IF;
  ELSIF p_action = 'refund' THEN
    v_plan := public.pos_refund_plan(t.id, p_lines, p_amount);
    v_amount := (v_plan->>'amount')::numeric;
  ELSIF p_action = 'exchange' THEN
    v_plan := public.pos_exchange_plan(t.id, p_lines->'returnLines', p_lines->'newItems')
              || jsonb_build_object('number', p_lines->>'number');
    IF (v_plan->>'difference')::numeric >= 0 THEN RAISE EXCEPTION 'EXCHANGE_NO_APPROVAL_NEEDED'; END IF;
    IF p_lines->>'number' IS NULL THEN RAISE EXCEPTION 'EXCHANGE_NO_NUMBER'; END IF;
    v_amount := -(v_plan->>'difference')::numeric;
  ELSE
    RAISE EXCEPTION 'Unsupported approval action: %', p_action;
  END IF;

  BEGIN
    INSERT INTO public.transaction_approvals (tenant_id, outlet_id, transaction_id, shift_id, action_type, requested_by,
                                              status, reason, amount, details, requested_at)
      VALUES (p_tenant_id, t.outlet_id, t.id, t.shift_id, p_action, p_requested_by, 'pending', p_reason,
              v_amount, v_plan, now())
      RETURNING * INTO v_row;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A pending approval request already exists for this transaction';
  END;

  PERFORM public.ledger_append(t.id, 'APPROVAL_REQUESTED', p_requested_by, now(), 'approval:' || v_row.id::text,
    jsonb_build_object('approvalId', v_row.id, 'action', p_action, 'amount', v_row.amount, 'lines', v_plan->'lines'),
    p_reason, NULL);

  RETURN to_jsonb(v_row);
END;
$$;


ALTER FUNCTION "public"."pos_request_approval"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_action" "text", "p_reason" "text", "p_requested_by" "uuid", "p_amount" numeric, "p_lines" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_reset_trial_tenant"("p_tenant_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_counts JSONB := '{}'::jsonb;
  v_n INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant_id AND trial_store) THEN
    RAISE EXCEPTION 'TENANT_NOT_TRIAL';
  END IF;
  -- The append-only tables accept this delete only with the purge setting, for this transaction.
  PERFORM set_config('lakupos.ledger_purge', 'on', true);

  DELETE FROM public.transaction_exchanges WHERE tenant_id = p_tenant_id;
  DELETE FROM public.owner_notice_reads WHERE tenant_id = p_tenant_id;
  DELETE FROM public.transaction_refund_items WHERE tenant_id = p_tenant_id;
  DELETE FROM public.transaction_refunds WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('refunds', v_n);
  DELETE FROM public.promotion_usage WHERE tenant_id = p_tenant_id;
  DELETE FROM public.transaction_events WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('events', v_n);
  DELETE FROM public.payment_confirmations WHERE tenant_id = p_tenant_id;
  DELETE FROM public.payments WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('payments', v_n);
  DELETE FROM public.transaction_approvals WHERE tenant_id = p_tenant_id;
  DELETE FROM public.loyalty_ledger WHERE tenant_id = p_tenant_id;
  DELETE FROM public.member_vouchers WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('vouchers', v_n);
  DELETE FROM public.transaction_items WHERE tenant_id = p_tenant_id;
  DELETE FROM public.transactions WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('sales', v_n);
  DELETE FROM public.service_order_items WHERE tenant_id = p_tenant_id;
  DELETE FROM public.service_orders WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('serviceNotes', v_n);
  DELETE FROM public.shifts WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('shifts', v_n);
  DELETE FROM public.cash_sessions WHERE tenant_id = p_tenant_id;
  DELETE FROM public.daily_sales WHERE tenant_id = p_tenant_id;
  DELETE FROM public.daily_stock WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('stockRows', v_n);
  DELETE FROM public.stock_movements WHERE tenant_id = p_tenant_id;
  DELETE FROM public.stock_alerts WHERE tenant_id = p_tenant_id;
  DELETE FROM public.offline_ops WHERE tenant_id = p_tenant_id;
  DELETE FROM public.operational_expenses WHERE tenant_id = p_tenant_id; GET DIAGNOSTICS v_n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('expenses', v_n);
  UPDATE public.promotions SET uses_count = 0 WHERE tenant_id = p_tenant_id;

  RETURN v_counts;
END;
$$;


ALTER FUNCTION "public"."pos_reset_trial_tenant"("p_tenant_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_reverse_loyalty"("p_transaction_id" "uuid", "p_actor_id" "uuid", "p_void" boolean) RETURNS "void"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t public.transactions%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.transactions WHERE id = p_transaction_id;
  IF t.customer_id IS NULL AND t.service_order_id IS NULL AND t.voucher_id IS NULL THEN
    RETURN;
  END IF;
  BEGIN
    PERFORM public.loyalty_reverse_sale(t.id);
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.ledger_append(t.id, 'LOYALTY_PENDING', p_actor_id, now(), 'reverse:' || t.transaction_id,
      jsonb_build_object('error', SQLERRM, 'reverse', true), NULL, NULL);
  END;
  IF p_void AND t.service_order_id IS NOT NULL THEN
    UPDATE public.service_orders
      SET status = 'cancelled', cancel_reason = 'Penjualan nota di-void', closed_at = now()
      WHERE id = t.service_order_id AND tenant_id = t.tenant_id AND status = 'paid';
  END IF;
END;
$$;


ALTER FUNCTION "public"."pos_reverse_loyalty"("p_transaction_id" "uuid", "p_actor_id" "uuid", "p_void" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_void_allowed"("p_transaction_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE
    AS $$
  SELECT (t.created_at AT TIME ZONE 'Asia/Jakarta')::date = (now() AT TIME ZONE 'Asia/Jakarta')::date
     AND (t.shift_id IS NULL OR EXISTS (SELECT 1 FROM public.shifts s WHERE s.id = t.shift_id AND s.status = 'open'))
  FROM public.transactions t WHERE t.id = p_transaction_id;
$$;


ALTER FUNCTION "public"."pos_void_allowed"("p_transaction_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."pos_void_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_reason" "text", "p_voided_by" "uuid", "p_operation_id" "text" DEFAULT NULL::"text") RETURNS "text"
    LANGUAGE "plpgsql"
    AS $$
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
        PERFORM public.stock_apply(t.tenant_id, t.outlet_id, i.product_id, v_today, 0, 0, i.quantity, true, false,
          p_voided_by, 'void', t.id, t.transaction_id);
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
$$;


ALTER FUNCTION "public"."pos_void_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_reason" "text", "p_voided_by" "uuid", "p_operation_id" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."prevent_audit_log_mutation"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  RAISE EXCEPTION 'Audit logs are immutable and cannot be updated or deleted';
  RETURN NULL;
END;
$$;


ALTER FUNCTION "public"."prevent_audit_log_mutation"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."promo_record_usage"("p_tenant_id" "uuid", "p_promotion_id" "uuid", "p_transaction_id" "uuid", "p_user_id" "uuid", "p_discount" numeric, "p_enforce_limit" boolean DEFAULT true) RETURNS boolean
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  INSERT INTO public.promotion_usage (tenant_id, promotion_id, transaction_id, user_id, discount_applied)
    SELECT p_tenant_id, p_promotion_id, p_transaction_id, p_user_id, p_discount
    WHERE EXISTS (SELECT 1 FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id)
    ON CONFLICT ON CONSTRAINT promotion_usage_once_per_sale DO NOTHING;
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.transactions WHERE id = p_transaction_id AND tenant_id = p_tenant_id) THEN
      RAISE EXCEPTION 'Transaction not found';
    END IF;
    RETURN false;
  END IF;

  UPDATE public.promotions SET uses_count = COALESCE(uses_count, 0) + 1
    WHERE id = p_promotion_id AND tenant_id = p_tenant_id
      AND (NOT p_enforce_limit OR max_uses IS NULL OR COALESCE(uses_count, 0) < max_uses);
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.promotions WHERE id = p_promotion_id AND tenant_id = p_tenant_id) THEN
      RAISE EXCEPTION 'Promotion not found';
    END IF;
    RAISE EXCEPTION 'Promotion usage limit reached';
  END IF;
  RETURN true;
END;
$$;


ALTER FUNCTION "public"."promo_record_usage"("p_tenant_id" "uuid", "p_promotion_id" "uuid", "p_transaction_id" "uuid", "p_user_id" "uuid", "p_discount" numeric, "p_enforce_limit" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."reconcile_all"() RETURNS "jsonb"
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  t RECORD;
  v_issues JSONB;
  v_checked INTEGER := 0;
  v_with_issues INTEGER := 0;
BEGIN
  FOR t IN SELECT DISTINCT tenant_id FROM public.transactions LOOP
    v_issues := public.reconcile_tenant(t.tenant_id);
    INSERT INTO public.reconciliation_runs (tenant_id, issue_count, issues)
      VALUES (t.tenant_id, jsonb_array_length(v_issues), v_issues);
    v_checked := v_checked + 1;
    IF jsonb_array_length(v_issues) > 0 THEN v_with_issues := v_with_issues + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('tenantsChecked', v_checked, 'tenantsWithIssues', v_with_issues);
END;
$$;


ALTER FUNCTION "public"."reconcile_all"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."reconcile_tenant"("p_tenant_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    AS $$
DECLARE
  v_since CONSTANT TIMESTAMPTZ := '2026-11-29 10:00:00+00';
  v_issues JSONB := '[]'::jsonb;
BEGIN
  -- daily_sales against the sales themselves
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'daily_sales', 'productId', x.product_id, 'outletId', x.outlet_id,
             'day', x.d, 'expectedQty', x.q, 'storedQty', x.stored_q, 'expectedRevenue', x.r, 'storedRevenue', x.stored_r))
    FROM (
      SELECT s.product_id, s.outlet_id, s.d, s.q, s.r, ds.quantity_sold AS stored_q, ds.revenue AS stored_r
      FROM (
        SELECT ti.product_id, t.outlet_id, (t.created_at AT TIME ZONE 'Asia/Jakarta')::date AS d,
               SUM(ti.quantity) AS q, SUM(ti.line_total) AS r
        FROM public.transactions t JOIN public.transaction_items ti ON ti.transaction_id = t.id
        WHERE t.tenant_id = p_tenant_id AND t.status IN ('completed', 'refunded') AND ti.product_id IS NOT NULL
        GROUP BY 1, 2, 3
      ) s
      LEFT JOIN public.daily_sales ds ON ds.product_id = s.product_id AND ds.outlet_id = s.outlet_id AND ds.sale_date = s.d
      WHERE ds.id IS NULL OR ds.quantity_sold <> s.q OR abs(COALESCE(ds.revenue, 0) - s.r) > 0.5
      LIMIT 20
    ) x), '[]'::jsonb);

  -- stock: each movement starts where the previous one ended
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'stock_chain', 'productId', x.product_id, 'outletId', x.outlet_id,
             'movementId', x.id, 'previousEnded', x.prev_new, 'thisStarted', x.previous_stock, 'at', x.created_at))
    FROM (
      SELECT * FROM (
        SELECT m.id, m.product_id, m.outlet_id, m.previous_stock, m.created_at,
               lag(m.new_stock) OVER (PARTITION BY m.product_id, m.outlet_id ORDER BY m.created_at, m.id) AS prev_new
        FROM public.stock_movements m
        WHERE m.tenant_id = p_tenant_id AND m.created_at >= v_since
      ) c
      WHERE c.prev_new IS NOT NULL AND c.prev_new <> c.previous_stock
      LIMIT 20
    ) x), '[]'::jsonb);

  -- stock: the last movement is the current level
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'stock_level', 'productId', x.product_id, 'outletId', x.outlet_id,
             'lastMovement', x.new_stock, 'currentLevel', x.level))
    FROM (
      SELECT lm.product_id, lm.outlet_id, lm.new_stock,
             (SELECT d.stock_akhir FROM public.daily_stock d WHERE d.product_id = lm.product_id AND d.outlet_id = lm.outlet_id
              ORDER BY d.stock_date DESC LIMIT 1) AS level
      FROM (
        SELECT DISTINCT ON (m.product_id, m.outlet_id) m.product_id, m.outlet_id, m.new_stock
        FROM public.stock_movements m
        WHERE m.tenant_id = p_tenant_id AND m.created_at >= v_since
        ORDER BY m.product_id, m.outlet_id, m.created_at DESC, m.id DESC
      ) lm
    ) x
    WHERE x.level IS DISTINCT FROM x.new_stock
    LIMIT 20), '[]'::jsonb);

  -- payments cover every finished sale
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'payments', 'transactionId', x.id, 'number', x.transaction_id,
             'total', x.total_amount, 'paid', x.paid))
    FROM (
      SELECT t.id, t.transaction_id, t.total_amount,
             t.exchange_credit + COALESCE((SELECT SUM(p.amount) FROM public.payments p WHERE p.transaction_id = t.id AND p.status = 'paid'), 0) AS paid
      FROM public.transactions t
      WHERE t.tenant_id = p_tenant_id AND t.status IN ('completed', 'refunded') AND t.created_at >= v_since
    ) x
    WHERE x.paid < x.total_amount
    LIMIT 20), '[]'::jsonb);

  -- the history ends in the sale's current status
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'history', 'transactionId', x.id, 'number', x.transaction_id,
             'status', x.status, 'historyStatus', x.last_status))
    FROM (
      SELECT t.id, t.transaction_id, t.status,
             (SELECT e.snapshot->>'status' FROM public.transaction_events e WHERE e.transaction_id = t.id ORDER BY e.seq DESC LIMIT 1) AS last_status
      FROM public.transactions t
      WHERE t.tenant_id = p_tenant_id AND t.created_at >= v_since
    ) x
    WHERE x.last_status IS DISTINCT FROM x.status
    LIMIT 20), '[]'::jsonb);

  -- refunded amounts match the refund records
  v_issues := v_issues || COALESCE((
    SELECT jsonb_agg(jsonb_build_object('check', 'refunds', 'transactionId', x.id, 'number', x.transaction_id,
             'refundAmount', x.refund_amount, 'refundRecords', x.recorded))
    FROM (
      SELECT t.id, t.transaction_id, t.refund_amount,
             COALESCE((SELECT SUM(r.amount) FROM public.transaction_refunds r WHERE r.transaction_id = t.id), 0) AS recorded
      FROM public.transactions t
      WHERE t.tenant_id = p_tenant_id AND t.created_at >= v_since AND (t.refund_amount IS NOT NULL OR t.status = 'refunded')
    ) x
    WHERE COALESCE(x.refund_amount, 0) <> x.recorded
    LIMIT 20), '[]'::jsonb);

  RETURN v_issues;
END;
$$;


ALTER FUNCTION "public"."reconcile_tenant"("p_tenant_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."refunds_append_only"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('lakupos.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Refunds are never changed or deleted';
END;
$$;


ALTER FUNCTION "public"."refunds_append_only"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."release_member_voucher"("p_voucher_id" "uuid") RETURNS "void"
    LANGUAGE "sql"
    AS $$
  UPDATE public.member_vouchers SET status = 'issued', redeemed_at = NULL
    WHERE id = p_voucher_id AND status = 'redeemed' AND redeemed_transaction_id IS NULL;
$$;


ALTER FUNCTION "public"."release_member_voucher"("p_voucher_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."same_tenant_as_parent"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."same_tenant_as_parent"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."same_tenant_as_sale"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF NEW.transaction_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM
     (SELECT tenant_id FROM public.transactions WHERE id = NEW.transaction_id) THEN
    RAISE EXCEPTION 'TENANT_MISMATCH: % row does not belong to the sale''s tenant', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."same_tenant_as_sale"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."shift_cash_refunds"("p_shift_id" "uuid") RETURNS numeric
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  SELECT COALESCE(SUM(r.cash_amount), 0) FROM public.transaction_refunds r WHERE r.shift_id = p_shift_id;
$$;


ALTER FUNCTION "public"."shift_cash_refunds"("p_shift_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."shift_cash_sales"("p_shift_id" "uuid") RETURNS numeric
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  SELECT COALESCE(SUM(t.total_amount - t.exchange_credit), 0)
  FROM public.transactions t
  WHERE t.shift_id = p_shift_id
    AND t.payment_method = 'cash'
    AND t.status IN ('completed', 'refunded');
$$;


ALTER FUNCTION "public"."shift_cash_sales"("p_shift_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."stock_apply"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_day" "date", "p_in" integer, "p_out" integer, "p_returned" integer, "p_allow_short" boolean, "p_open_if_missing" boolean, "p_actor_id" "uuid" DEFAULT NULL::"uuid", "p_reference_type" "text" DEFAULT NULL::"text", "p_reference_id" "uuid" DEFAULT NULL::"uuid", "p_note" "text" DEFAULT NULL::"text") RETURNS TABLE("tracked" boolean, "previous_stock" integer, "new_stock" integer, "short_by" integer)
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  cur    public.daily_stock%ROWTYPE;
  v_has  BOOLEAN;
  v_from INTEGER;
  v_back INTEGER := 0;
  v_short INTEGER := 0;
  v_new  INTEGER;
  v_net  INTEGER;
BEGIN
  -- One writer at a time per product and outlet until the transaction ends. An advisory lock rather than
  -- FOR UPDATE: it also covers the first row of a day, which does not exist yet.
  PERFORM pg_advisory_xact_lock(hashtextextended('daily_stock:' || p_outlet_id::text || ':' || p_product_id::text, 0));

  SELECT * INTO cur FROM public.daily_stock
    WHERE product_id = p_product_id AND outlet_id = p_outlet_id AND tenant_id = p_tenant_id AND stock_date <= p_day
    ORDER BY stock_date DESC
    LIMIT 1;
  v_has := FOUND;

  IF NOT v_has THEN
    -- No stock record: the product is not counted at this outlet (a sale moves nothing), unless the warehouse
    -- is putting its first stock in.
    IF NOT p_open_if_missing THEN
      RETURN QUERY SELECT false, 0, 0, 0;
      RETURN;
    END IF;
    v_from := 0;
  ELSE
    v_from := COALESCE(cur.stock_akhir, 0);
  END IF;

  IF p_out > v_from THEN
    IF NOT p_allow_short THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK:%:%:%', p_product_id, v_from, p_out;
    END IF;
    -- Already paid (offline): the whole quantity goes out, below zero if need be, and the gap is reported.
    v_short := p_out - GREATEST(v_from, 0);
  END IF;

  v_new := v_from + p_in + p_returned - p_out;

  IF v_has AND cur.stock_date = p_day THEN
    -- Stock coming back first undoes today's outflow; anything beyond it counts as stock in.
    v_back := LEAST(COALESCE(cur.stock_out, 0), p_returned);
    UPDATE public.daily_stock
      SET stock_in    = COALESCE(stock_in, 0) + p_in + (p_returned - v_back),
          stock_out   = COALESCE(stock_out, 0) + p_out - v_back,
          stock_akhir = v_new
      WHERE id = cur.id;
  ELSE
    INSERT INTO public.daily_stock (tenant_id, product_id, outlet_id, stock_date, stock_awal, stock_in, stock_out, stock_akhir)
      VALUES (p_tenant_id, p_product_id, p_outlet_id, p_day, v_from, p_in + p_returned, p_out, v_new);
  END IF;

  v_net := p_in + p_returned - p_out;
  IF p_actor_id IS NOT NULL AND v_net <> 0 THEN
    INSERT INTO public.stock_movements (tenant_id, product_id, outlet_id, user_id, movement_type, quantity, previous_stock,
                                        new_stock, reason, reference_type, reference_id)
      VALUES (p_tenant_id, p_product_id, p_outlet_id, p_actor_id,
              CASE WHEN p_returned > 0 THEN 'RETURN' WHEN v_net > 0 THEN 'IN' ELSE 'OUT' END,
              abs(v_net), v_from, v_new, p_note, p_reference_type, p_reference_id);
  END IF;

  RETURN QUERY SELECT true, v_from, v_new, v_short;
END;
$$;


ALTER FUNCTION "public"."stock_apply"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_day" "date", "p_in" integer, "p_out" integer, "p_returned" integer, "p_allow_short" boolean, "p_open_if_missing" boolean, "p_actor_id" "uuid", "p_reference_type" "text", "p_reference_id" "uuid", "p_note" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."stock_record_movement"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_in" integer, "p_out" integer, "p_user_id" "uuid", "p_reference_type" "text" DEFAULT NULL::"text", "p_reason" "text" DEFAULT NULL::"text") RETURNS TABLE("previous_stock" integer, "new_stock" integer)
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  r RECORD;
BEGIN
  IF p_in < 0 OR p_out < 0 OR (p_in = 0 AND p_out = 0) THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;
  IF p_reference_type IS NOT NULL AND p_reference_type NOT IN ('receive', 'adjustment') THEN
    RAISE EXCEPTION 'INVALID_STOCK_CHANGE';
  END IF;

  SELECT * INTO r FROM public.stock_apply(p_tenant_id, p_outlet_id, p_product_id,
    (now() AT TIME ZONE 'Asia/Jakarta')::date, p_in, p_out, 0, false, true, p_user_id,
    p_reference_type, NULL, nullif(left(btrim(coalesce(p_reason, '')), 200), ''));

  RETURN QUERY SELECT r.previous_stock, r.new_stock;
END;
$$;


ALTER FUNCTION "public"."stock_record_movement"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_in" integer, "p_out" integer, "p_user_id" "uuid", "p_reference_type" "text", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."submit_shift"("p_shift_id" "uuid", "p_actual_cash" numeric, "p_cashier_note" "text" DEFAULT NULL::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_sales numeric := public.shift_cash_sales(p_shift_id);
  v_refunds numeric := public.shift_cash_refunds(p_shift_id);
  v_expected numeric := public.compute_expected_cash(p_shift_id);
  v_diff numeric := p_actual_cash - v_expected;
BEGIN
  UPDATE public.shifts
  SET
    status = CASE WHEN v_diff = 0 THEN 'closed' ELSE 'pending_approval' END,
    cash_sales = v_sales,
    cash_refunds = v_refunds,
    expected_cash = v_expected,
    actual_cash = p_actual_cash,
    cashier_note = p_cashier_note,
    submitted_at = now(),
    closed_at = now()
  WHERE id = p_shift_id AND status = 'open';
END;
$$;


ALTER FUNCTION "public"."submit_shift"("p_shift_id" "uuid", "p_actual_cash" numeric, "p_cashier_note" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."transaction_events_append_only"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('lakupos.ledger_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'transaction_events is append-only: % is not allowed', TG_OP;
END;
$$;


ALTER FUNCTION "public"."transaction_events_append_only"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."transaction_exchanges_links"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.transactions WHERE id = NEW.new_transaction_id AND tenant_id = NEW.tenant_id)
     OR NOT EXISTS (SELECT 1 FROM public.transaction_refunds WHERE id = NEW.refund_id AND transaction_id = NEW.transaction_id) THEN
    RAISE EXCEPTION 'An exchange links a refund of its sale and a new sale of the same store';
  END IF;
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."transaction_exchanges_links"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."transaction_items_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('lakupos.ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Sale items are never changed or deleted (refund them instead)';
END;
$$;


ALTER FUNCTION "public"."transaction_items_guard"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."transactions_guard"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."transactions_guard"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_expenses_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_expenses_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_password_reset_tokens_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_password_reset_tokens_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."update_updated_at_column"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;


ALTER FUNCTION "public"."update_updated_at_column"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."user_has_permission"("p_user_id" "uuid", "p_tenant_id" "uuid", "p_permission_key" "text", "p_outlet_id" "uuid" DEFAULT NULL::"uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_role_assignments ura
    JOIN public.role_permissions rp ON rp.role_id = ura.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE ura.user_id = p_user_id
      AND ura.tenant_id = p_tenant_id
      AND p.key = p_permission_key
      AND (
        -- TENANT scope: always allowed
        ura.scope_type = 'TENANT'
        -- OUTLET scope: must match outlet
        OR (ura.scope_type = 'OUTLET' AND (p_outlet_id IS NULL OR ura.outlet_id = p_outlet_id))
        -- OUTLET_GROUP scope: outlet must be in group
        OR (ura.scope_type = 'OUTLET_GROUP' AND EXISTS (
          SELECT 1 FROM public.outlet_group_members ogm
          WHERE ogm.outlet_group_id = ura.outlet_group_id
            AND (p_outlet_id IS NULL OR ogm.outlet_id = p_outlet_id)
        ))
      )
  );
$$;


ALTER FUNCTION "public"."user_has_permission"("p_user_id" "uuid", "p_tenant_id" "uuid", "p_permission_key" "text", "p_outlet_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."wa_normalize_number"("p_raw" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $_$
  SELECT CASE
    WHEN d ~ '^62[0-9]{8,13}$' THEN d
    WHEN d ~ '^0[0-9]{8,13}$' THEN '62' || substr(d, 2)
    WHEN d ~ '^8[0-9]{7,12}$' THEN '62' || d
  END
  FROM (SELECT regexp_replace(coalesce(p_raw, ''), '[^0-9]', '', 'g') AS d) x;
$_$;


ALTER FUNCTION "public"."wa_normalize_number"("p_raw" "text") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."whatsapp_outbox" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "kind" "text" NOT NULL,
    "to_number" "text" NOT NULL,
    "transaction_id" "uuid",
    "dedupe_key" "text" NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "last_error" "text",
    "provider_message_id" "text",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "next_attempt_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "claimed_at" timestamp with time zone,
    "sent_at" timestamp with time zone,
    CONSTRAINT "whatsapp_outbox_kind_check" CHECK (("kind" = ANY (ARRAY['correction'::"text", 'receipt'::"text", 'test'::"text"]))),
    CONSTRAINT "whatsapp_outbox_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'sending'::"text", 'sent'::"text", 'failed'::"text"]))),
    CONSTRAINT "whatsapp_outbox_to_number_check" CHECK (("to_number" ~ '^62[0-9]{8,13}$'::"text"))
);


ALTER TABLE "public"."whatsapp_outbox" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."whatsapp_claim"("p_limit" integer DEFAULT 20, "p_tenant_id" "uuid" DEFAULT NULL::"uuid") RETURNS SETOF "public"."whatsapp_outbox"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."whatsapp_claim"("p_limit" integer, "p_tenant_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."whatsapp_enqueue_from_ledger"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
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
$$;


ALTER FUNCTION "public"."whatsapp_enqueue_from_ledger"() OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."_migrations" (
    "id" integer NOT NULL,
    "filename" "text" NOT NULL,
    "applied_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."_migrations" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."_migrations_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."_migrations_id_seq" OWNER TO "postgres";


ALTER SEQUENCE "public"."_migrations_id_seq" OWNED BY "public"."_migrations"."id";



CREATE TABLE IF NOT EXISTS "public"."audit_log_failures" (
    "audit_id" "uuid" NOT NULL,
    "entry" "jsonb" NOT NULL,
    "error_code" "text",
    "error_message" "text",
    "attempts" integer DEFAULT 1 NOT NULL,
    "failed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_tried_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "written_at" timestamp with time zone,
    CONSTRAINT "audit_log_failures_attempts_check" CHECK (("attempts" >= 1))
);


ALTER TABLE "public"."audit_log_failures" OWNER TO "postgres";


COMMENT ON TABLE "public"."audit_log_failures" IS 'Audit entries refused by audit_logs, kept whole and written again by /api/cron/audit-retry (migration 082)';



CREATE TABLE IF NOT EXISTS "public"."audit_logs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "user_email" character varying(255) NOT NULL,
    "action" character varying(50) NOT NULL,
    "entity_type" character varying(50) NOT NULL,
    "entity_id" "uuid",
    "changes" "jsonb",
    "metadata" "jsonb",
    "ip_address" character varying(45),
    "user_agent" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tenant_id" "uuid",
    "outlet_id" "uuid",
    "device_id" "uuid",
    "shift_id" "uuid",
    "actor_role_key" "text",
    "actor_user_id" "uuid",
    "impersonation_id" "uuid"
);


ALTER TABLE "public"."audit_logs" OWNER TO "postgres";


COMMENT ON TABLE "public"."audit_logs" IS 'Audit logs with 90-day retention policy (implement cleanup with pg_cron)';



COMMENT ON COLUMN "public"."audit_logs"."user_id" IS 'ID of user who performed the action';



COMMENT ON COLUMN "public"."audit_logs"."user_email" IS 'Email of user (denormalized for historical tracking)';



COMMENT ON COLUMN "public"."audit_logs"."action" IS 'Type of action: CREATE, UPDATE, DELETE, LOGIN, etc.';



COMMENT ON COLUMN "public"."audit_logs"."entity_type" IS 'Type of entity affected: user, product, outlet, etc.';



COMMENT ON COLUMN "public"."audit_logs"."entity_id" IS 'ID of the affected entity';



COMMENT ON COLUMN "public"."audit_logs"."changes" IS 'JSON object containing before/after values';



COMMENT ON COLUMN "public"."audit_logs"."metadata" IS 'Additional context data';



COMMENT ON COLUMN "public"."audit_logs"."ip_address" IS 'IP address of the client';



COMMENT ON COLUMN "public"."audit_logs"."user_agent" IS 'User agent string of the client';



COMMENT ON COLUMN "public"."audit_logs"."actor_user_id" IS 'Real actor when it differs from user_id, e.g. the superadmin behind an impersonated session.';



COMMENT ON COLUMN "public"."audit_logs"."impersonation_id" IS 'Set when the action was performed inside a superadmin impersonation session.';



CREATE TABLE IF NOT EXISTS "public"."bank_accounts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "bank_name" character varying(100) NOT NULL,
    "bank_code" character varying(20),
    "account_number" character varying(50) NOT NULL,
    "account_name" character varying(255) NOT NULL,
    "branch" character varying(255),
    "swift_code" character varying(20),
    "logo_url" "text",
    "is_primary" boolean DEFAULT false,
    "is_active" boolean DEFAULT true,
    "display_order" integer DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid"
);


ALTER TABLE "public"."bank_accounts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."billing_history" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "plan" character varying NOT NULL,
    "previous_plan" character varying,
    "amount" integer DEFAULT 0 NOT NULL,
    "note" "text",
    "is_trial" boolean DEFAULT false NOT NULL,
    "changed_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tenant_id" "uuid"
);


ALTER TABLE "public"."billing_history" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."business_profiles" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "business_type" "public"."business_type" DEFAULT 'RETAIL'::"public"."business_type" NOT NULL,
    "enabled_modules" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tenant_id" "uuid"
);


ALTER TABLE "public"."business_profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."cash_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "outlet_id" "uuid",
    "opened_by" "uuid",
    "opened_at" timestamp with time zone NOT NULL,
    "opening_cash" numeric(15,2) NOT NULL,
    "closed_by" "uuid",
    "closed_at" timestamp with time zone,
    "closing_cash" numeric(15,2),
    "expected_cash" numeric(15,2),
    "actual_cash" numeric(15,2),
    "difference" numeric(15,2),
    "total_sales" numeric(15,2),
    "total_transactions" integer,
    "cash_sales" numeric(15,2),
    "card_sales" numeric(15,2),
    "transfer_sales" numeric(15,2),
    "ewallet_sales" numeric(15,2),
    "total_discount" numeric(15,2),
    "notes" "text",
    "status" character varying(20) DEFAULT 'open'::character varying,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid" NOT NULL
);


ALTER TABLE "public"."cash_sessions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."contact_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "topic" "text" NOT NULL,
    "name" "text" NOT NULL,
    "phone" "text",
    "business_name" "text",
    "message" "text" NOT NULL,
    "status" "text" DEFAULT 'new'::"text" NOT NULL,
    "admin_note" "text",
    "ip_address" "text",
    "user_agent" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "handled_at" timestamp with time zone,
    "handled_by" "uuid",
    CONSTRAINT "contact_requests_admin_note_check" CHECK ((("admin_note" IS NULL) OR ("length"("admin_note") <= 1000))),
    CONSTRAINT "contact_requests_business_name_check" CHECK ((("business_name" IS NULL) OR ("length"("business_name") <= 120))),
    CONSTRAINT "contact_requests_message_check" CHECK ((("length"("btrim"("message")) >= 1) AND ("length"("btrim"("message")) <= 2000))),
    CONSTRAINT "contact_requests_name_check" CHECK ((("length"("btrim"("name")) >= 1) AND ("length"("btrim"("name")) <= 100))),
    CONSTRAINT "contact_requests_phone_check" CHECK ((("phone" IS NULL) OR ("length"("phone") <= 30))),
    CONSTRAINT "contact_requests_status_check" CHECK (("status" = ANY (ARRAY['new'::"text", 'contacted'::"text", 'closed'::"text"]))),
    CONSTRAINT "contact_requests_topic_check" CHECK (("topic" = ANY (ARRAY['general'::"text", 'workshop'::"text", 'shop'::"text", 'partner'::"text"])))
);


ALTER TABLE "public"."contact_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."customers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "phone" "text",
    "is_member" boolean DEFAULT false NOT NULL,
    "member_code" "text",
    "joined_at" timestamp with time zone,
    "notes" "text",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "service_reminders_off" boolean DEFAULT false NOT NULL,
    CONSTRAINT "customers_member_has_code" CHECK (((NOT "is_member") OR (("member_code" IS NOT NULL) AND ("joined_at" IS NOT NULL)))),
    CONSTRAINT "customers_name_check" CHECK (("length"("btrim"("name")) > 0)),
    CONSTRAINT "customers_phone_check" CHECK ((("phone" IS NULL) OR ("phone" ~ '^[0-9]{8,15}$'::"text")))
);


ALTER TABLE "public"."customers" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."daily_sales" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "product_id" "uuid",
    "outlet_id" "uuid",
    "sale_date" "date" NOT NULL,
    "quantity_sold" integer DEFAULT 0 NOT NULL,
    "revenue" numeric(12,2) DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid" NOT NULL
);


ALTER TABLE "public"."daily_sales" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."daily_stock" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "product_id" "uuid",
    "outlet_id" "uuid",
    "stock_date" "date" NOT NULL,
    "stock_awal" integer,
    "stock_in" integer DEFAULT 0,
    "stock_out" integer DEFAULT 0,
    "stock_akhir" integer,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid" NOT NULL,
    CONSTRAINT "daily_stock_balances" CHECK (((COALESCE("stock_in", 0) >= 0) AND (COALESCE("stock_out", 0) >= 0) AND ("stock_akhir" = ((COALESCE("stock_awal", 0) + COALESCE("stock_in", 0)) - COALESCE("stock_out", 0)))))
);


ALTER TABLE "public"."daily_stock" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."device_sync_status" (
    "tenant_id" "uuid" NOT NULL,
    "device_key" "text" NOT NULL,
    "user_id" "uuid",
    "outlet_id" "uuid",
    "pending_sales" integer DEFAULT 0 NOT NULL,
    "failed_sales" integer DEFAULT 0 NOT NULL,
    "pending_ops" integer DEFAULT 0 NOT NULL,
    "failed_ops" integer DEFAULT 0 NOT NULL,
    "oldest_pending_at" timestamp with time zone,
    "user_agent" "text",
    "last_seen_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "device_sync_status_device_key_check" CHECK ((("length"("device_key") >= 8) AND ("length"("device_key") <= 64))),
    CONSTRAINT "device_sync_status_failed_ops_check" CHECK (("failed_ops" >= 0)),
    CONSTRAINT "device_sync_status_failed_sales_check" CHECK (("failed_sales" >= 0)),
    CONSTRAINT "device_sync_status_pending_ops_check" CHECK (("pending_ops" >= 0)),
    CONSTRAINT "device_sync_status_pending_sales_check" CHECK (("pending_sales" >= 0))
);


ALTER TABLE "public"."device_sync_status" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."impersonation_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "impersonator_id" "uuid" NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "target_user_id" "uuid" NOT NULL,
    "reason" "text" NOT NULL,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "ended_at" timestamp with time zone,
    "ended_by" "uuid",
    "end_reason" "text",
    "ip_address" character varying(45),
    "user_agent" "text",
    CONSTRAINT "impersonation_sessions_reason_len" CHECK (("char_length"("reason") <= 500))
);


ALTER TABLE "public"."impersonation_sessions" OWNER TO "postgres";


COMMENT ON TABLE "public"."impersonation_sessions" IS 'Superadmin support sessions scoped to one tenant. A reversible overlay on top of the superadmin JWT.';



CREATE TABLE IF NOT EXISTS "public"."loyalty_ledger" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "program_id" "uuid" NOT NULL,
    "customer_id" "uuid" NOT NULL,
    "transaction_id" "uuid",
    "voucher_id" "uuid",
    "delta" integer NOT NULL,
    "reason" "text" NOT NULL,
    "note" "text",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "loyalty_ledger_delta_check" CHECK (("delta" <> 0)),
    CONSTRAINT "loyalty_ledger_reason_check" CHECK (("reason" = ANY (ARRAY['earn'::"text", 'reverse'::"text", 'reward'::"text", 'restore'::"text", 'adjust'::"text"])))
);


ALTER TABLE "public"."loyalty_ledger" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."loyalty_programs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "type" "text" NOT NULL,
    "name" "text" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "config" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "loyalty_programs_type_check" CHECK (("type" = ANY (ARRAY['stamp'::"text", 'points'::"text", 'member_discount'::"text"])))
);


ALTER TABLE "public"."loyalty_programs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."mechanics" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "phone" "text",
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "mechanics_name_check" CHECK (("length"("btrim"("name")) > 0))
);


ALTER TABLE "public"."mechanics" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."member_vouchers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "customer_id" "uuid" NOT NULL,
    "program_id" "uuid",
    "code" "text" NOT NULL,
    "reward" "jsonb" NOT NULL,
    "source" "text" NOT NULL,
    "source_transaction_id" "uuid",
    "status" "text" DEFAULT 'issued'::"text" NOT NULL,
    "issued_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone,
    "redeemed_at" timestamp with time zone,
    "redeemed_transaction_id" "uuid",
    "voided_at" timestamp with time zone,
    "void_reason" "text",
    "created_by" "uuid",
    CONSTRAINT "member_vouchers_source_check" CHECK (("source" = ANY (ARRAY['stamp_reward'::"text", 'manual'::"text"]))),
    CONSTRAINT "member_vouchers_status_check" CHECK (("status" = ANY (ARRAY['issued'::"text", 'redeemed'::"text", 'void'::"text"])))
);


ALTER TABLE "public"."member_vouchers" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."offline_ops" (
    "tenant_id" "uuid" NOT NULL,
    "op_id" "uuid" NOT NULL,
    "kind" "text" NOT NULL,
    "user_id" "uuid",
    "device_id" "text",
    "status" "text" NOT NULL,
    "result" "jsonb",
    "error" "text",
    "occurred_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "offline_ops_status_check" CHECK (("status" = ANY (ARRAY['processing'::"text", 'done'::"text", 'failed'::"text"])))
);


ALTER TABLE "public"."offline_ops" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."operational_expenses" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "outlet_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "category" "text" NOT NULL,
    "description" "text" NOT NULL,
    "amount" numeric(15,2) NOT NULL,
    "receipt_url" "text",
    "expense_date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "is_voided" boolean DEFAULT false,
    "voided_by" "uuid",
    "voided_at" timestamp with time zone,
    "void_reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    CONSTRAINT "operational_expenses_amount_check" CHECK (("amount" > (0)::numeric)),
    CONSTRAINT "operational_expenses_category_check" CHECK (("category" = ANY (ARRAY['listrik'::"text", 'air'::"text", 'gaji'::"text", 'belanja_bahan'::"text", 'perbaikan'::"text", 'transport'::"text", 'sewa'::"text", 'lainnya'::"text"])))
);


ALTER TABLE "public"."operational_expenses" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."outlet_group_members" (
    "outlet_group_id" "uuid" NOT NULL,
    "outlet_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."outlet_group_members" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."outlet_groups" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."outlet_groups" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."outlets" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "owner_id" "uuid",
    "tenant_id" "uuid" NOT NULL,
    "address" "text"
);


ALTER TABLE "public"."outlets" OWNER TO "postgres";


COMMENT ON COLUMN "public"."outlets"."address" IS 'Street address shown on outlet pickers, warehouse pages and printed receipts.';



CREATE TABLE IF NOT EXISTS "public"."owner_notice_reads" (
    "tenant_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "seen_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."owner_notice_reads" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."password_reset_tokens" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "token" "text" NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "used_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);


ALTER TABLE "public"."password_reset_tokens" OWNER TO "postgres";


COMMENT ON TABLE "public"."password_reset_tokens" IS 'Stores password reset tokens for forgot password functionality';



COMMENT ON COLUMN "public"."password_reset_tokens"."token" IS 'Unique token sent to user email for password reset';



COMMENT ON COLUMN "public"."password_reset_tokens"."expires_at" IS 'Token expiry time (default 1 hour from creation)';



COMMENT ON COLUMN "public"."password_reset_tokens"."used_at" IS 'Timestamp when token was used (null if unused)';



CREATE TABLE IF NOT EXISTS "public"."payment_confirmations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "payment_id" "uuid",
    "action" character varying(50) NOT NULL,
    "performed_by" "uuid",
    "reason" "text",
    "metadata" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid"
);


ALTER TABLE "public"."payment_confirmations" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."payment_methods" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "code" character varying(50) NOT NULL,
    "name" character varying(100) NOT NULL,
    "type" character varying(50) NOT NULL,
    "is_active" boolean DEFAULT true,
    "requires_confirmation" boolean DEFAULT false,
    "icon" character varying(50),
    "instructions" "text",
    "account_details" "jsonb",
    "fee_amount" numeric(10,2) DEFAULT 0,
    "fee_percentage" numeric(5,2) DEFAULT 0,
    "display_order" integer DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid",
    CONSTRAINT "payment_methods_template_has_no_details" CHECK ((("tenant_id" IS NOT NULL) OR ("account_details" IS NULL)))
);


ALTER TABLE "public"."payment_methods" OWNER TO "postgres";


CREATE OR REPLACE VIEW "public"."payment_methods_public" AS
 SELECT "id",
    "code",
    "name",
    "type",
    "icon",
    "display_order",
    "is_active"
   FROM "public"."payment_methods"
  WHERE ("is_active" = true);


ALTER VIEW "public"."payment_methods_public" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."payment_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "plan" character varying(20) NOT NULL,
    "amount" integer DEFAULT 0 NOT NULL,
    "payment_method" character varying(30) DEFAULT 'bank_transfer'::character varying NOT NULL,
    "proof_url" "text",
    "status" character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    "admin_note" "text",
    "reviewed_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "reviewed_at" timestamp with time zone,
    "crypto_amount" numeric(20,6),
    "crypto_token" character varying(10),
    "crypto_tx_hash" "text",
    "unique_amount" integer,
    "tenant_id" "uuid"
);


ALTER TABLE "public"."payment_requests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."payments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "transaction_id" "uuid",
    "payment_method_id" "uuid",
    "amount" numeric(15,2) NOT NULL,
    "fee" numeric(10,2) DEFAULT 0,
    "reference_number" character varying(100),
    "payment_proof_url" "text",
    "qris_content" "text",
    "status" character varying(50) DEFAULT 'pending'::character varying,
    "confirmed_by" "uuid",
    "confirmed_at" timestamp with time zone,
    "confirmation_notes" "text",
    "customer_name" character varying(255),
    "customer_phone" character varying(20),
    "customer_email" character varying(255),
    "wa_message_id" character varying(100),
    "wa_status" character varying(50),
    "wa_sent_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "expired_at" timestamp with time zone,
    "tenant_id" "uuid",
    "unique_code" smallint DEFAULT 0 NOT NULL,
    "reference_code" "text",
    CONSTRAINT "payments_amount_not_negative" CHECK (("amount" >= (0)::numeric)),
    CONSTRAINT "payments_reference_code_format" CHECK ((("reference_code" IS NULL) OR ("reference_code" ~ '^[A-Z0-9]{4,40}$'::"text"))),
    CONSTRAINT "payments_status_known" CHECK ((("status")::"text" = ANY ((ARRAY['pending'::character varying, 'paid'::character varying, 'cancelled'::character varying, 'expired'::character varying, 'failed'::character varying])::"text"[]))),
    CONSTRAINT "payments_tenant_required" CHECK (("tenant_id" IS NOT NULL)),
    CONSTRAINT "payments_unique_code_range" CHECK ((("unique_code" >= 0) AND ("unique_code" <= 999)))
);


ALTER TABLE "public"."payments" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."permissions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "key" "text" NOT NULL,
    "description" "text",
    "module" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."permissions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."platform_settings" (
    "key" character varying(100) NOT NULL,
    "value" "text" DEFAULT ''::"text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_by" "uuid"
);


ALTER TABLE "public"."platform_settings" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."pos_devices" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "outlet_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "device_code" "text" NOT NULL,
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "last_seen_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "pos_devices_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'inactive'::"text", 'maintenance'::"text"])))
);


ALTER TABLE "public"."pos_devices" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."product_code_counters" (
    "tenant_id" "uuid" NOT NULL,
    "kind" "text" NOT NULL,
    "last_value" bigint DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "product_code_counters_kind_check" CHECK (("kind" = ANY (ARRAY['sku'::"text", 'barcode'::"text"]))),
    CONSTRAINT "product_code_counters_last_value_check" CHECK (("last_value" >= 0))
);


ALTER TABLE "public"."product_code_counters" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."products" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "sku" "text" NOT NULL,
    "name" "text" NOT NULL,
    "category" "text",
    "price" numeric(10,2),
    "created_at" timestamp with time zone DEFAULT "now"(),
    "reorder_point" integer DEFAULT 10,
    "reorder_quantity" integer DEFAULT 20,
    "lead_time_days" integer DEFAULT 3,
    "owner_id" "uuid",
    "barcode" "text",
    "item_type" "public"."item_type" DEFAULT 'PRODUCT'::"public"."item_type" NOT NULL,
    "stock_behavior" "public"."stock_behavior" DEFAULT 'TRACKED'::"public"."stock_behavior" NOT NULL,
    "pricing_model" "public"."pricing_model" DEFAULT 'FIXED'::"public"."pricing_model" NOT NULL,
    "pricing_tiers" "jsonb",
    "duration_minutes" integer,
    "tenant_id" "uuid" NOT NULL,
    "image_url" "text",
    "cost_price" numeric(14,2),
    CONSTRAINT "products_cost_price_check" CHECK ((("cost_price" IS NULL) OR ("cost_price" >= (0)::numeric)))
);


ALTER TABLE "public"."products" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."promotion_usage" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "promotion_id" "uuid" NOT NULL,
    "transaction_id" "uuid" NOT NULL,
    "user_id" "uuid",
    "discount_applied" numeric(15,2) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "promotion_usage_discount_applied_check" CHECK (("discount_applied" >= (0)::numeric))
);


ALTER TABLE "public"."promotion_usage" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."promotions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "code" character varying(50) NOT NULL,
    "name" character varying(255) NOT NULL,
    "description" "text",
    "type" character varying(50) NOT NULL,
    "discount_amount" numeric(15,2),
    "discount_percentage" numeric(5,2),
    "min_purchase" numeric(15,2),
    "max_discount" numeric(15,2),
    "applicable_products" "uuid"[],
    "applicable_categories" "text"[],
    "buy_quantity" integer,
    "get_quantity" integer,
    "get_product_id" "uuid",
    "start_date" timestamp with time zone,
    "end_date" timestamp with time zone,
    "is_active" boolean DEFAULT true,
    "max_uses" integer,
    "uses_count" integer DEFAULT 0,
    "max_uses_per_customer" integer,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid"
);


ALTER TABLE "public"."promotions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."qris_config" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "merchant_name" character varying(100) NOT NULL,
    "merchant_city" character varying(100) NOT NULL,
    "merchant_id" character varying(50) NOT NULL,
    "merchant_category_code" character varying(4) DEFAULT '5812'::character varying,
    "postal_code" character varying(10),
    "country_code" character varying(2) DEFAULT 'ID'::character varying,
    "currency_code" character varying(3) DEFAULT 'IDR'::character varying,
    "tip_indicator" character varying(2) DEFAULT '01'::character varying,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid"
);


ALTER TABLE "public"."qris_config" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."rate_limits" (
    "key" "text" NOT NULL,
    "window_start" timestamp with time zone DEFAULT "now"() NOT NULL,
    "count" integer DEFAULT 0 NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."rate_limits" OWNER TO "postgres";


COMMENT ON TABLE "public"."rate_limits" IS 'Sliding-window counters for API rate limiting. One row per key, updated in place.';



CREATE TABLE IF NOT EXISTS "public"."reconciliation_runs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "run_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "issue_count" integer NOT NULL,
    "issues" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    CONSTRAINT "reconciliation_runs_issue_count_check" CHECK (("issue_count" >= 0))
);


ALTER TABLE "public"."reconciliation_runs" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."refresh_tokens" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "token_hash" character varying(255) NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "used_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "device_info" "jsonb",
    "ip_address" character varying(45)
);


ALTER TABLE "public"."refresh_tokens" OWNER TO "postgres";


COMMENT ON TABLE "public"."refresh_tokens" IS 'Refresh tokens for JWT rotation (30-day expiry)';



COMMENT ON COLUMN "public"."refresh_tokens"."user_id" IS 'ID of user who owns this refresh token';



COMMENT ON COLUMN "public"."refresh_tokens"."token_hash" IS 'SHA-256 hash of refresh token (never store plain tokens)';



COMMENT ON COLUMN "public"."refresh_tokens"."expires_at" IS 'Expiry timestamp (typically 30 days from creation)';



COMMENT ON COLUMN "public"."refresh_tokens"."used_at" IS 'When token was used for rotation (one-time use)';



COMMENT ON COLUMN "public"."refresh_tokens"."revoked_at" IS 'When token was manually revoked';



COMMENT ON COLUMN "public"."refresh_tokens"."device_info" IS 'Optional device/browser information';



COMMENT ON COLUMN "public"."refresh_tokens"."ip_address" IS 'Optional IP address for security monitoring';



CREATE TABLE IF NOT EXISTS "public"."role_permissions" (
    "role_id" "uuid" NOT NULL,
    "permission_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."role_permissions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."roles" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid",
    "key" "text" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "is_system" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."roles" OWNER TO "postgres";


CREATE SEQUENCE IF NOT EXISTS "public"."sales_transaction_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "public"."sales_transaction_seq" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."service_order_items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "service_order_id" "uuid" NOT NULL,
    "product_id" "uuid" NOT NULL,
    "quantity" integer NOT NULL,
    "unit_price" numeric(15,2),
    "added_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "price_reason" "text",
    "price_note" "text",
    CONSTRAINT "service_order_items_price_reason_check" CHECK ((("price_reason" IS NULL) OR ("price_reason" = ANY (ARRAY['OWNER_POLICY'::"text", 'ROUNDING'::"text", 'DAMAGED'::"text", 'COMPLAINT'::"text", 'OTHER'::"text"])))),
    CONSTRAINT "service_order_items_quantity_check" CHECK (("quantity" > 0)),
    CONSTRAINT "service_order_items_unit_price_check" CHECK ((("unit_price" IS NULL) OR ("unit_price" >= (0)::numeric)))
);


ALTER TABLE "public"."service_order_items" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."service_orders" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "outlet_id" "uuid" NOT NULL,
    "vehicle_id" "uuid" NOT NULL,
    "customer_id" "uuid",
    "mechanic_id" "uuid",
    "complaint" "text",
    "odometer_km" integer,
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "transaction_id" "uuid",
    "opened_by" "uuid",
    "opened_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "closed_at" timestamp with time zone,
    "cancelled_by" "uuid",
    "cancel_reason" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "manual_discount" numeric(15,2) DEFAULT 0 NOT NULL,
    "discount_reason" "text",
    "discount_note" "text",
    CONSTRAINT "service_orders_cancel_has_reason" CHECK ((("status" <> 'cancelled'::"text") OR (("cancel_reason" IS NOT NULL) AND ("length"("btrim"("cancel_reason")) > 0)))),
    CONSTRAINT "service_orders_closed_has_time" CHECK ((("status" = 'open'::"text") OR ("closed_at" IS NOT NULL))),
    CONSTRAINT "service_orders_discount_reason_check" CHECK ((("discount_reason" IS NULL) OR ("discount_reason" = ANY (ARRAY['OWNER_POLICY'::"text", 'ROUNDING'::"text", 'DAMAGED'::"text", 'COMPLAINT'::"text", 'OTHER'::"text"])))),
    CONSTRAINT "service_orders_manual_discount_check" CHECK ((("manual_discount" >= (0)::numeric) AND (("manual_discount" = (0)::numeric) OR ("discount_reason" IS NOT NULL)))),
    CONSTRAINT "service_orders_odometer_km_check" CHECK ((("odometer_km" IS NULL) OR ("odometer_km" >= 0))),
    CONSTRAINT "service_orders_status_check" CHECK (("status" = ANY (ARRAY['open'::"text", 'paid'::"text", 'cancelled'::"text"])))
);


ALTER TABLE "public"."service_orders" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."service_reminders" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "vehicle_id" "uuid" NOT NULL,
    "service_order_id" "uuid" NOT NULL,
    "action" "text" NOT NULL,
    "snooze_until" "date",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "service_reminders_action_check" CHECK (("action" = ANY (ARRAY['sent'::"text", 'snoozed'::"text", 'skipped'::"text"]))),
    CONSTRAINT "service_reminders_snooze_date" CHECK ((("action" = 'snoozed'::"text") = ("snooze_until" IS NOT NULL)))
);


ALTER TABLE "public"."service_reminders" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."shifts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "outlet_id" "uuid" NOT NULL,
    "device_id" "uuid",
    "cashier_user_id" "uuid" NOT NULL,
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "opening_cash" numeric(14,2) DEFAULT 0 NOT NULL,
    "cash_sales" numeric(14,2) DEFAULT 0 NOT NULL,
    "cash_refunds" numeric(14,2) DEFAULT 0 NOT NULL,
    "cash_in" numeric(14,2) DEFAULT 0 NOT NULL,
    "cash_out" numeric(14,2) DEFAULT 0 NOT NULL,
    "expected_cash" numeric(14,2),
    "actual_cash" numeric(14,2),
    "cash_difference" numeric(14,2) GENERATED ALWAYS AS (
CASE
    WHEN (("actual_cash" IS NOT NULL) AND ("expected_cash" IS NOT NULL)) THEN ("actual_cash" - "expected_cash")
    ELSE NULL::numeric
END) STORED,
    "cashier_note" "text",
    "manager_note" "text",
    "opened_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "closed_at" timestamp with time zone,
    "submitted_at" timestamp with time zone,
    "approved_by" "uuid",
    "approved_at" timestamp with time zone,
    CONSTRAINT "shifts_status_check" CHECK (("status" = ANY (ARRAY['open'::"text", 'pending_approval'::"text", 'closed'::"text", 'rejected'::"text"])))
);


ALTER TABLE "public"."shifts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."stock_alerts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "product_id" "uuid",
    "outlet_id" "uuid",
    "alert_type" character varying(50) NOT NULL,
    "current_stock" integer NOT NULL,
    "reorder_point" integer NOT NULL,
    "is_acknowledged" boolean DEFAULT false,
    "acknowledged_by" "uuid",
    "acknowledged_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid"
);


ALTER TABLE "public"."stock_alerts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."stock_movements" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "product_id" "uuid" NOT NULL,
    "outlet_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "movement_type" "text" NOT NULL,
    "quantity" integer NOT NULL,
    "previous_stock" integer NOT NULL,
    "new_stock" integer NOT NULL,
    "reason" "text",
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "reference_type" "text",
    "reference_id" "uuid",
    "notes" "text",
    CONSTRAINT "stock_movements_movement_type_check" CHECK (("movement_type" = ANY (ARRAY['IN'::"text", 'OUT'::"text", 'ADJUSTMENT'::"text", 'RETURN'::"text", 'DAMAGED'::"text"]))),
    CONSTRAINT "stock_movements_quantity_positive" CHECK (("quantity" > 0))
);


ALTER TABLE "public"."stock_movements" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."tenants" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "slug" "text",
    "status" "text" DEFAULT 'active'::"text" NOT NULL,
    "plan" "text" DEFAULT 'free'::"text" NOT NULL,
    "owner_user_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "trial_store" boolean DEFAULT false NOT NULL,
    "corrections_need_approval" boolean DEFAULT true NOT NULL,
    "display_name" "text",
    "logo_url" "text",
    "custom_domain" "text",
    "wa_owner_numbers" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "wa_notify_corrections" boolean DEFAULT false NOT NULL,
    "wa_send_receipts" boolean DEFAULT false NOT NULL,
    "shift_cash_presets" integer[] DEFAULT '{50000,100000,200000,500000,1000000}'::integer[] NOT NULL,
    "service_reminder_days" integer DEFAULT 60 NOT NULL,
    "service_reminder_km" integer DEFAULT 2000 NOT NULL,
    "service_reminder_message" "text",
    "store_home_enabled" boolean DEFAULT false NOT NULL,
    CONSTRAINT "tenants_custom_domain_format" CHECK ((("custom_domain" IS NULL) OR (("custom_domain" = "lower"("custom_domain")) AND ("custom_domain" !~ '^www\.'::"text") AND ("custom_domain" ~ '^[a-z0-9.-]+\.[a-z]{2,}$'::"text")))),
    CONSTRAINT "tenants_display_name_length" CHECK ((("display_name" IS NULL) OR (("char_length"("btrim"("display_name")) >= 1) AND ("char_length"("btrim"("display_name")) <= 40)))),
    CONSTRAINT "tenants_plan_check" CHECK (("plan" = ANY (ARRAY['free'::"text", 'warung'::"text", 'starter'::"text", 'professional'::"text", 'business'::"text", 'enterprise'::"text", 'custom'::"text"]))),
    CONSTRAINT "tenants_service_reminder_check" CHECK (((("service_reminder_days" >= 14) AND ("service_reminder_days" <= 365)) AND (("service_reminder_km" >= 500) AND ("service_reminder_km" <= 20000)) AND (("service_reminder_message" IS NULL) OR (("char_length"("service_reminder_message") >= 1) AND ("char_length"("service_reminder_message") <= 1000))))),
    CONSTRAINT "tenants_shift_cash_presets_check" CHECK (((("cardinality"("shift_cash_presets") >= 1) AND ("cardinality"("shift_cash_presets") <= 8)) AND (0 < ALL ("shift_cash_presets")) AND (100000000 >= ALL ("shift_cash_presets")))),
    CONSTRAINT "tenants_status_check" CHECK (("status" = ANY (ARRAY['active'::"text", 'suspended'::"text", 'cancelled'::"text"]))),
    CONSTRAINT "tenants_wa_owner_numbers_check" CHECK ((("cardinality"("wa_owner_numbers") <= 3) AND ("array_to_string"("wa_owner_numbers", ','::"text") ~ '^(62[0-9]{8,13}(,62[0-9]{8,13})*)?$'::"text")))
);


ALTER TABLE "public"."tenants" OWNER TO "postgres";


COMMENT ON COLUMN "public"."tenants"."store_home_enabled" IS 'Shows the store home page (/beranda) at the root of the store''s own domain instead of the login page.';



CREATE TABLE IF NOT EXISTS "public"."transaction_approvals" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "outlet_id" "uuid" NOT NULL,
    "transaction_id" "uuid",
    "shift_id" "uuid",
    "action_type" "text" NOT NULL,
    "requested_by" "uuid" NOT NULL,
    "approved_by" "uuid",
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "reason" "text" NOT NULL,
    "amount" numeric(14,2),
    "requested_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "decided_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "pin_verified_at" timestamp with time zone,
    "details" "jsonb",
    CONSTRAINT "transaction_approvals_action_type_check" CHECK (("action_type" = ANY (ARRAY['void'::"text", 'refund'::"text", 'exchange'::"text", 'discount_override'::"text", 'cash_drawer_open'::"text", 'payment_correction'::"text", 'shift_close'::"text"]))),
    CONSTRAINT "transaction_approvals_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'approved'::"text", 'rejected'::"text"])))
);


ALTER TABLE "public"."transaction_approvals" OWNER TO "postgres";


COMMENT ON COLUMN "public"."transaction_approvals"."pin_verified_at" IS 'Timestamp when PIN was verified during approval';



CREATE TABLE IF NOT EXISTS "public"."transaction_events" (
    "event_id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "transaction_id" "uuid" NOT NULL,
    "seq" integer NOT NULL,
    "event_type" "text" NOT NULL,
    "operation_id" "text",
    "actor_id" "uuid",
    "occurred_at" timestamp with time zone NOT NULL,
    "recorded_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "schema_version" smallint DEFAULT 1 NOT NULL,
    "snapshot" "jsonb" NOT NULL,
    "changes" "jsonb",
    "reason" "text",
    "metadata" "jsonb",
    CONSTRAINT "transaction_events_event_type_check" CHECK (("event_type" = ANY (ARRAY['SALE_CREATED'::"text", 'SALE_COMPLETED'::"text", 'SALE_VOIDED'::"text", 'STOCK_SHORTAGE'::"text", 'LEGACY_SNAPSHOT'::"text", 'PAYMENT_RECORDED'::"text", 'PAYMENT_CONFIRMED'::"text", 'LOYALTY_PENDING'::"text", 'PROMO_APPLIED'::"text", 'APPROVAL_REQUESTED'::"text", 'APPROVAL_REJECTED'::"text", 'REFUND_ISSUED'::"text", 'EXCHANGE_ISSUED'::"text"]))),
    CONSTRAINT "transaction_events_seq_check" CHECK (("seq" > 0))
);


ALTER TABLE "public"."transaction_events" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."transaction_exchanges" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "transaction_id" "uuid" NOT NULL,
    "refund_id" "uuid" NOT NULL,
    "new_transaction_id" "uuid" NOT NULL,
    "approval_id" "uuid",
    "returned_amount" numeric(15,2) NOT NULL,
    "new_amount" numeric(15,2) NOT NULL,
    "difference" numeric(15,2) NOT NULL,
    "payment_method" "text",
    "created_by" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "transaction_exchanges_check" CHECK (("difference" = ("new_amount" - "returned_amount"))),
    CONSTRAINT "transaction_exchanges_new_amount_check" CHECK (("new_amount" > (0)::numeric)),
    CONSTRAINT "transaction_exchanges_returned_amount_check" CHECK (("returned_amount" > (0)::numeric))
);


ALTER TABLE "public"."transaction_exchanges" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."transaction_items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "transaction_id" "uuid",
    "product_id" "uuid",
    "product_name" character varying(255) NOT NULL,
    "product_sku" character varying(100),
    "quantity" integer NOT NULL,
    "unit_price" numeric(15,2) NOT NULL,
    "line_total" numeric(15,2) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid" NOT NULL,
    "unit_cost" numeric(14,2),
    "list_price" numeric(15,2),
    "discount_reason" "text",
    "discount_note" "text",
    CONSTRAINT "transaction_items_amounts_not_negative" CHECK ((("unit_price" >= (0)::numeric) AND ("line_total" >= (0)::numeric) AND (("list_price" IS NULL) OR ("list_price" >= (0)::numeric)))),
    CONSTRAINT "transaction_items_discount_reason_check" CHECK ((("discount_reason" IS NULL) OR ("discount_reason" = ANY (ARRAY['OWNER_POLICY'::"text", 'ROUNDING'::"text", 'DAMAGED'::"text", 'COMPLAINT'::"text", 'OTHER'::"text"])))),
    CONSTRAINT "transaction_items_line_total" CHECK (("abs"(("line_total" - (("quantity")::numeric * "unit_price"))) <= 0.01)),
    CONSTRAINT "transaction_items_quantity_positive" CHECK (("quantity" > 0)),
    CONSTRAINT "transaction_items_unit_cost_check" CHECK ((("unit_cost" IS NULL) OR ("unit_cost" >= (0)::numeric)))
);


ALTER TABLE "public"."transaction_items" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."transaction_refund_items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "refund_id" "uuid" NOT NULL,
    "transaction_item_id" "uuid" NOT NULL,
    "product_id" "uuid",
    "quantity" integer NOT NULL,
    "amount" numeric(15,2) NOT NULL,
    "restock" boolean NOT NULL,
    CONSTRAINT "transaction_refund_items_amount_check" CHECK (("amount" >= (0)::numeric)),
    CONSTRAINT "transaction_refund_items_quantity_check" CHECK (("quantity" > 0))
);


ALTER TABLE "public"."transaction_refund_items" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."transaction_refunds" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "transaction_id" "uuid" NOT NULL,
    "approval_id" "uuid",
    "amount" numeric(15,2) NOT NULL,
    "cash_amount" numeric(15,2) DEFAULT 0 NOT NULL,
    "payment_method" "text" NOT NULL,
    "reason" "text" NOT NULL,
    "requested_by" "uuid",
    "refunded_by" "uuid" NOT NULL,
    "shift_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "transaction_refunds_amount_check" CHECK (("amount" > (0)::numeric)),
    CONSTRAINT "transaction_refunds_check" CHECK ((("cash_amount" >= (0)::numeric) AND ("cash_amount" <= "amount"))),
    CONSTRAINT "transaction_refunds_reason_check" CHECK (("length"("btrim"("reason")) > 0))
);


ALTER TABLE "public"."transaction_refunds" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."transactions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "transaction_id" character varying(50) NOT NULL,
    "outlet_id" "uuid",
    "cashier_id" "uuid",
    "status" character varying(20) DEFAULT 'completed'::character varying NOT NULL,
    "subtotal" numeric(15,2) NOT NULL,
    "discount_amount" numeric(15,2) DEFAULT 0,
    "tax_amount" numeric(15,2) DEFAULT 0,
    "total_amount" numeric(15,2) NOT NULL,
    "payment_method" character varying(50) NOT NULL,
    "amount_paid" numeric(15,2) NOT NULL,
    "change_amount" numeric(15,2) DEFAULT 0,
    "void_reason" "text",
    "voided_by" "uuid",
    "voided_at" timestamp with time zone,
    "refund_reason" "text",
    "refunded_by" "uuid",
    "refunded_at" timestamp with time zone,
    "refund_amount" numeric(15,2),
    "notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid" NOT NULL,
    "device_id" "uuid",
    "shift_id" "uuid",
    "customer_id" "uuid",
    "vehicle_id" "uuid",
    "service_order_id" "uuid",
    "voucher_id" "uuid",
    "voucher_discount" numeric(15,2) DEFAULT 0 NOT NULL,
    "manual_discount" numeric(15,2) DEFAULT 0 NOT NULL,
    "discount_reason" "text",
    "discount_note" "text",
    "exchange_credit" numeric(15,2) DEFAULT 0 NOT NULL,
    CONSTRAINT "transactions_amounts_not_negative" CHECK ((("subtotal" >= (0)::numeric) AND ("total_amount" >= (0)::numeric) AND (COALESCE("discount_amount", (0)::numeric) >= (0)::numeric) AND (COALESCE("tax_amount", (0)::numeric) >= (0)::numeric) AND ("amount_paid" >= (0)::numeric) AND (COALESCE("change_amount", (0)::numeric) >= (0)::numeric))),
    CONSTRAINT "transactions_completed_paid" CHECK (((("status")::"text" <> ALL ((ARRAY['completed'::character varying, 'refunded'::character varying])::"text"[])) OR ("amount_paid" >= "total_amount"))),
    CONSTRAINT "transactions_discount_reason_check" CHECK ((("discount_reason" IS NULL) OR ("discount_reason" = ANY (ARRAY['OWNER_POLICY'::"text", 'ROUNDING'::"text", 'DAMAGED'::"text", 'COMPLAINT'::"text", 'OTHER'::"text"])))),
    CONSTRAINT "transactions_exchange_credit_within_total" CHECK ((("exchange_credit" >= (0)::numeric) AND ("exchange_credit" <= "total_amount"))),
    CONSTRAINT "transactions_manual_discount_check" CHECK ((("manual_discount" >= (0)::numeric) AND (("manual_discount" = (0)::numeric) OR ("discount_reason" IS NOT NULL)))),
    CONSTRAINT "transactions_refund_within_total" CHECK ((("refund_amount" IS NULL) OR (("refund_amount" >= (0)::numeric) AND ("refund_amount" <= "total_amount")))),
    CONSTRAINT "transactions_status_known" CHECK ((("status")::"text" = ANY ((ARRAY['pending'::character varying, 'completed'::character varying, 'voided'::character varying, 'refunded'::character varying])::"text"[]))),
    CONSTRAINT "transactions_voucher_discount_check" CHECK (("voucher_discount" >= (0)::numeric))
);


ALTER TABLE "public"."transactions" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."user_role_assignments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "role_id" "uuid" NOT NULL,
    "scope_type" "text" NOT NULL,
    "outlet_id" "uuid",
    "outlet_group_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "user_role_assignments_scope_type_check" CHECK (("scope_type" = ANY (ARRAY['TENANT'::"text", 'OUTLET'::"text", 'OUTLET_GROUP'::"text"])))
);


ALTER TABLE "public"."user_role_assignments" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."vehicles" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tenant_id" "uuid" NOT NULL,
    "plate_number" "text" NOT NULL,
    "brand" "text",
    "model" "text",
    "customer_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "vehicles_plate_number_check" CHECK (("plate_number" ~ '^[A-Z0-9]{2,12}$'::"text"))
);


ALTER TABLE "public"."vehicles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."wa_templates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" character varying(100) NOT NULL,
    "type" character varying(50) NOT NULL,
    "content" "text" NOT NULL,
    "variables" "jsonb",
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "tenant_id" "uuid"
);


ALTER TABLE "public"."wa_templates" OWNER TO "postgres";


ALTER TABLE ONLY "public"."_migrations" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."_migrations_id_seq"'::"regclass");



ALTER TABLE ONLY "public"."_migrations"
    ADD CONSTRAINT "_migrations_filename_key" UNIQUE ("filename");



ALTER TABLE ONLY "public"."_migrations"
    ADD CONSTRAINT "_migrations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."audit_log_failures"
    ADD CONSTRAINT "audit_log_failures_pkey" PRIMARY KEY ("audit_id");



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."bank_accounts"
    ADD CONSTRAINT "bank_accounts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."billing_history"
    ADD CONSTRAINT "billing_history_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."business_profiles"
    ADD CONSTRAINT "business_profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."business_profiles"
    ADD CONSTRAINT "business_profiles_user_id_key" UNIQUE ("user_id");



ALTER TABLE ONLY "public"."cash_sessions"
    ADD CONSTRAINT "cash_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."contact_requests"
    ADD CONSTRAINT "contact_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."customers"
    ADD CONSTRAINT "customers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."daily_sales"
    ADD CONSTRAINT "daily_sales_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."daily_sales"
    ADD CONSTRAINT "daily_sales_product_id_outlet_id_sale_date_key" UNIQUE ("product_id", "outlet_id", "sale_date");



ALTER TABLE ONLY "public"."daily_stock"
    ADD CONSTRAINT "daily_stock_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."daily_stock"
    ADD CONSTRAINT "daily_stock_product_id_outlet_id_stock_date_key" UNIQUE ("product_id", "outlet_id", "stock_date");



ALTER TABLE ONLY "public"."device_sync_status"
    ADD CONSTRAINT "device_sync_status_pkey" PRIMARY KEY ("tenant_id", "device_key");



ALTER TABLE ONLY "public"."impersonation_sessions"
    ADD CONSTRAINT "impersonation_sessions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."loyalty_ledger"
    ADD CONSTRAINT "loyalty_ledger_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."loyalty_programs"
    ADD CONSTRAINT "loyalty_programs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."loyalty_programs"
    ADD CONSTRAINT "loyalty_programs_tenant_type_key" UNIQUE ("tenant_id", "type");



ALTER TABLE ONLY "public"."mechanics"
    ADD CONSTRAINT "mechanics_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."member_vouchers"
    ADD CONSTRAINT "member_vouchers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."member_vouchers"
    ADD CONSTRAINT "member_vouchers_tenant_code_key" UNIQUE ("tenant_id", "code");



ALTER TABLE ONLY "public"."offline_ops"
    ADD CONSTRAINT "offline_ops_pkey" PRIMARY KEY ("tenant_id", "op_id");



ALTER TABLE ONLY "public"."operational_expenses"
    ADD CONSTRAINT "operational_expenses_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."outlet_group_members"
    ADD CONSTRAINT "outlet_group_members_pkey" PRIMARY KEY ("outlet_group_id", "outlet_id");



ALTER TABLE ONLY "public"."outlet_groups"
    ADD CONSTRAINT "outlet_groups_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."outlet_groups"
    ADD CONSTRAINT "outlet_groups_tenant_id_name_key" UNIQUE ("tenant_id", "name");



ALTER TABLE ONLY "public"."outlets"
    ADD CONSTRAINT "outlets_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."owner_notice_reads"
    ADD CONSTRAINT "owner_notice_reads_pkey" PRIMARY KEY ("tenant_id", "user_id");



ALTER TABLE ONLY "public"."password_reset_tokens"
    ADD CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."password_reset_tokens"
    ADD CONSTRAINT "password_reset_tokens_token_key" UNIQUE ("token");



ALTER TABLE ONLY "public"."payment_confirmations"
    ADD CONSTRAINT "payment_confirmations_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."payment_methods"
    ADD CONSTRAINT "payment_methods_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."payment_requests"
    ADD CONSTRAINT "payment_requests_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."payments"
    ADD CONSTRAINT "payments_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."payments"
    ADD CONSTRAINT "payments_reference_number_key" UNIQUE ("reference_number");



ALTER TABLE ONLY "public"."permissions"
    ADD CONSTRAINT "permissions_key_key" UNIQUE ("key");



ALTER TABLE ONLY "public"."permissions"
    ADD CONSTRAINT "permissions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."platform_settings"
    ADD CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("key");



ALTER TABLE ONLY "public"."pos_devices"
    ADD CONSTRAINT "pos_devices_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."pos_devices"
    ADD CONSTRAINT "pos_devices_tenant_id_device_code_key" UNIQUE ("tenant_id", "device_code");



ALTER TABLE ONLY "public"."product_code_counters"
    ADD CONSTRAINT "product_code_counters_pkey" PRIMARY KEY ("tenant_id", "kind");



ALTER TABLE ONLY "public"."products"
    ADD CONSTRAINT "products_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."products"
    ADD CONSTRAINT "products_sku_owner_id_unique" UNIQUE ("sku", "owner_id");



ALTER TABLE ONLY "public"."promotion_usage"
    ADD CONSTRAINT "promotion_usage_once_per_sale" UNIQUE ("promotion_id", "transaction_id");



ALTER TABLE ONLY "public"."promotion_usage"
    ADD CONSTRAINT "promotion_usage_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."promotions"
    ADD CONSTRAINT "promotions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."qris_config"
    ADD CONSTRAINT "qris_config_merchant_id_key" UNIQUE ("merchant_id");



ALTER TABLE ONLY "public"."qris_config"
    ADD CONSTRAINT "qris_config_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."rate_limits"
    ADD CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("key");



ALTER TABLE ONLY "public"."reconciliation_runs"
    ADD CONSTRAINT "reconciliation_runs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."refresh_tokens"
    ADD CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."refresh_tokens"
    ADD CONSTRAINT "refresh_tokens_token_hash_key" UNIQUE ("token_hash");



ALTER TABLE ONLY "public"."role_permissions"
    ADD CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id", "permission_id");



ALTER TABLE ONLY "public"."roles"
    ADD CONSTRAINT "roles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."roles"
    ADD CONSTRAINT "roles_tenant_id_key_key" UNIQUE ("tenant_id", "key");



ALTER TABLE ONLY "public"."service_order_items"
    ADD CONSTRAINT "service_order_items_one_line_per_product" UNIQUE ("service_order_id", "product_id");



ALTER TABLE ONLY "public"."service_order_items"
    ADD CONSTRAINT "service_order_items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."service_reminders"
    ADD CONSTRAINT "service_reminders_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."stock_alerts"
    ADD CONSTRAINT "stock_alerts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."stock_movements"
    ADD CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tenants"
    ADD CONSTRAINT "tenants_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tenants"
    ADD CONSTRAINT "tenants_slug_key" UNIQUE ("slug");



ALTER TABLE ONLY "public"."transaction_approvals"
    ADD CONSTRAINT "transaction_approvals_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."transaction_events"
    ADD CONSTRAINT "transaction_events_pkey" PRIMARY KEY ("event_id");



ALTER TABLE ONLY "public"."transaction_events"
    ADD CONSTRAINT "transaction_events_transaction_id_seq_key" UNIQUE ("transaction_id", "seq");



ALTER TABLE ONLY "public"."transaction_exchanges"
    ADD CONSTRAINT "transaction_exchanges_approval_id_key" UNIQUE ("approval_id");



ALTER TABLE ONLY "public"."transaction_exchanges"
    ADD CONSTRAINT "transaction_exchanges_new_transaction_id_key" UNIQUE ("new_transaction_id");



ALTER TABLE ONLY "public"."transaction_exchanges"
    ADD CONSTRAINT "transaction_exchanges_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."transaction_exchanges"
    ADD CONSTRAINT "transaction_exchanges_refund_id_key" UNIQUE ("refund_id");



ALTER TABLE ONLY "public"."transaction_items"
    ADD CONSTRAINT "transaction_items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."transaction_refund_items"
    ADD CONSTRAINT "transaction_refund_items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."transaction_refunds"
    ADD CONSTRAINT "transaction_refunds_approval_id_key" UNIQUE ("approval_id");



ALTER TABLE ONLY "public"."transaction_refunds"
    ADD CONSTRAINT "transaction_refunds_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."user_role_assignments"
    ADD CONSTRAINT "user_role_assignments_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_email_key" UNIQUE ("email");



ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."vehicles"
    ADD CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."vehicles"
    ADD CONSTRAINT "vehicles_tenant_plate_key" UNIQUE ("tenant_id", "plate_number");



ALTER TABLE ONLY "public"."wa_templates"
    ADD CONSTRAINT "wa_templates_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."whatsapp_outbox"
    ADD CONSTRAINT "whatsapp_outbox_dedupe_key_key" UNIQUE ("dedupe_key");



ALTER TABLE ONLY "public"."whatsapp_outbox"
    ADD CONSTRAINT "whatsapp_outbox_pkey" PRIMARY KEY ("id");



CREATE INDEX "audit_log_failures_waiting_idx" ON "public"."audit_log_failures" USING "btree" ("failed_at") WHERE ("written_at" IS NULL);



CREATE INDEX "contact_requests_status_created_idx" ON "public"."contact_requests" USING "btree" ("status", "created_at" DESC);



CREATE UNIQUE INDEX "customers_tenant_member_code_key" ON "public"."customers" USING "btree" ("tenant_id", "member_code") WHERE ("member_code" IS NOT NULL);



CREATE INDEX "customers_tenant_name_idx" ON "public"."customers" USING "btree" ("tenant_id", "lower"("name"));



CREATE INDEX "customers_tenant_phone_idx" ON "public"."customers" USING "btree" ("tenant_id", "phone");



CREATE INDEX "device_sync_status_tenant_seen" ON "public"."device_sync_status" USING "btree" ("tenant_id", "last_seen_at" DESC);



CREATE INDEX "idx_audit_logs_action" ON "public"."audit_logs" USING "btree" ("action");



CREATE INDEX "idx_audit_logs_actor" ON "public"."audit_logs" USING "btree" ("actor_user_id");



CREATE INDEX "idx_audit_logs_created_at" ON "public"."audit_logs" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_audit_logs_entity" ON "public"."audit_logs" USING "btree" ("entity_type", "entity_id");



CREATE INDEX "idx_audit_logs_entity_id" ON "public"."audit_logs" USING "btree" ("entity_id") WHERE ("entity_id" IS NOT NULL);



CREATE INDEX "idx_audit_logs_entity_type" ON "public"."audit_logs" USING "btree" ("entity_type");



CREATE INDEX "idx_audit_logs_impersonation" ON "public"."audit_logs" USING "btree" ("impersonation_id") WHERE ("impersonation_id" IS NOT NULL);



CREATE INDEX "idx_audit_logs_outlet_id" ON "public"."audit_logs" USING "btree" ("outlet_id");



CREATE INDEX "idx_audit_logs_tenant_id" ON "public"."audit_logs" USING "btree" ("tenant_id");



CREATE INDEX "idx_audit_logs_user_entity" ON "public"."audit_logs" USING "btree" ("user_id", "entity_type", "created_at" DESC);



CREATE INDEX "idx_audit_logs_user_id" ON "public"."audit_logs" USING "btree" ("user_id");



CREATE INDEX "idx_billing_history_user_id" ON "public"."billing_history" USING "btree" ("user_id", "created_at" DESC);



CREATE INDEX "idx_business_profiles_user" ON "public"."business_profiles" USING "btree" ("user_id");



CREATE INDEX "idx_cash_sessions_opened_at" ON "public"."cash_sessions" USING "btree" ("opened_at");



CREATE INDEX "idx_cash_sessions_outlet_id" ON "public"."cash_sessions" USING "btree" ("outlet_id");



CREATE INDEX "idx_cash_sessions_status" ON "public"."cash_sessions" USING "btree" ("status");



CREATE INDEX "idx_cash_sessions_tenant_id" ON "public"."cash_sessions" USING "btree" ("tenant_id");



CREATE INDEX "idx_daily_sales_tenant_id" ON "public"."daily_sales" USING "btree" ("tenant_id");



CREATE INDEX "idx_daily_stock_outlet_id" ON "public"."daily_stock" USING "btree" ("outlet_id");



CREATE INDEX "idx_daily_stock_product_outlet_date" ON "public"."daily_stock" USING "btree" ("product_id", "outlet_id", "stock_date" DESC);



CREATE INDEX "idx_daily_stock_stock_date" ON "public"."daily_stock" USING "btree" ("stock_date" DESC);



CREATE INDEX "idx_daily_stock_tenant_id" ON "public"."daily_stock" USING "btree" ("tenant_id");



CREATE INDEX "idx_expenses_category" ON "public"."operational_expenses" USING "btree" ("category");



CREATE INDEX "idx_expenses_created" ON "public"."operational_expenses" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_expenses_date" ON "public"."operational_expenses" USING "btree" ("expense_date" DESC);



CREATE INDEX "idx_expenses_outlet_date" ON "public"."operational_expenses" USING "btree" ("outlet_id", "expense_date" DESC);



CREATE INDEX "idx_expenses_user_date" ON "public"."operational_expenses" USING "btree" ("user_id", "expense_date" DESC);



CREATE INDEX "idx_impersonation_active" ON "public"."impersonation_sessions" USING "btree" ("impersonator_id") WHERE ("ended_at" IS NULL);



CREATE INDEX "idx_impersonation_tenant" ON "public"."impersonation_sessions" USING "btree" ("tenant_id", "started_at" DESC);



CREATE INDEX "idx_ogm_outlet_id" ON "public"."outlet_group_members" USING "btree" ("outlet_id");



CREATE INDEX "idx_operational_expenses_tenant_id" ON "public"."operational_expenses" USING "btree" ("tenant_id");



CREATE INDEX "idx_outlet_groups_tenant_id" ON "public"."outlet_groups" USING "btree" ("tenant_id");



CREATE INDEX "idx_outlets_owner_id" ON "public"."outlets" USING "btree" ("owner_id");



CREATE INDEX "idx_outlets_tenant_id" ON "public"."outlets" USING "btree" ("tenant_id");



CREATE UNIQUE INDEX "idx_outlets_tenant_name" ON "public"."outlets" USING "btree" ("tenant_id", "name");



CREATE INDEX "idx_password_reset_tokens_expires_at" ON "public"."password_reset_tokens" USING "btree" ("expires_at");



CREATE INDEX "idx_password_reset_tokens_token" ON "public"."password_reset_tokens" USING "btree" ("token");



CREATE INDEX "idx_password_reset_tokens_user_id" ON "public"."password_reset_tokens" USING "btree" ("user_id");



CREATE INDEX "idx_payment_confirmations_payment" ON "public"."payment_confirmations" USING "btree" ("payment_id");



CREATE INDEX "idx_payment_requests_crypto" ON "public"."payment_requests" USING "btree" ("crypto_token", "crypto_amount") WHERE ((("status")::"text" = 'pending'::"text") AND ("crypto_token" IS NOT NULL));



CREATE INDEX "idx_payment_requests_status" ON "public"."payment_requests" USING "btree" ("status") WHERE (("status")::"text" = 'pending'::"text");



CREATE INDEX "idx_payment_requests_user_id" ON "public"."payment_requests" USING "btree" ("user_id", "created_at" DESC);



CREATE INDEX "idx_payments_created" ON "public"."payments" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_payments_reference" ON "public"."payments" USING "btree" ("reference_number");



CREATE INDEX "idx_payments_status" ON "public"."payments" USING "btree" ("status");



CREATE INDEX "idx_payments_tenant_id" ON "public"."payments" USING "btree" ("tenant_id");



CREATE INDEX "idx_payments_transaction" ON "public"."payments" USING "btree" ("transaction_id");



CREATE INDEX "idx_pos_devices_tenant_outlet" ON "public"."pos_devices" USING "btree" ("tenant_id", "outlet_id");



CREATE INDEX "idx_products_barcode" ON "public"."products" USING "btree" ("barcode") WHERE ("barcode" IS NOT NULL);



CREATE INDEX "idx_products_item_type" ON "public"."products" USING "btree" ("item_type");



CREATE INDEX "idx_products_name_trgm" ON "public"."products" USING "gin" ("name" "public"."gin_trgm_ops");



CREATE INDEX "idx_products_owner_id" ON "public"."products" USING "btree" ("owner_id");



CREATE INDEX "idx_products_sku_trgm" ON "public"."products" USING "gin" ("sku" "public"."gin_trgm_ops");



CREATE INDEX "idx_products_stock_behavior" ON "public"."products" USING "btree" ("stock_behavior");



CREATE INDEX "idx_products_tenant_id" ON "public"."products" USING "btree" ("tenant_id");



CREATE UNIQUE INDEX "idx_products_tenant_sku" ON "public"."products" USING "btree" ("tenant_id", "sku");



CREATE INDEX "idx_promotions_code" ON "public"."promotions" USING "btree" ("code");



CREATE INDEX "idx_promotions_dates" ON "public"."promotions" USING "btree" ("start_date", "end_date");



CREATE INDEX "idx_promotions_is_active" ON "public"."promotions" USING "btree" ("is_active");



CREATE UNIQUE INDEX "idx_promotions_tenant_code" ON "public"."promotions" USING "btree" ("tenant_id", "code");



CREATE INDEX "idx_promotions_tenant_id" ON "public"."promotions" USING "btree" ("tenant_id");



CREATE INDEX "idx_rate_limits_window_start" ON "public"."rate_limits" USING "btree" ("window_start");



CREATE INDEX "idx_refresh_tokens_expires_at" ON "public"."refresh_tokens" USING "btree" ("expires_at");



CREATE INDEX "idx_refresh_tokens_revoked_at" ON "public"."refresh_tokens" USING "btree" ("revoked_at") WHERE ("revoked_at" IS NOT NULL);



CREATE INDEX "idx_refresh_tokens_token_hash" ON "public"."refresh_tokens" USING "btree" ("token_hash");



CREATE INDEX "idx_refresh_tokens_used_at" ON "public"."refresh_tokens" USING "btree" ("used_at") WHERE ("used_at" IS NOT NULL);



CREATE INDEX "idx_refresh_tokens_user_id" ON "public"."refresh_tokens" USING "btree" ("user_id");



CREATE UNIQUE INDEX "idx_roles_system_key" ON "public"."roles" USING "btree" ("key") WHERE ("tenant_id" IS NULL);



CREATE UNIQUE INDEX "idx_roles_tenant_key" ON "public"."roles" USING "btree" ("tenant_id", "key") WHERE ("tenant_id" IS NOT NULL);



CREATE INDEX "idx_shifts_cashier" ON "public"."shifts" USING "btree" ("cashier_user_id");



CREATE UNIQUE INDEX "idx_shifts_one_active_per_cashier_outlet" ON "public"."shifts" USING "btree" ("cashier_user_id", "outlet_id") WHERE ("status" = 'open'::"text");



CREATE INDEX "idx_shifts_status" ON "public"."shifts" USING "btree" ("status") WHERE ("status" = ANY (ARRAY['open'::"text", 'pending_approval'::"text"]));



CREATE INDEX "idx_shifts_tenant_outlet" ON "public"."shifts" USING "btree" ("tenant_id", "outlet_id");



CREATE INDEX "idx_stock_alerts_active" ON "public"."stock_alerts" USING "btree" ("outlet_id", "is_acknowledged", "created_at" DESC);



CREATE INDEX "idx_stock_alerts_created_at" ON "public"."stock_alerts" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_stock_alerts_is_acknowledged" ON "public"."stock_alerts" USING "btree" ("is_acknowledged");



CREATE INDEX "idx_stock_alerts_outlet_id" ON "public"."stock_alerts" USING "btree" ("outlet_id");



CREATE INDEX "idx_stock_alerts_product_id" ON "public"."stock_alerts" USING "btree" ("product_id");



CREATE INDEX "idx_stock_alerts_tenant_id" ON "public"."stock_alerts" USING "btree" ("tenant_id");



CREATE INDEX "idx_stock_movements_created" ON "public"."stock_movements" USING "btree" ("created_at" DESC);



CREATE INDEX "idx_stock_movements_outlet" ON "public"."stock_movements" USING "btree" ("outlet_id", "created_at" DESC);



CREATE INDEX "idx_stock_movements_product" ON "public"."stock_movements" USING "btree" ("product_id", "created_at" DESC);



CREATE INDEX "idx_stock_movements_tenant_id" ON "public"."stock_movements" USING "btree" ("tenant_id");



CREATE INDEX "idx_stock_movements_user" ON "public"."stock_movements" USING "btree" ("user_id");



CREATE INDEX "idx_ta_status" ON "public"."transaction_approvals" USING "btree" ("status") WHERE ("status" = 'pending'::"text");



CREATE INDEX "idx_ta_tenant_outlet" ON "public"."transaction_approvals" USING "btree" ("tenant_id", "outlet_id");



CREATE INDEX "idx_ta_transaction" ON "public"."transaction_approvals" USING "btree" ("transaction_id");



CREATE INDEX "idx_transaction_items_product_id" ON "public"."transaction_items" USING "btree" ("product_id");



CREATE INDEX "idx_transaction_items_tenant_id" ON "public"."transaction_items" USING "btree" ("tenant_id");



CREATE INDEX "idx_transaction_items_transaction_id" ON "public"."transaction_items" USING "btree" ("transaction_id");



CREATE INDEX "idx_transactions_cashier_id" ON "public"."transactions" USING "btree" ("cashier_id");



CREATE INDEX "idx_transactions_created_at" ON "public"."transactions" USING "btree" ("created_at");



CREATE INDEX "idx_transactions_device_id" ON "public"."transactions" USING "btree" ("device_id");



CREATE INDEX "idx_transactions_outlet_created" ON "public"."transactions" USING "btree" ("outlet_id", "created_at" DESC);



CREATE INDEX "idx_transactions_outlet_id" ON "public"."transactions" USING "btree" ("outlet_id");



CREATE INDEX "idx_transactions_shift_id" ON "public"."transactions" USING "btree" ("shift_id");



CREATE INDEX "idx_transactions_status" ON "public"."transactions" USING "btree" ("status");



CREATE INDEX "idx_transactions_status_created" ON "public"."transactions" USING "btree" ("status", "created_at" DESC);



CREATE INDEX "idx_transactions_tenant_id" ON "public"."transactions" USING "btree" ("tenant_id");



CREATE INDEX "idx_transactions_tenant_outlet" ON "public"."transactions" USING "btree" ("tenant_id", "outlet_id");



CREATE UNIQUE INDEX "idx_transactions_tenant_txn_id" ON "public"."transactions" USING "btree" ("tenant_id", "transaction_id");



CREATE INDEX "idx_transactions_transaction_id" ON "public"."transactions" USING "btree" ("transaction_id");



CREATE INDEX "idx_ura_outlet_id" ON "public"."user_role_assignments" USING "btree" ("outlet_id");



CREATE INDEX "idx_ura_tenant_id" ON "public"."user_role_assignments" USING "btree" ("tenant_id");



CREATE UNIQUE INDEX "idx_ura_unique_group_scope" ON "public"."user_role_assignments" USING "btree" ("user_id", "role_id", "scope_type", "outlet_group_id") WHERE ("scope_type" = 'OUTLET_GROUP'::"text");



CREATE UNIQUE INDEX "idx_ura_unique_outlet_scope" ON "public"."user_role_assignments" USING "btree" ("user_id", "role_id", "scope_type", "outlet_id") WHERE ("scope_type" = 'OUTLET'::"text");



CREATE UNIQUE INDEX "idx_ura_unique_tenant_scope" ON "public"."user_role_assignments" USING "btree" ("user_id", "role_id", "scope_type") WHERE ("scope_type" = 'TENANT'::"text");



CREATE INDEX "idx_ura_user_id" ON "public"."user_role_assignments" USING "btree" ("user_id");



CREATE INDEX "idx_users_email" ON "public"."users" USING "btree" ("email");



CREATE INDEX "idx_users_email_verify_token" ON "public"."users" USING "btree" ("email_verify_token") WHERE ("email_verify_token" IS NOT NULL);



CREATE INDEX "idx_users_is_suspended" ON "public"."users" USING "btree" ("is_suspended") WHERE ("is_suspended" = true);



CREATE INDEX "idx_users_outlet_id" ON "public"."users" USING "btree" ("outlet_id");



CREATE INDEX "idx_users_pin_code_hash" ON "public"."users" USING "btree" ("pin_code_hash") WHERE ("pin_code_hash" IS NOT NULL);



CREATE INDEX "idx_users_role" ON "public"."users" USING "btree" ("role");



CREATE INDEX "idx_users_tenant_id" ON "public"."users" USING "btree" ("tenant_id");



CREATE INDEX "idx_users_trial_active" ON "public"."users" USING "btree" ("is_trial", "trial_ends_at") WHERE ("is_trial" = true);



CREATE INDEX "loyalty_ledger_balance_idx" ON "public"."loyalty_ledger" USING "btree" ("program_id", "customer_id");



CREATE UNIQUE INDEX "loyalty_ledger_once_per_sale" ON "public"."loyalty_ledger" USING "btree" ("program_id", "transaction_id", "reason") WHERE (("transaction_id" IS NOT NULL) AND ("reason" = ANY (ARRAY['earn'::"text", 'reverse'::"text"])));



CREATE INDEX "mechanics_tenant_idx" ON "public"."mechanics" USING "btree" ("tenant_id", "is_active");



CREATE INDEX "member_vouchers_customer_idx" ON "public"."member_vouchers" USING "btree" ("customer_id", "status");



CREATE INDEX "offline_ops_tenant_created" ON "public"."offline_ops" USING "btree" ("tenant_id", "created_at" DESC);



CREATE UNIQUE INDEX "payment_methods_template_code_key" ON "public"."payment_methods" USING "btree" ("code") WHERE ("tenant_id" IS NULL);



CREATE UNIQUE INDEX "payment_methods_tenant_code_key" ON "public"."payment_methods" USING "btree" ("tenant_id", "code") WHERE ("tenant_id" IS NOT NULL);



CREATE UNIQUE INDEX "payment_requests_crypto_tx_hash_key" ON "public"."payment_requests" USING "btree" ("crypto_tx_hash") WHERE ("crypto_tx_hash" IS NOT NULL);



CREATE INDEX "payments_tenant_reference" ON "public"."payments" USING "btree" ("tenant_id", "reference_code") WHERE ("reference_code" IS NOT NULL);



CREATE UNIQUE INDEX "products_tenant_barcode_key" ON "public"."products" USING "btree" ("tenant_id", "barcode") WHERE (("barcode" IS NOT NULL) AND ("barcode" <> ''::"text"));



CREATE INDEX "promotion_usage_promotion" ON "public"."promotion_usage" USING "btree" ("promotion_id", "created_at" DESC);



CREATE INDEX "reconciliation_runs_tenant_run" ON "public"."reconciliation_runs" USING "btree" ("tenant_id", "run_at" DESC);



CREATE INDEX "service_order_items_product_idx" ON "public"."service_order_items" USING "btree" ("product_id");



CREATE UNIQUE INDEX "service_orders_one_open_per_vehicle" ON "public"."service_orders" USING "btree" ("vehicle_id") WHERE ("status" = 'open'::"text");



CREATE INDEX "service_orders_outlet_status_idx" ON "public"."service_orders" USING "btree" ("tenant_id", "outlet_id", "status", "opened_at" DESC);



CREATE INDEX "service_orders_vehicle_history_idx" ON "public"."service_orders" USING "btree" ("vehicle_id", "closed_at" DESC);



CREATE INDEX "service_reminders_visit_idx" ON "public"."service_reminders" USING "btree" ("tenant_id", "service_order_id");



CREATE UNIQUE INDEX "tenants_custom_domain_key" ON "public"."tenants" USING "btree" ("custom_domain") WHERE ("custom_domain" IS NOT NULL);



CREATE UNIQUE INDEX "transaction_approvals_one_pending" ON "public"."transaction_approvals" USING "btree" ("transaction_id") WHERE ("status" = 'pending'::"text");



CREATE UNIQUE INDEX "transaction_events_once_per_operation" ON "public"."transaction_events" USING "btree" ("tenant_id", "event_type", "operation_id") WHERE ("operation_id" IS NOT NULL);



CREATE INDEX "transaction_events_tenant_recorded" ON "public"."transaction_events" USING "btree" ("tenant_id", "recorded_at" DESC);



CREATE INDEX "transaction_exchanges_sale" ON "public"."transaction_exchanges" USING "btree" ("transaction_id");



CREATE INDEX "transaction_items_discounted_idx" ON "public"."transaction_items" USING "btree" ("tenant_id", "transaction_id") WHERE ("discount_reason" IS NOT NULL);



CREATE INDEX "transaction_refund_items_item" ON "public"."transaction_refund_items" USING "btree" ("transaction_item_id");



CREATE INDEX "transaction_refunds_shift" ON "public"."transaction_refunds" USING "btree" ("shift_id") WHERE ("shift_id" IS NOT NULL);



CREATE INDEX "transaction_refunds_tenant_created" ON "public"."transaction_refunds" USING "btree" ("tenant_id", "created_at");



CREATE INDEX "transaction_refunds_transaction" ON "public"."transaction_refunds" USING "btree" ("transaction_id");



CREATE INDEX "transactions_customer_idx" ON "public"."transactions" USING "btree" ("customer_id") WHERE ("customer_id" IS NOT NULL);



CREATE INDEX "transactions_manual_discount_idx" ON "public"."transactions" USING "btree" ("tenant_id", "created_at" DESC) WHERE ("manual_discount" > (0)::numeric);



CREATE INDEX "vehicles_customer_idx" ON "public"."vehicles" USING "btree" ("customer_id");



CREATE INDEX "whatsapp_outbox_due" ON "public"."whatsapp_outbox" USING "btree" ("next_attempt_at") WHERE ("status" = ANY (ARRAY['pending'::"text", 'sending'::"text"]));



CREATE INDEX "whatsapp_outbox_tenant" ON "public"."whatsapp_outbox" USING "btree" ("tenant_id", "created_at" DESC);



CREATE OR REPLACE TRIGGER "customers_updated_at" BEFORE UPDATE ON "public"."customers" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "loyalty_programs_updated_at" BEFORE UPDATE ON "public"."loyalty_programs" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "mechanics_updated_at" BEFORE UPDATE ON "public"."mechanics" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "password_reset_tokens_updated_at" BEFORE UPDATE ON "public"."password_reset_tokens" FOR EACH ROW EXECUTE FUNCTION "public"."update_password_reset_tokens_updated_at"();



CREATE OR REPLACE TRIGGER "payment_confirmations_same_tenant" BEFORE INSERT OR UPDATE ON "public"."payment_confirmations" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_parent"();



CREATE OR REPLACE TRIGGER "payments_guard" BEFORE DELETE OR UPDATE ON "public"."payments" FOR EACH ROW EXECUTE FUNCTION "public"."payments_guard"();



CREATE OR REPLACE TRIGGER "payments_same_tenant" BEFORE INSERT OR UPDATE OF "tenant_id", "transaction_id" ON "public"."payments" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_sale"();



CREATE OR REPLACE TRIGGER "promotion_usage_same_tenant" BEFORE INSERT OR UPDATE OF "tenant_id", "transaction_id" ON "public"."promotion_usage" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_sale"();



CREATE OR REPLACE TRIGGER "service_order_items_updated_at" BEFORE UPDATE ON "public"."service_order_items" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "service_orders_updated_at" BEFORE UPDATE ON "public"."service_orders" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "transaction_approvals_same_tenant" BEFORE INSERT OR UPDATE OF "tenant_id", "transaction_id" ON "public"."transaction_approvals" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_sale"();



CREATE OR REPLACE TRIGGER "transaction_events_no_change" BEFORE DELETE OR UPDATE ON "public"."transaction_events" FOR EACH ROW EXECUTE FUNCTION "public"."transaction_events_append_only"();



CREATE OR REPLACE TRIGGER "transaction_events_no_truncate" BEFORE TRUNCATE ON "public"."transaction_events" FOR EACH STATEMENT EXECUTE FUNCTION "public"."transaction_events_append_only"();



CREATE OR REPLACE TRIGGER "transaction_events_same_tenant" BEFORE INSERT OR UPDATE OF "tenant_id", "transaction_id" ON "public"."transaction_events" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_sale"();



CREATE CONSTRAINT TRIGGER "transaction_events_whatsapp" AFTER INSERT ON "public"."transaction_events" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."whatsapp_enqueue_from_ledger"();



CREATE OR REPLACE TRIGGER "transaction_exchanges_append_only" BEFORE DELETE OR UPDATE ON "public"."transaction_exchanges" FOR EACH ROW EXECUTE FUNCTION "public"."refunds_append_only"();



CREATE OR REPLACE TRIGGER "transaction_exchanges_links" BEFORE INSERT ON "public"."transaction_exchanges" FOR EACH ROW EXECUTE FUNCTION "public"."transaction_exchanges_links"();



CREATE OR REPLACE TRIGGER "transaction_exchanges_same_tenant" BEFORE INSERT ON "public"."transaction_exchanges" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_sale"();



CREATE OR REPLACE TRIGGER "transaction_items_guard" BEFORE DELETE OR UPDATE ON "public"."transaction_items" FOR EACH ROW EXECUTE FUNCTION "public"."transaction_items_guard"();



CREATE OR REPLACE TRIGGER "transaction_items_same_tenant" BEFORE INSERT OR UPDATE OF "tenant_id", "transaction_id" ON "public"."transaction_items" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_sale"();



CREATE OR REPLACE TRIGGER "transaction_refund_items_append_only" BEFORE DELETE OR UPDATE ON "public"."transaction_refund_items" FOR EACH ROW EXECUTE FUNCTION "public"."refunds_append_only"();



CREATE OR REPLACE TRIGGER "transaction_refund_items_same_tenant" BEFORE INSERT OR UPDATE ON "public"."transaction_refund_items" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_parent"();



CREATE OR REPLACE TRIGGER "transaction_refunds_append_only" BEFORE DELETE OR UPDATE ON "public"."transaction_refunds" FOR EACH ROW EXECUTE FUNCTION "public"."refunds_append_only"();



CREATE OR REPLACE TRIGGER "transaction_refunds_same_tenant" BEFORE INSERT OR UPDATE OF "tenant_id", "transaction_id" ON "public"."transaction_refunds" FOR EACH ROW EXECUTE FUNCTION "public"."same_tenant_as_sale"();



CREATE OR REPLACE TRIGGER "transactions_guard" BEFORE DELETE OR UPDATE ON "public"."transactions" FOR EACH ROW EXECUTE FUNCTION "public"."transactions_guard"();



CREATE OR REPLACE TRIGGER "trg_audit_logs_immutable" BEFORE DELETE OR UPDATE ON "public"."audit_logs" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_audit_log_mutation"();



CREATE OR REPLACE TRIGGER "trigger_expenses_updated_at" BEFORE UPDATE ON "public"."operational_expenses" FOR EACH ROW EXECUTE FUNCTION "public"."update_expenses_updated_at"();



CREATE OR REPLACE TRIGGER "update_transactions_updated_at" BEFORE UPDATE ON "public"."transactions" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



CREATE OR REPLACE TRIGGER "vehicles_updated_at" BEFORE UPDATE ON "public"."vehicles" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."audit_logs"
    ADD CONSTRAINT "audit_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."bank_accounts"
    ADD CONSTRAINT "bank_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."billing_history"
    ADD CONSTRAINT "billing_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."billing_history"
    ADD CONSTRAINT "billing_history_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."billing_history"
    ADD CONSTRAINT "billing_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."business_profiles"
    ADD CONSTRAINT "business_profiles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."business_profiles"
    ADD CONSTRAINT "business_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."cash_sessions"
    ADD CONSTRAINT "cash_sessions_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."cash_sessions"
    ADD CONSTRAINT "cash_sessions_opened_by_fkey" FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."cash_sessions"
    ADD CONSTRAINT "cash_sessions_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."cash_sessions"
    ADD CONSTRAINT "cash_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."contact_requests"
    ADD CONSTRAINT "contact_requests_handled_by_fkey" FOREIGN KEY ("handled_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."customers"
    ADD CONSTRAINT "customers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."customers"
    ADD CONSTRAINT "customers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."daily_sales"
    ADD CONSTRAINT "daily_sales_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."daily_sales"
    ADD CONSTRAINT "daily_sales_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."daily_sales"
    ADD CONSTRAINT "daily_sales_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."daily_stock"
    ADD CONSTRAINT "daily_stock_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."daily_stock"
    ADD CONSTRAINT "daily_stock_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."daily_stock"
    ADD CONSTRAINT "daily_stock_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."device_sync_status"
    ADD CONSTRAINT "device_sync_status_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."device_sync_status"
    ADD CONSTRAINT "device_sync_status_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."device_sync_status"
    ADD CONSTRAINT "device_sync_status_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."impersonation_sessions"
    ADD CONSTRAINT "impersonation_sessions_ended_by_fkey" FOREIGN KEY ("ended_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."impersonation_sessions"
    ADD CONSTRAINT "impersonation_sessions_impersonator_id_fkey" FOREIGN KEY ("impersonator_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."impersonation_sessions"
    ADD CONSTRAINT "impersonation_sessions_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."impersonation_sessions"
    ADD CONSTRAINT "impersonation_sessions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."loyalty_ledger"
    ADD CONSTRAINT "loyalty_ledger_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."loyalty_ledger"
    ADD CONSTRAINT "loyalty_ledger_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."loyalty_ledger"
    ADD CONSTRAINT "loyalty_ledger_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_programs"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."loyalty_ledger"
    ADD CONSTRAINT "loyalty_ledger_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."loyalty_ledger"
    ADD CONSTRAINT "loyalty_ledger_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."loyalty_ledger"
    ADD CONSTRAINT "loyalty_ledger_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "public"."member_vouchers"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."loyalty_programs"
    ADD CONSTRAINT "loyalty_programs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."mechanics"
    ADD CONSTRAINT "mechanics_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."member_vouchers"
    ADD CONSTRAINT "member_vouchers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."member_vouchers"
    ADD CONSTRAINT "member_vouchers_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."member_vouchers"
    ADD CONSTRAINT "member_vouchers_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "public"."loyalty_programs"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."member_vouchers"
    ADD CONSTRAINT "member_vouchers_redeemed_transaction_id_fkey" FOREIGN KEY ("redeemed_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."member_vouchers"
    ADD CONSTRAINT "member_vouchers_source_transaction_id_fkey" FOREIGN KEY ("source_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."member_vouchers"
    ADD CONSTRAINT "member_vouchers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."offline_ops"
    ADD CONSTRAINT "offline_ops_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."operational_expenses"
    ADD CONSTRAINT "operational_expenses_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."operational_expenses"
    ADD CONSTRAINT "operational_expenses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."operational_expenses"
    ADD CONSTRAINT "operational_expenses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."operational_expenses"
    ADD CONSTRAINT "operational_expenses_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."outlet_group_members"
    ADD CONSTRAINT "outlet_group_members_outlet_group_id_fkey" FOREIGN KEY ("outlet_group_id") REFERENCES "public"."outlet_groups"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."outlet_group_members"
    ADD CONSTRAINT "outlet_group_members_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."outlet_groups"
    ADD CONSTRAINT "outlet_groups_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."outlets"
    ADD CONSTRAINT "outlets_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."outlets"
    ADD CONSTRAINT "outlets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."owner_notice_reads"
    ADD CONSTRAINT "owner_notice_reads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."password_reset_tokens"
    ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."payment_confirmations"
    ADD CONSTRAINT "payment_confirmations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id");



ALTER TABLE ONLY "public"."payment_confirmations"
    ADD CONSTRAINT "payment_confirmations_performed_by_fkey" FOREIGN KEY ("performed_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."payment_confirmations"
    ADD CONSTRAINT "payment_confirmations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."payment_methods"
    ADD CONSTRAINT "payment_methods_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."payment_requests"
    ADD CONSTRAINT "payment_requests_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."payment_requests"
    ADD CONSTRAINT "payment_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."payment_requests"
    ADD CONSTRAINT "payment_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."payments"
    ADD CONSTRAINT "payments_confirmed_by_fkey" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."payments"
    ADD CONSTRAINT "payments_payment_method_id_fkey" FOREIGN KEY ("payment_method_id") REFERENCES "public"."payment_methods"("id");



ALTER TABLE ONLY "public"."payments"
    ADD CONSTRAINT "payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."payments"
    ADD CONSTRAINT "payments_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id");



ALTER TABLE ONLY "public"."platform_settings"
    ADD CONSTRAINT "platform_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."pos_devices"
    ADD CONSTRAINT "pos_devices_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."pos_devices"
    ADD CONSTRAINT "pos_devices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."product_code_counters"
    ADD CONSTRAINT "product_code_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."products"
    ADD CONSTRAINT "products_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."products"
    ADD CONSTRAINT "products_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."promotion_usage"
    ADD CONSTRAINT "promotion_usage_promotion_id_fkey" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id");



ALTER TABLE ONLY "public"."promotion_usage"
    ADD CONSTRAINT "promotion_usage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."promotion_usage"
    ADD CONSTRAINT "promotion_usage_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id");



ALTER TABLE ONLY "public"."promotion_usage"
    ADD CONSTRAINT "promotion_usage_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."promotions"
    ADD CONSTRAINT "promotions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."promotions"
    ADD CONSTRAINT "promotions_get_product_id_fkey" FOREIGN KEY ("get_product_id") REFERENCES "public"."products"("id");



ALTER TABLE ONLY "public"."promotions"
    ADD CONSTRAINT "promotions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."qris_config"
    ADD CONSTRAINT "qris_config_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."reconciliation_runs"
    ADD CONSTRAINT "reconciliation_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."refresh_tokens"
    ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."role_permissions"
    ADD CONSTRAINT "role_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."role_permissions"
    ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."roles"
    ADD CONSTRAINT "roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."service_order_items"
    ADD CONSTRAINT "service_order_items_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_order_items"
    ADD CONSTRAINT "service_order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."service_order_items"
    ADD CONSTRAINT "service_order_items_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "public"."service_orders"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_order_items"
    ADD CONSTRAINT "service_order_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_mechanic_id_fkey" FOREIGN KEY ("mechanic_id") REFERENCES "public"."mechanics"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_opened_by_fkey" FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_orders"
    ADD CONSTRAINT "service_orders_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."service_reminders"
    ADD CONSTRAINT "service_reminders_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."service_reminders"
    ADD CONSTRAINT "service_reminders_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "public"."service_orders"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_reminders"
    ADD CONSTRAINT "service_reminders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."service_reminders"
    ADD CONSTRAINT "service_reminders_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_cashier_user_id_fkey" FOREIGN KEY ("cashier_user_id") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "public"."pos_devices"("id");



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."shifts"
    ADD CONSTRAINT "shifts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."stock_alerts"
    ADD CONSTRAINT "stock_alerts_acknowledged_by_fkey" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."stock_alerts"
    ADD CONSTRAINT "stock_alerts_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."stock_alerts"
    ADD CONSTRAINT "stock_alerts_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id");



ALTER TABLE ONLY "public"."stock_alerts"
    ADD CONSTRAINT "stock_alerts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."stock_movements"
    ADD CONSTRAINT "stock_movements_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."stock_movements"
    ADD CONSTRAINT "stock_movements_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."stock_movements"
    ADD CONSTRAINT "stock_movements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."stock_movements"
    ADD CONSTRAINT "stock_movements_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."tenants"
    ADD CONSTRAINT "tenants_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transaction_approvals"
    ADD CONSTRAINT "transaction_approvals_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transaction_approvals"
    ADD CONSTRAINT "transaction_approvals_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."transaction_approvals"
    ADD CONSTRAINT "transaction_approvals_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transaction_approvals"
    ADD CONSTRAINT "transaction_approvals_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id");



ALTER TABLE ONLY "public"."transaction_approvals"
    ADD CONSTRAINT "transaction_approvals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."transaction_approvals"
    ADD CONSTRAINT "transaction_approvals_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id");



ALTER TABLE ONLY "public"."transaction_events"
    ADD CONSTRAINT "transaction_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transaction_events"
    ADD CONSTRAINT "transaction_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."transaction_events"
    ADD CONSTRAINT "transaction_events_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id");



ALTER TABLE ONLY "public"."transaction_exchanges"
    ADD CONSTRAINT "transaction_exchanges_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id");



ALTER TABLE ONLY "public"."transaction_items"
    ADD CONSTRAINT "transaction_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id");



ALTER TABLE ONLY "public"."transaction_items"
    ADD CONSTRAINT "transaction_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."transaction_items"
    ADD CONSTRAINT "transaction_items_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."transaction_refund_items"
    ADD CONSTRAINT "transaction_refund_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id");



ALTER TABLE ONLY "public"."transaction_refund_items"
    ADD CONSTRAINT "transaction_refund_items_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "public"."transaction_refunds"("id");



ALTER TABLE ONLY "public"."transaction_refund_items"
    ADD CONSTRAINT "transaction_refund_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."transaction_refund_items"
    ADD CONSTRAINT "transaction_refund_items_transaction_item_id_fkey" FOREIGN KEY ("transaction_item_id") REFERENCES "public"."transaction_items"("id");



ALTER TABLE ONLY "public"."transaction_refunds"
    ADD CONSTRAINT "transaction_refunds_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "public"."transaction_approvals"("id");



ALTER TABLE ONLY "public"."transaction_refunds"
    ADD CONSTRAINT "transaction_refunds_refunded_by_fkey" FOREIGN KEY ("refunded_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transaction_refunds"
    ADD CONSTRAINT "transaction_refunds_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transaction_refunds"
    ADD CONSTRAINT "transaction_refunds_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id");



ALTER TABLE ONLY "public"."transaction_refunds"
    ADD CONSTRAINT "transaction_refunds_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."transaction_refunds"
    ADD CONSTRAINT "transaction_refunds_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_cashier_id_fkey" FOREIGN KEY ("cashier_id") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "public"."pos_devices"("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_refunded_by_fkey" FOREIGN KEY ("refunded_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "public"."service_orders"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."transactions"
    ADD CONSTRAINT "transactions_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "public"."member_vouchers"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."user_role_assignments"
    ADD CONSTRAINT "user_role_assignments_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id");



ALTER TABLE ONLY "public"."user_role_assignments"
    ADD CONSTRAINT "user_role_assignments_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id");



ALTER TABLE ONLY "public"."user_role_assignments"
    ADD CONSTRAINT "user_role_assignments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."user_role_assignments"
    ADD CONSTRAINT "user_role_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id");



ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."users"
    ADD CONSTRAINT "users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."vehicles"
    ADD CONSTRAINT "vehicles_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."vehicles"
    ADD CONSTRAINT "vehicles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."wa_templates"
    ADD CONSTRAINT "wa_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");



ALTER TABLE ONLY "public"."whatsapp_outbox"
    ADD CONSTRAINT "whatsapp_outbox_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."whatsapp_outbox"
    ADD CONSTRAINT "whatsapp_outbox_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE CASCADE;



ALTER TABLE "public"."_migrations" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."audit_log_failures" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."audit_logs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "audit_logs_tenant_select" ON "public"."audit_logs" FOR SELECT TO "authenticated" USING (("tenant_id" IN ( SELECT "ura"."tenant_id"
   FROM (("public"."user_role_assignments" "ura"
     JOIN "public"."role_permissions" "rp" ON (("rp"."role_id" = "ura"."role_id")))
     JOIN "public"."permissions" "p" ON (("p"."id" = "rp"."permission_id")))
  WHERE (("ura"."user_id" = "auth"."uid"()) AND ("p"."key" = 'audit.view'::"text")))));



ALTER TABLE "public"."bank_accounts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "bank_accounts_deny_all" ON "public"."bank_accounts" USING (false);



ALTER TABLE "public"."billing_history" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "billing_history_select_scoped" ON "public"."billing_history" FOR SELECT TO "authenticated" USING ("public"."user_has_permission"("auth"."uid"(), "tenant_id", 'report.tenant.view'::"text"));



ALTER TABLE "public"."business_profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "business_profiles_select_scoped" ON "public"."business_profiles" FOR SELECT TO "authenticated" USING ((("user_id" = "auth"."uid"()) OR "public"."user_has_permission"("auth"."uid"(), "tenant_id", 'settings.manage'::"text")));



ALTER TABLE "public"."cash_sessions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "cash_sessions_select_scoped" ON "public"."cash_sessions" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."contact_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."customers" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "customers_tenant_isolation" ON "public"."customers" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."daily_sales" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "daily_sales_select_scoped" ON "public"."daily_sales" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."daily_stock" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "daily_stock_select_scoped" ON "public"."daily_stock" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."device_sync_status" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."impersonation_sessions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."loyalty_ledger" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "loyalty_ledger_tenant_isolation" ON "public"."loyalty_ledger" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."loyalty_programs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "loyalty_programs_tenant_isolation" ON "public"."loyalty_programs" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."mechanics" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "mechanics_tenant_isolation" ON "public"."mechanics" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."member_vouchers" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "member_vouchers_tenant_isolation" ON "public"."member_vouchers" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."offline_ops" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "offline_ops_tenant_isolation" ON "public"."offline_ops" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."operational_expenses" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "operational_expenses_insert_scoped" ON "public"."operational_expenses" FOR INSERT TO "authenticated" WITH CHECK (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



CREATE POLICY "operational_expenses_select_scoped" ON "public"."operational_expenses" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."outlet_group_members" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."outlet_groups" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."outlets" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "outlets_select_scoped" ON "public"."outlets" FOR SELECT TO "authenticated" USING (("public"."user_has_permission"("auth"."uid"(), "tenant_id", 'report.tenant.view'::"text") OR ("id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id")))));



ALTER TABLE "public"."owner_notice_reads" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."password_reset_tokens" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "password_reset_tokens_deny_all" ON "public"."password_reset_tokens" USING (false) WITH CHECK (false);



ALTER TABLE "public"."payment_confirmations" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "payment_confirmations_deny_all" ON "public"."payment_confirmations" USING (false);



ALTER TABLE "public"."payment_methods" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "payment_methods_deny_all" ON "public"."payment_methods" USING (false) WITH CHECK (false);



ALTER TABLE "public"."payment_requests" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."payments" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "payments_deny_all" ON "public"."payments" USING (false);



ALTER TABLE "public"."permissions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."platform_settings" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."pos_devices" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "pos_devices_select_scoped" ON "public"."pos_devices" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."product_code_counters" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "product_code_counters_tenant_isolation" ON "public"."product_code_counters" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."products" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "products_insert_scoped" ON "public"."products" FOR INSERT TO "authenticated" WITH CHECK ("public"."user_has_permission"("auth"."uid"(), "tenant_id", 'product.manage'::"text"));



CREATE POLICY "products_select_scoped" ON "public"."products" FOR SELECT TO "authenticated" USING (("tenant_id" IN ( SELECT "ura"."tenant_id"
   FROM "public"."user_role_assignments" "ura"
  WHERE ("ura"."user_id" = "auth"."uid"()))));



CREATE POLICY "products_update_scoped" ON "public"."products" FOR UPDATE TO "authenticated" USING ("public"."user_has_permission"("auth"."uid"(), "tenant_id", 'product.manage'::"text"));



ALTER TABLE "public"."promotion_usage" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."promotions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "promotions_select_scoped" ON "public"."promotions" FOR SELECT TO "authenticated" USING (("tenant_id" IN ( SELECT "ura"."tenant_id"
   FROM "public"."user_role_assignments" "ura"
  WHERE ("ura"."user_id" = "auth"."uid"()))));



ALTER TABLE "public"."qris_config" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "qris_config_deny_all" ON "public"."qris_config" USING (false);



ALTER TABLE "public"."rate_limits" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."reconciliation_runs" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."refresh_tokens" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "refresh_tokens_deny_all" ON "public"."refresh_tokens" USING (false) WITH CHECK (false);



ALTER TABLE "public"."role_permissions" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."roles" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."service_order_items" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "service_order_items_tenant_isolation" ON "public"."service_order_items" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."service_orders" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "service_orders_tenant_isolation" ON "public"."service_orders" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."service_reminders" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "service_reminders_tenant_isolation" ON "public"."service_reminders" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."shifts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "shifts_insert_scoped" ON "public"."shifts" FOR INSERT TO "authenticated" WITH CHECK (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



CREATE POLICY "shifts_select_scoped" ON "public"."shifts" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



CREATE POLICY "shifts_update_scoped" ON "public"."shifts" FOR UPDATE TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."stock_alerts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "stock_alerts_select_scoped" ON "public"."stock_alerts" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."stock_movements" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "stock_movements_insert_scoped" ON "public"."stock_movements" FOR INSERT TO "authenticated" WITH CHECK (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



CREATE POLICY "stock_movements_select_scoped" ON "public"."stock_movements" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."tenants" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "tenants_select_own" ON "public"."tenants" FOR SELECT TO "authenticated" USING (("owner_user_id" = "auth"."uid"()));



ALTER TABLE "public"."transaction_approvals" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "transaction_approvals_insert_scoped" ON "public"."transaction_approvals" FOR INSERT TO "authenticated" WITH CHECK (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



CREATE POLICY "transaction_approvals_select_scoped" ON "public"."transaction_approvals" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



CREATE POLICY "transaction_approvals_update_scoped" ON "public"."transaction_approvals" FOR UPDATE TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."transaction_events" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."transaction_exchanges" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."transaction_items" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "transaction_items_insert_scoped" ON "public"."transaction_items" FOR INSERT TO "authenticated" WITH CHECK (("transaction_id" IN ( SELECT "t"."id"
   FROM "public"."transactions" "t"
  WHERE ("t"."outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "t"."tenant_id"))))));



CREATE POLICY "transaction_items_select_scoped" ON "public"."transaction_items" FOR SELECT TO "authenticated" USING (("transaction_id" IN ( SELECT "t"."id"
   FROM "public"."transactions" "t"
  WHERE ("t"."outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "t"."tenant_id"))))));



ALTER TABLE "public"."transaction_refund_items" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."transaction_refunds" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."transactions" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "transactions_insert_scoped" ON "public"."transactions" FOR INSERT TO "authenticated" WITH CHECK (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



CREATE POLICY "transactions_select_scoped" ON "public"."transactions" FOR SELECT TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



CREATE POLICY "transactions_update_scoped" ON "public"."transactions" FOR UPDATE TO "authenticated" USING (("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))));



ALTER TABLE "public"."user_role_assignments" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "users_select_scoped" ON "public"."users" FOR SELECT TO "authenticated" USING (("public"."user_has_permission"("auth"."uid"(), "tenant_id", 'user.view'::"text") OR ("outlet_id" = ANY ("public"."get_user_outlet_ids"("auth"."uid"(), "tenant_id"))) OR ("id" = "auth"."uid"())));



ALTER TABLE "public"."vehicles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "vehicles_tenant_isolation" ON "public"."vehicles" TO "authenticated" USING (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid")) WITH CHECK (("tenant_id" = (("auth"."jwt"() ->> 'tenant_id'::"text"))::"uuid"));



ALTER TABLE "public"."wa_templates" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "wa_templates_deny_all" ON "public"."wa_templates" USING (false);



ALTER TABLE "public"."whatsapp_outbox" ENABLE ROW LEVEL SECURITY;


GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "public"."add_daily_sale"("p_tenant_id" "uuid", "p_product_id" "uuid", "p_outlet_id" "uuid", "p_sale_date" "date", "p_quantity" integer, "p_revenue" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."add_daily_sale"("p_tenant_id" "uuid", "p_product_id" "uuid", "p_outlet_id" "uuid", "p_sale_date" "date", "p_quantity" integer, "p_revenue" numeric) TO "service_role";



REVOKE ALL ON FUNCTION "public"."approve_shift"("p_shift_id" "uuid", "p_approver_id" "uuid", "p_manager_note" "text", "p_action" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."approve_shift"("p_shift_id" "uuid", "p_approver_id" "uuid", "p_manager_note" "text", "p_action" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."assign_missing_barcodes"("p_tenant_id" "uuid", "p_product_ids" "uuid"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assign_missing_barcodes"("p_tenant_id" "uuid", "p_product_ids" "uuid"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."check_rate_limit"("p_key" "text", "p_window_seconds" integer, "p_max_requests" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."check_rate_limit"("p_key" "text", "p_window_seconds" integer, "p_max_requests" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."claim_member_voucher"("p_tenant_id" "uuid", "p_customer_id" "uuid", "p_code" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."claim_member_voucher"("p_tenant_id" "uuid", "p_customer_id" "uuid", "p_code" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."claim_offline_op"("p_tenant_id" "uuid", "p_op_id" "uuid", "p_kind" "text", "p_user_id" "uuid", "p_device_id" "text", "p_occurred_at" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."claim_offline_op"("p_tenant_id" "uuid", "p_op_id" "uuid", "p_kind" "text", "p_user_id" "uuid", "p_device_id" "text", "p_occurred_at" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."cleanup_expired_refresh_tokens"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cleanup_expired_refresh_tokens"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."compute_expected_cash"("p_shift_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."compute_expected_cash"("p_shift_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."current_stock_levels"("p_tenant_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."current_stock_levels"("p_tenant_id" "uuid") TO "service_role";



GRANT ALL ON TABLE "public"."users" TO "anon";
GRANT ALL ON TABLE "public"."users" TO "authenticated";
GRANT ALL ON TABLE "public"."users" TO "service_role";



GRANT ALL ON FUNCTION "public"."effective_plan"("u" "public"."users") TO "anon";
GRANT ALL ON FUNCTION "public"."effective_plan"("u" "public"."users") TO "authenticated";
GRANT ALL ON FUNCTION "public"."effective_plan"("u" "public"."users") TO "service_role";



GRANT ALL ON FUNCTION "public"."get_daily_expense_summary"("p_outlet_id" "uuid", "p_date" "date") TO "anon";
GRANT ALL ON FUNCTION "public"."get_daily_expense_summary"("p_outlet_id" "uuid", "p_date" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_daily_expense_summary"("p_outlet_id" "uuid", "p_date" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_expense_summary"("p_outlet_ids" "uuid"[], "p_start_date" "date", "p_end_date" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_expense_summary"("p_outlet_ids" "uuid"[], "p_start_date" "date", "p_end_date" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_sales_summary"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_sales_summary"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_sales_trend"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_sales_trend"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_top_products"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone, "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_top_products"("p_outlet_ids" "uuid"[], "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone, "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."get_user_outlet_ids"("p_user_id" "uuid", "p_tenant_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."get_user_outlet_ids"("p_user_id" "uuid", "p_tenant_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."get_user_outlet_ids"("p_user_id" "uuid", "p_tenant_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."grant_plan"("p_user_id" "uuid", "p_plan" "text", "p_days" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."grant_plan"("p_user_id" "uuid", "p_plan" "text", "p_days" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."internal_ean13"("p_n" bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."internal_ean13"("p_n" bigint) TO "service_role";



REVOKE ALL ON FUNCTION "public"."ledger_append"("p_transaction_id" "uuid", "p_event_type" "text", "p_actor_id" "uuid", "p_occurred_at" timestamp with time zone, "p_operation_id" "text", "p_changes" "jsonb", "p_reason" "text", "p_metadata" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."ledger_append"("p_transaction_id" "uuid", "p_event_type" "text", "p_actor_id" "uuid", "p_occurred_at" timestamp with time zone, "p_operation_id" "text", "p_changes" "jsonb", "p_reason" "text", "p_metadata" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."ledger_snapshot"("p_transaction_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."ledger_snapshot"("p_transaction_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."link_voucher_to_sale"("p_voucher_id" "uuid", "p_transaction_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."link_voucher_to_sale"("p_voucher_id" "uuid", "p_transaction_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."loyalty_award_stamps"("p_transaction_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."loyalty_award_stamps"("p_transaction_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."loyalty_reverse_sale"("p_transaction_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."loyalty_reverse_sale"("p_transaction_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."next_product_codes"("p_tenant_id" "uuid", "p_kind" "text", "p_count" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."next_product_codes"("p_tenant_id" "uuid", "p_kind" "text", "p_count" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."owner_notices"("p_tenant_id" "uuid", "p_before" timestamp with time zone, "p_limit" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."owner_notices"("p_tenant_id" "uuid", "p_before" timestamp with time zone, "p_limit" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."owner_notices_unread"("p_tenant_id" "uuid", "p_user_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."owner_notices_unread"("p_tenant_id" "uuid", "p_user_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."payments_guard"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."payments_guard"() TO "service_role";



GRANT ALL ON FUNCTION "public"."plan_grace_period"() TO "anon";
GRANT ALL ON FUNCTION "public"."plan_grace_period"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."plan_grace_period"() TO "service_role";



GRANT ALL ON FUNCTION "public"."plan_period_ends_at"("u" "public"."users") TO "anon";
GRANT ALL ON FUNCTION "public"."plan_period_ends_at"("u" "public"."users") TO "authenticated";
GRANT ALL ON FUNCTION "public"."plan_period_ends_at"("u" "public"."users") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_after_payment"("p_transaction_id" "uuid", "p_actor_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_after_payment"("p_transaction_id" "uuid", "p_actor_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_apply_correction"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_action" "text", "p_reason" "text", "p_actor_id" "uuid", "p_amount" numeric, "p_lines" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_apply_correction"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_action" "text", "p_reason" "text", "p_actor_id" "uuid", "p_amount" numeric, "p_lines" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_apply_sale"("p_transaction_id" "uuid", "p_allow_short" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_apply_sale"("p_transaction_id" "uuid", "p_allow_short" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_cancel_note_checkouts"("p_tenant_id" "uuid", "p_service_order_id" "uuid", "p_except_number" "text", "p_only_payment" "uuid", "p_actor_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_cancel_note_checkouts"("p_tenant_id" "uuid", "p_service_order_id" "uuid", "p_except_number" "text", "p_only_payment" "uuid", "p_actor_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_checkout"("p_tx" "jsonb", "p_items" "jsonb", "p_payment" "jsonb", "p_note" "jsonb", "p_promo" "jsonb", "p_allow_short" boolean, "p_actor_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_checkout"("p_tx" "jsonb", "p_items" "jsonb", "p_payment" "jsonb", "p_note" "jsonb", "p_promo" "jsonb", "p_allow_short" boolean, "p_actor_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_checkout_replay"("p_transaction_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_checkout_replay"("p_transaction_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_confirm_payment"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_proof_url" "text", "p_notes" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_confirm_payment"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_proof_url" "text", "p_notes" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_confirm_qris"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_reference" "text", "p_notes" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_confirm_qris"("p_tenant_id" "uuid", "p_payment_id" "uuid", "p_actor_id" "uuid", "p_reference" "text", "p_notes" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_create_sale"("p_tx" "jsonb", "p_items" "jsonb", "p_allow_short" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_create_sale"("p_tx" "jsonb", "p_items" "jsonb", "p_allow_short" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_decide_approval"("p_tenant_id" "uuid", "p_approval_id" "uuid", "p_decided_by" "uuid", "p_approve" boolean, "p_note" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_decide_approval"("p_tenant_id" "uuid", "p_approval_id" "uuid", "p_decided_by" "uuid", "p_approve" boolean, "p_note" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_exchange_plan"("p_transaction_id" "uuid", "p_return_lines" "jsonb", "p_new_items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_exchange_plan"("p_transaction_id" "uuid", "p_return_lines" "jsonb", "p_new_items" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_exchange_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_number" "text", "p_plan" "jsonb", "p_payment_method" "text", "p_tendered" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_decided_by" "uuid", "p_approval_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_exchange_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_number" "text", "p_plan" "jsonb", "p_payment_method" "text", "p_tendered" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_decided_by" "uuid", "p_approval_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_finalize_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_amount_paid" numeric, "p_actor_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_finalize_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_amount_paid" numeric, "p_actor_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_refund_plan"("p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_refund_plan"("p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric) TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_refund_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_refunded_by" "uuid", "p_approval_id" "uuid", "p_cash_amount" numeric, "p_keep_loyalty" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_refund_sale"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_lines" "jsonb", "p_amount" numeric, "p_reason" "text", "p_requested_by" "uuid", "p_refunded_by" "uuid", "p_approval_id" "uuid", "p_cash_amount" numeric, "p_keep_loyalty" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_request_approval"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_action" "text", "p_reason" "text", "p_requested_by" "uuid", "p_amount" numeric, "p_lines" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_request_approval"("p_tenant_id" "uuid", "p_transaction_id" "uuid", "p_action" "text", "p_reason" "text", "p_requested_by" "uuid", "p_amount" numeric, "p_lines" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_reset_trial_tenant"("p_tenant_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_reset_trial_tenant"("p_tenant_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_reverse_loyalty"("p_transaction_id" "uuid", "p_actor_id" "uuid", "p_void" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_reverse_loyalty"("p_transaction_id" "uuid", "p_actor_id" "uuid", "p_void" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_void_allowed"("p_transaction_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_void_allowed"("p_transaction_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."pos_void_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_reason" "text", "p_voided_by" "uuid", "p_operation_id" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."pos_void_sale"("p_tenant_id" "uuid", "p_id" "uuid", "p_reason" "text", "p_voided_by" "uuid", "p_operation_id" "text") TO "service_role";



GRANT ALL ON FUNCTION "public"."prevent_audit_log_mutation"() TO "anon";
GRANT ALL ON FUNCTION "public"."prevent_audit_log_mutation"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."prevent_audit_log_mutation"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."promo_record_usage"("p_tenant_id" "uuid", "p_promotion_id" "uuid", "p_transaction_id" "uuid", "p_user_id" "uuid", "p_discount" numeric, "p_enforce_limit" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."promo_record_usage"("p_tenant_id" "uuid", "p_promotion_id" "uuid", "p_transaction_id" "uuid", "p_user_id" "uuid", "p_discount" numeric, "p_enforce_limit" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."reconcile_all"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconcile_all"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."reconcile_tenant"("p_tenant_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."reconcile_tenant"("p_tenant_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."refunds_append_only"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."refunds_append_only"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."release_member_voucher"("p_voucher_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."release_member_voucher"("p_voucher_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."same_tenant_as_parent"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."same_tenant_as_parent"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."same_tenant_as_sale"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."same_tenant_as_sale"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."shift_cash_refunds"("p_shift_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."shift_cash_refunds"("p_shift_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."shift_cash_sales"("p_shift_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."shift_cash_sales"("p_shift_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."stock_apply"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_day" "date", "p_in" integer, "p_out" integer, "p_returned" integer, "p_allow_short" boolean, "p_open_if_missing" boolean, "p_actor_id" "uuid", "p_reference_type" "text", "p_reference_id" "uuid", "p_note" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_apply"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_day" "date", "p_in" integer, "p_out" integer, "p_returned" integer, "p_allow_short" boolean, "p_open_if_missing" boolean, "p_actor_id" "uuid", "p_reference_type" "text", "p_reference_id" "uuid", "p_note" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."stock_record_movement"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_in" integer, "p_out" integer, "p_user_id" "uuid", "p_reference_type" "text", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_record_movement"("p_tenant_id" "uuid", "p_outlet_id" "uuid", "p_product_id" "uuid", "p_in" integer, "p_out" integer, "p_user_id" "uuid", "p_reference_type" "text", "p_reason" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."submit_shift"("p_shift_id" "uuid", "p_actual_cash" numeric, "p_cashier_note" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."submit_shift"("p_shift_id" "uuid", "p_actual_cash" numeric, "p_cashier_note" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."transaction_events_append_only"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."transaction_events_append_only"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."transaction_exchanges_links"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."transaction_exchanges_links"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."transaction_items_guard"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."transaction_items_guard"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."transactions_guard"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."transactions_guard"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_expenses_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_expenses_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_expenses_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_password_reset_tokens_updated_at"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_password_reset_tokens_updated_at"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_password_reset_tokens_updated_at"() TO "service_role";



GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "anon";
GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."user_has_permission"("p_user_id" "uuid", "p_tenant_id" "uuid", "p_permission_key" "text", "p_outlet_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."user_has_permission"("p_user_id" "uuid", "p_tenant_id" "uuid", "p_permission_key" "text", "p_outlet_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."user_has_permission"("p_user_id" "uuid", "p_tenant_id" "uuid", "p_permission_key" "text", "p_outlet_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."wa_normalize_number"("p_raw" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."wa_normalize_number"("p_raw" "text") TO "service_role";



GRANT ALL ON TABLE "public"."whatsapp_outbox" TO "service_role";



REVOKE ALL ON FUNCTION "public"."whatsapp_claim"("p_limit" integer, "p_tenant_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."whatsapp_claim"("p_limit" integer, "p_tenant_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."whatsapp_enqueue_from_ledger"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."whatsapp_enqueue_from_ledger"() TO "service_role";



GRANT ALL ON TABLE "public"."_migrations" TO "anon";
GRANT ALL ON TABLE "public"."_migrations" TO "authenticated";
GRANT ALL ON TABLE "public"."_migrations" TO "service_role";



GRANT ALL ON SEQUENCE "public"."_migrations_id_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."_migrations_id_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."_migrations_id_seq" TO "service_role";



GRANT ALL ON TABLE "public"."audit_log_failures" TO "service_role";



GRANT ALL ON TABLE "public"."audit_logs" TO "anon";
GRANT ALL ON TABLE "public"."audit_logs" TO "authenticated";
GRANT ALL ON TABLE "public"."audit_logs" TO "service_role";



GRANT ALL ON TABLE "public"."bank_accounts" TO "anon";
GRANT ALL ON TABLE "public"."bank_accounts" TO "authenticated";
GRANT ALL ON TABLE "public"."bank_accounts" TO "service_role";



GRANT ALL ON TABLE "public"."billing_history" TO "anon";
GRANT ALL ON TABLE "public"."billing_history" TO "authenticated";
GRANT ALL ON TABLE "public"."billing_history" TO "service_role";



GRANT ALL ON TABLE "public"."business_profiles" TO "anon";
GRANT ALL ON TABLE "public"."business_profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."business_profiles" TO "service_role";



GRANT ALL ON TABLE "public"."cash_sessions" TO "anon";
GRANT ALL ON TABLE "public"."cash_sessions" TO "authenticated";
GRANT ALL ON TABLE "public"."cash_sessions" TO "service_role";



GRANT ALL ON TABLE "public"."contact_requests" TO "service_role";



GRANT ALL ON TABLE "public"."customers" TO "anon";
GRANT ALL ON TABLE "public"."customers" TO "authenticated";
GRANT ALL ON TABLE "public"."customers" TO "service_role";



GRANT ALL ON TABLE "public"."daily_sales" TO "anon";
GRANT ALL ON TABLE "public"."daily_sales" TO "authenticated";
GRANT ALL ON TABLE "public"."daily_sales" TO "service_role";



GRANT ALL ON TABLE "public"."daily_stock" TO "anon";
GRANT ALL ON TABLE "public"."daily_stock" TO "authenticated";
GRANT ALL ON TABLE "public"."daily_stock" TO "service_role";



GRANT ALL ON TABLE "public"."device_sync_status" TO "service_role";



GRANT ALL ON TABLE "public"."impersonation_sessions" TO "service_role";



GRANT ALL ON TABLE "public"."loyalty_ledger" TO "anon";
GRANT ALL ON TABLE "public"."loyalty_ledger" TO "authenticated";
GRANT ALL ON TABLE "public"."loyalty_ledger" TO "service_role";



GRANT ALL ON TABLE "public"."loyalty_programs" TO "anon";
GRANT ALL ON TABLE "public"."loyalty_programs" TO "authenticated";
GRANT ALL ON TABLE "public"."loyalty_programs" TO "service_role";



GRANT ALL ON TABLE "public"."mechanics" TO "anon";
GRANT ALL ON TABLE "public"."mechanics" TO "authenticated";
GRANT ALL ON TABLE "public"."mechanics" TO "service_role";



GRANT ALL ON TABLE "public"."member_vouchers" TO "anon";
GRANT ALL ON TABLE "public"."member_vouchers" TO "authenticated";
GRANT ALL ON TABLE "public"."member_vouchers" TO "service_role";



GRANT ALL ON TABLE "public"."offline_ops" TO "anon";
GRANT ALL ON TABLE "public"."offline_ops" TO "authenticated";
GRANT ALL ON TABLE "public"."offline_ops" TO "service_role";



GRANT ALL ON TABLE "public"."operational_expenses" TO "anon";
GRANT ALL ON TABLE "public"."operational_expenses" TO "authenticated";
GRANT ALL ON TABLE "public"."operational_expenses" TO "service_role";



GRANT ALL ON TABLE "public"."outlet_group_members" TO "anon";
GRANT ALL ON TABLE "public"."outlet_group_members" TO "authenticated";
GRANT ALL ON TABLE "public"."outlet_group_members" TO "service_role";



GRANT ALL ON TABLE "public"."outlet_groups" TO "anon";
GRANT ALL ON TABLE "public"."outlet_groups" TO "authenticated";
GRANT ALL ON TABLE "public"."outlet_groups" TO "service_role";



GRANT ALL ON TABLE "public"."outlets" TO "anon";
GRANT ALL ON TABLE "public"."outlets" TO "authenticated";
GRANT ALL ON TABLE "public"."outlets" TO "service_role";



GRANT ALL ON TABLE "public"."owner_notice_reads" TO "service_role";



GRANT ALL ON TABLE "public"."password_reset_tokens" TO "anon";
GRANT ALL ON TABLE "public"."password_reset_tokens" TO "authenticated";
GRANT ALL ON TABLE "public"."password_reset_tokens" TO "service_role";



GRANT ALL ON TABLE "public"."payment_confirmations" TO "anon";
GRANT ALL ON TABLE "public"."payment_confirmations" TO "authenticated";
GRANT ALL ON TABLE "public"."payment_confirmations" TO "service_role";



GRANT ALL ON TABLE "public"."payment_methods" TO "anon";
GRANT ALL ON TABLE "public"."payment_methods" TO "authenticated";
GRANT ALL ON TABLE "public"."payment_methods" TO "service_role";



GRANT ALL ON TABLE "public"."payment_methods_public" TO "anon";
GRANT ALL ON TABLE "public"."payment_methods_public" TO "authenticated";
GRANT ALL ON TABLE "public"."payment_methods_public" TO "service_role";



GRANT ALL ON TABLE "public"."payment_requests" TO "anon";
GRANT ALL ON TABLE "public"."payment_requests" TO "authenticated";
GRANT ALL ON TABLE "public"."payment_requests" TO "service_role";



GRANT ALL ON TABLE "public"."payments" TO "anon";
GRANT ALL ON TABLE "public"."payments" TO "authenticated";
GRANT ALL ON TABLE "public"."payments" TO "service_role";



GRANT ALL ON TABLE "public"."permissions" TO "anon";
GRANT ALL ON TABLE "public"."permissions" TO "authenticated";
GRANT ALL ON TABLE "public"."permissions" TO "service_role";



GRANT ALL ON TABLE "public"."platform_settings" TO "anon";
GRANT ALL ON TABLE "public"."platform_settings" TO "authenticated";
GRANT ALL ON TABLE "public"."platform_settings" TO "service_role";



GRANT ALL ON TABLE "public"."pos_devices" TO "anon";
GRANT ALL ON TABLE "public"."pos_devices" TO "authenticated";
GRANT ALL ON TABLE "public"."pos_devices" TO "service_role";



GRANT ALL ON TABLE "public"."product_code_counters" TO "anon";
GRANT ALL ON TABLE "public"."product_code_counters" TO "authenticated";
GRANT ALL ON TABLE "public"."product_code_counters" TO "service_role";



GRANT ALL ON TABLE "public"."products" TO "anon";
GRANT ALL ON TABLE "public"."products" TO "authenticated";
GRANT ALL ON TABLE "public"."products" TO "service_role";



GRANT ALL ON TABLE "public"."promotion_usage" TO "service_role";



GRANT ALL ON TABLE "public"."promotions" TO "anon";
GRANT ALL ON TABLE "public"."promotions" TO "authenticated";
GRANT ALL ON TABLE "public"."promotions" TO "service_role";



GRANT ALL ON TABLE "public"."qris_config" TO "anon";
GRANT ALL ON TABLE "public"."qris_config" TO "authenticated";
GRANT ALL ON TABLE "public"."qris_config" TO "service_role";



GRANT ALL ON TABLE "public"."rate_limits" TO "service_role";



GRANT ALL ON TABLE "public"."reconciliation_runs" TO "service_role";



GRANT ALL ON TABLE "public"."refresh_tokens" TO "anon";
GRANT ALL ON TABLE "public"."refresh_tokens" TO "authenticated";
GRANT ALL ON TABLE "public"."refresh_tokens" TO "service_role";



GRANT ALL ON TABLE "public"."role_permissions" TO "anon";
GRANT ALL ON TABLE "public"."role_permissions" TO "authenticated";
GRANT ALL ON TABLE "public"."role_permissions" TO "service_role";



GRANT ALL ON TABLE "public"."roles" TO "anon";
GRANT ALL ON TABLE "public"."roles" TO "authenticated";
GRANT ALL ON TABLE "public"."roles" TO "service_role";



GRANT ALL ON SEQUENCE "public"."sales_transaction_seq" TO "anon";
GRANT ALL ON SEQUENCE "public"."sales_transaction_seq" TO "authenticated";
GRANT ALL ON SEQUENCE "public"."sales_transaction_seq" TO "service_role";



GRANT ALL ON TABLE "public"."service_order_items" TO "anon";
GRANT ALL ON TABLE "public"."service_order_items" TO "authenticated";
GRANT ALL ON TABLE "public"."service_order_items" TO "service_role";



GRANT ALL ON TABLE "public"."service_orders" TO "anon";
GRANT ALL ON TABLE "public"."service_orders" TO "authenticated";
GRANT ALL ON TABLE "public"."service_orders" TO "service_role";



GRANT ALL ON TABLE "public"."service_reminders" TO "anon";
GRANT ALL ON TABLE "public"."service_reminders" TO "authenticated";
GRANT ALL ON TABLE "public"."service_reminders" TO "service_role";



GRANT ALL ON TABLE "public"."shifts" TO "anon";
GRANT ALL ON TABLE "public"."shifts" TO "authenticated";
GRANT ALL ON TABLE "public"."shifts" TO "service_role";



GRANT ALL ON TABLE "public"."stock_alerts" TO "anon";
GRANT ALL ON TABLE "public"."stock_alerts" TO "authenticated";
GRANT ALL ON TABLE "public"."stock_alerts" TO "service_role";



GRANT ALL ON TABLE "public"."stock_movements" TO "anon";
GRANT ALL ON TABLE "public"."stock_movements" TO "authenticated";
GRANT ALL ON TABLE "public"."stock_movements" TO "service_role";



GRANT ALL ON TABLE "public"."tenants" TO "anon";
GRANT ALL ON TABLE "public"."tenants" TO "authenticated";
GRANT ALL ON TABLE "public"."tenants" TO "service_role";



GRANT ALL ON TABLE "public"."transaction_approvals" TO "anon";
GRANT ALL ON TABLE "public"."transaction_approvals" TO "authenticated";
GRANT ALL ON TABLE "public"."transaction_approvals" TO "service_role";



GRANT SELECT,INSERT,REFERENCES,TRIGGER,MAINTAIN ON TABLE "public"."transaction_events" TO "service_role";



GRANT ALL ON TABLE "public"."transaction_exchanges" TO "service_role";



GRANT ALL ON TABLE "public"."transaction_items" TO "anon";
GRANT ALL ON TABLE "public"."transaction_items" TO "authenticated";
GRANT ALL ON TABLE "public"."transaction_items" TO "service_role";



GRANT ALL ON TABLE "public"."transaction_refund_items" TO "service_role";



GRANT ALL ON TABLE "public"."transaction_refunds" TO "service_role";



GRANT ALL ON TABLE "public"."transactions" TO "anon";
GRANT ALL ON TABLE "public"."transactions" TO "authenticated";
GRANT ALL ON TABLE "public"."transactions" TO "service_role";



GRANT ALL ON TABLE "public"."user_role_assignments" TO "anon";
GRANT ALL ON TABLE "public"."user_role_assignments" TO "authenticated";
GRANT ALL ON TABLE "public"."user_role_assignments" TO "service_role";



GRANT ALL ON TABLE "public"."vehicles" TO "anon";
GRANT ALL ON TABLE "public"."vehicles" TO "authenticated";
GRANT ALL ON TABLE "public"."vehicles" TO "service_role";



GRANT ALL ON TABLE "public"."wa_templates" TO "anon";
GRANT ALL ON TABLE "public"."wa_templates" TO "authenticated";
GRANT ALL ON TABLE "public"."wa_templates" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";







