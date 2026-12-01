BEGIN;

-- Keep unpublished definitions outside the member-visible form catalog.
CREATE TABLE public.bb_builtin_form_drafts (
  id text PRIMARY KEY,
  definition jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.bb_builtin_form_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bb_builtin_form_drafts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_admin_builtin_form_draft(
  p_token text,
  p_operation text,
  p_form_id text DEFAULT NULL,
  p_revision bigint DEFAULT NULL,
  p_definition jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_session jsonb := public.rpc_verify_admin_session(p_token)::jsonb;
  v_draft public.bb_builtin_form_drafts%ROWTYPE;
  v_catalog jsonb;
  v_published jsonb;
  v_definition jsonb;
BEGIN
  IF NOT coalesce((v_session->>'valid')::boolean AND
      (v_session->>'scope' = 'super_admin' OR (v_session->'permissions' ? 'orders')), false) THEN
    RAISE EXCEPTION 'Forms administration session required' USING ERRCODE = '42501';
  END IF;

  IF p_operation = 'list' THEN
    RETURN (
      SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.updated_at DESC), '[]'::jsonb)
      FROM public.bb_builtin_form_drafts d
    );
  END IF;

  IF p_form_id IS NULL OR p_form_id !~ '^[a-zA-Z0-9_-]{1,100}$' THEN
    RAISE EXCEPTION 'Invalid form ID' USING ERRCODE = '22023';
  END IF;

  IF p_operation = 'save' THEN
    IF NOT coalesce(jsonb_typeof(p_definition) = 'object'
      AND p_definition->>'id' = p_form_id
      AND p_definition->>'type' = 'builtin'
      AND jsonb_typeof(p_definition->'items') = 'array'
      AND octet_length(p_definition::text) <= 262144, false) THEN
      RAISE EXCEPTION 'Invalid or oversized form draft' USING ERRCODE = '22023';
    END IF;

    IF p_revision IS NULL THEN
      INSERT INTO public.bb_builtin_form_drafts (id, definition)
      VALUES (p_form_id, p_definition)
      ON CONFLICT (id) DO NOTHING
      RETURNING * INTO v_draft;
    ELSE
      UPDATE public.bb_builtin_form_drafts
      SET definition = p_definition, revision = revision + 1, updated_at = now()
      WHERE id = p_form_id AND revision = p_revision
      RETURNING * INTO v_draft;
    END IF;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Form draft has changed' USING ERRCODE = '40001';
    END IF;
    RETURN to_jsonb(v_draft);
  END IF;

  SELECT * INTO v_draft
  FROM public.bb_builtin_form_drafts WHERE id = p_form_id FOR UPDATE;

  IF NOT FOUND OR p_revision IS DISTINCT FROM v_draft.revision THEN
    RAISE EXCEPTION 'Form draft has changed' USING ERRCODE = '40001';
  END IF;

  IF p_operation = 'discard' THEN
    DELETE FROM public.bb_builtin_form_drafts WHERE id = p_form_id;
    RETURN jsonb_build_object('discarded', true);
  END IF;

  IF p_operation <> 'publish' OR p_operation IS NULL THEN
    RAISE EXCEPTION 'Invalid form draft operation' USING ERRCODE = '22023';
  END IF;

  IF coalesce(btrim(v_draft.definition->>'name'), '') = '' OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_draft.definition->'items') AS item
    WHERE coalesce(item->>'kind', 'question') = 'question'
    GROUP BY lower(btrim(coalesce(item->>'title', item->>'label', '')))
    HAVING lower(btrim(coalesce(item->>'title', item->>'label', ''))) = '' OR count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Form title and unique question labels are required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.bb_config (key, value) VALUES ('bb_custom_forms', '[]') ON CONFLICT (key) DO NOTHING;
  SELECT value::jsonb INTO v_catalog FROM public.bb_config WHERE key = 'bb_custom_forms' FOR UPDATE;
  SELECT item INTO v_published FROM jsonb_array_elements(v_catalog) AS item WHERE item->>'id' = p_form_id;
  IF v_published IS NOT NULL AND v_published->>'type' IS DISTINCT FROM 'builtin' THEN
    RAISE EXCEPTION 'Form ID belongs to a different form' USING ERRCODE = '22023';
  END IF;

  v_definition := v_draft.definition - 'published_at';
  IF v_published IS NULL THEN
    v_definition := v_definition || jsonb_build_object('published_at', now());
    v_catalog := v_catalog || jsonb_build_array(v_definition);
  ELSE
    IF v_published ? 'published_at' THEN
      v_definition := v_definition || jsonb_build_object('published_at', v_published->'published_at');
    END IF;
    SELECT jsonb_agg(CASE WHEN item->>'id' = p_form_id THEN v_definition ELSE item END ORDER BY position)
      INTO v_catalog FROM jsonb_array_elements(v_catalog) WITH ORDINALITY AS entries(item, position);
  END IF;

  UPDATE public.bb_config SET value = v_catalog::text, updated_at = clock_timestamp() WHERE key = 'bb_custom_forms';
  DELETE FROM public.bb_builtin_form_drafts WHERE id = p_form_id;
  RETURN jsonb_build_object('form', v_definition, 'first_publication', v_published IS NULL);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.rpc_admin_builtin_form_draft(text, text, text, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_admin_builtin_form_draft(text, text, text, bigint, jsonb) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
