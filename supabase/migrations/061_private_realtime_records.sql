BEGIN;

CREATE SCHEMA bb_order_security;
GRANT USAGE ON SCHEMA bb_order_security TO anon, authenticated;

-- PostgREST users share the anon role. Only a verified portal session grants row access.
CREATE FUNCTION bb_order_security.request_access()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  headers jsonb := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  member_token text := headers->>'x-portal-member-token';
  admin_token text := headers->>'x-portal-admin-token';
  member_id text;
  admin_session jsonb;
BEGIN
  IF member_token ~ '^[0-9a-f]{64}$' THEN
    SELECT m.ic INTO member_id
    FROM public.bb_portal_push_sessions s
    JOIN public.bb_members m ON m.ic = s.member_ic
      AND lower(btrim(coalesce(nullif(m.email, ''), m.ic))) = lower(btrim(s.email))
    WHERE s.token_hash = encode(sha256(convert_to(member_token, 'UTF8')), 'hex')
      AND s.expires_at > statement_timestamp()
      AND public.bb_account_email_is_unblocked(s.email)
      AND lower(btrim(coalesce(m.department, ''))) NOT IN ('deleted', 'archived_deleted')
      AND left(lower(m.ic), 9) <> 'archived_';
  END IF;
  IF admin_token ~ '^[0-9a-f]{64}$' THEN
    admin_session := public.rpc_verify_admin_session(admin_token)::jsonb;
  END IF;
  IF NOT coalesce((admin_session->>'valid')::boolean, false) THEN
    admin_session := '{}'::jsonb;
  END IF;
  RETURN jsonb_build_object('member', member_id,
    'forms', coalesce(admin_session->>'scope' = 'super_admin' OR admin_session->'permissions' ? 'orders', false),
    'uniform', coalesce(admin_session->>'scope' = 'super_admin' OR admin_session->'permissions' ? 'uniform', false));
END;
$$;

CREATE FUNCTION bb_order_security.is_form(order_ref text, contents text, payment_method text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $$
DECLARE
  answer_data jsonb;
BEGIN
  IF order_ref LIKE 'FORM-%' OR payment_method = 'form_submission' THEN RETURN true; END IF;
  answer_data := contents::jsonb;
  IF jsonb_typeof(answer_data) = 'string' THEN
    answer_data := (answer_data #>> '{}')::jsonb;
  END IF;
  RETURN coalesce(jsonb_typeof(answer_data) = 'object' AND answer_data ?| ARRAY['form_id', 'form_name', 'answers'], false);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION bb_order_security.request_access(), bb_order_security.is_form(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bb_order_security.request_access(), bb_order_security.is_form(text, text, text) TO anon, authenticated;

ALTER TABLE public.bb_orders ENABLE ROW LEVEL SECURITY;
-- Restrictive policies also constrain legacy permissive policies on existing installations.
CREATE POLICY bb_orders_verified_read ON public.bb_orders AS RESTRICTIVE FOR SELECT TO anon, authenticated
USING (
  ic = (SELECT bb_order_security.request_access()->>'member')
  OR CASE WHEN bb_order_security.is_form(order_number, items::text, to_jsonb(bb_orders)->>'payment_method') THEN
    (SELECT (bb_order_security.request_access()->>'forms')::boolean)
  ELSE (SELECT (bb_order_security.request_access()->>'uniform')::boolean) END
);

CREATE POLICY bb_orders_verified_submit ON public.bb_orders AS RESTRICTIVE FOR INSERT TO anon, authenticated
WITH CHECK (
  ic = (SELECT bb_order_security.request_access()->>'member')
  AND CASE WHEN bb_order_security.is_form(order_number, items::text, to_jsonb(bb_orders)->>'payment_method')
    THEN order_number LIKE 'FORM-%' AND status = 'submitted' AND NOT has_payment_proof
    ELSE status = 'pending' END
);

-- The browser only changes order status. Other updates remain service-only.
REVOKE UPDATE ON TABLE public.bb_orders FROM PUBLIC, anon, authenticated;
GRANT UPDATE (status) ON TABLE public.bb_orders TO anon, authenticated;
CREATE POLICY bb_orders_verified_status ON public.bb_orders AS RESTRICTIVE FOR UPDATE TO anon, authenticated
USING (
  NOT bb_order_security.is_form(order_number, items::text, to_jsonb(bb_orders)->>'payment_method')
  AND ((SELECT (bb_order_security.request_access()->>'uniform')::boolean)
    OR (ic = (SELECT bb_order_security.request_access()->>'member') AND status = 'pending'))
)
WITH CHECK (
  NOT bb_order_security.is_form(order_number, items::text, to_jsonb(bb_orders)->>'payment_method')
  AND status IN ('pending', 'processing', 'ready', 'completed', 'cancelled')
  AND ((SELECT (bb_order_security.request_access()->>'uniform')::boolean)
    OR (ic = (SELECT bb_order_security.request_access()->>'member') AND status = 'cancelled'))
);

CREATE POLICY bb_orders_verified_delete ON public.bb_orders AS RESTRICTIVE FOR DELETE TO anon, authenticated
USING (CASE WHEN bb_order_security.is_form(order_number, items::text, to_jsonb(bb_orders)->>'payment_method') THEN
  (SELECT (bb_order_security.request_access()->>'forms')::boolean)
ELSE (SELECT (bb_order_security.request_access()->>'uniform')::boolean) END);

CREATE POLICY bb_config_private_response_archive ON public.bb_config AS RESTRICTIVE FOR ALL TO anon, authenticated
USING (left(key, length('bb_form_responses')) <> 'bb_form_responses')
WITH CHECK (left(key, length('bb_form_responses')) <> 'bb_form_responses');

-- Receipt and signature URLs are issued only by the verified server handlers.
UPDATE storage.buckets SET public = false WHERE id IN ('receipts', 'uniform-payment-proofs', 'form-signatures');
CREATE POLICY bb_order_files_server_only ON storage.objects AS RESTRICTIVE FOR ALL TO anon, authenticated
USING (bucket_id NOT IN ('receipts', 'uniform-payment-proofs', 'form-signatures'))
WITH CHECK (bucket_id NOT IN ('receipts', 'uniform-payment-proofs', 'form-signatures'));

-- Raw order records do not belong in the Realtime publication.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_publication_rel r JOIN pg_publication p ON p.oid = r.prpubid
    WHERE p.pubname = 'supabase_realtime' AND r.prrelid = 'public.bb_orders'::regclass) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.bb_orders;
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
