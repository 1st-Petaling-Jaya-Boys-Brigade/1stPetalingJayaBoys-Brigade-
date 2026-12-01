BEGIN;

-- A submission and a deletion must agree on the same published form catalog.
CREATE FUNCTION public.bb_check_form_response_is_published()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_form_id text;
  v_catalog jsonb;
BEGIN
  IF NEW.items IS JSON OBJECT THEN
    v_form_id := nullif(NEW.items::jsonb->>'form_id', '');
  END IF;
  IF v_form_id IS NULL THEN
    RAISE EXCEPTION 'The response is missing its form ID' USING ERRCODE = '23514';
  END IF;

  SELECT value::jsonb INTO v_catalog FROM public.bb_config
    WHERE key = 'bb_custom_forms' FOR SHARE;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_catalog) AS f
    WHERE f->>'id' = v_form_id AND f->>'type' = 'builtin'
      AND f->>'status' IS DISTINCT FROM 'paused'
      AND f->>'active' IS DISTINCT FROM 'false'
  ) THEN
    RAISE EXCEPTION 'This form is no longer available' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.bb_check_form_response_is_published() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER bb_check_form_response_is_published
BEFORE INSERT ON public.bb_orders FOR EACH ROW
WHEN (NEW.order_number LIKE 'FORM-%')
EXECUTE FUNCTION public.bb_check_form_response_is_published();

CREATE FUNCTION public.rpc_admin_delete_form(p_token text, p_form_id text, p_draft_revision bigint DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_session jsonb := public.rpc_verify_admin_session(p_token)::jsonb;
  v_draft_revision bigint;
  v_catalog jsonb;
  v_responses integer;
BEGIN
  IF NOT coalesce((v_session->>'valid')::boolean AND
      (v_session->>'scope' = 'super_admin' OR (v_session->'permissions' ? 'orders')), false) THEN
    RAISE EXCEPTION 'Forms administration session required' USING ERRCODE = '42501';
  END IF;
  IF p_form_id IS NULL OR p_form_id !~ '^[a-zA-Z0-9_-]{1,100}$' THEN
    RAISE EXCEPTION 'Invalid form ID' USING ERRCODE = '22023';
  END IF;

  -- Use the same lock order as publishing a draft.
  SELECT revision INTO v_draft_revision FROM public.bb_builtin_form_drafts
    WHERE id = p_form_id FOR UPDATE;
  IF v_draft_revision IS DISTINCT FROM p_draft_revision THEN
    RAISE EXCEPTION 'Form draft has changed' USING ERRCODE = '40001';
  END IF;

  SELECT value::jsonb INTO v_catalog FROM public.bb_config WHERE key = 'bb_custom_forms' FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_catalog) AS f WHERE f->>'id' = p_form_id) THEN
    RAISE EXCEPTION 'The published form no longer exists' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(jsonb_agg(form ORDER BY position), '[]'::jsonb) INTO v_catalog
    FROM jsonb_array_elements(v_catalog) WITH ORDINALITY AS entry(form, position)
    WHERE form->>'id' IS DISTINCT FROM p_form_id;
  UPDATE public.bb_config SET value = v_catalog::text, updated_at = clock_timestamp() WHERE key = 'bb_custom_forms';
  DELETE FROM public.bb_builtin_form_drafts WHERE id = p_form_id;

  -- Use the stored form ID, with the legacy notes field as a fallback. Form
  -- names can be reused and cannot safely identify a response on their own.
  DELETE FROM public.bb_orders o
  WHERE o.order_number LIKE 'FORM-%' AND NOT o.has_payment_proof
    AND coalesce(nullif(CASE WHEN o.items IS JSON OBJECT THEN o.items::jsonb->>'form_id' END, ''), o.notes) = p_form_id;
  GET DIAGNOSTICS v_responses = ROW_COUNT;

  RETURN jsonb_build_object('forms', v_catalog, 'responses_deleted', v_responses);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.rpc_admin_delete_form(text, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_admin_delete_form(text, text, bigint) TO anon, authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
