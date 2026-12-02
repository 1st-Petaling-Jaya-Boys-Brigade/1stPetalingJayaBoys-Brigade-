BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.bb_portal_push_sessions ADD COLUMN IF NOT EXISTS member_ic text;

CREATE OR REPLACE FUNCTION public.rpc_portal_task_brief_session(
  p_action text, p_actor_id text, p_token_hash text, p_task_id text DEFAULT NULL,
  p_parent_id bigint DEFAULT NULL, p_offset integer DEFAULT 0, p_limit integer DEFAULT 100,
  p_patch jsonb DEFAULT '{}'::jsonb, p_expected jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor_email text;
  signed_member text;
  blocked_text text;
  blocked_list jsonb;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN '{"code":"unauthenticated"}'::jsonb;
  END IF;
  SELECT lower(btrim(s.email)), s.member_ic INTO actor_email, signed_member
  FROM public.bb_portal_push_sessions s
  WHERE s.token_hash = p_token_hash AND s.expires_at > statement_timestamp()
  FOR SHARE;
  IF NOT FOUND OR coalesce(actor_email, '') = '' OR nullif(signed_member, '') IS NULL THEN
    RETURN '{"code":"unauthenticated"}'::jsonb;
  END IF;
  IF signed_member IS DISTINCT FROM p_actor_id THEN RETURN '{"code":"forbidden"}'::jsonb; END IF;

  SELECT to_jsonb(value) #>> '{}' INTO blocked_text
  FROM public.bb_config WHERE key = 'bb_blocked_emails';
  IF blocked_text IS NOT NULL THEN
    IF NOT pg_input_is_valid(blocked_text, 'jsonb') THEN RETURN '{"code":"unauthenticated"}'::jsonb; END IF;
    blocked_list := blocked_text::jsonb;
    IF jsonb_typeof(blocked_list) <> 'array' THEN RETURN '{"code":"unauthenticated"}'::jsonb; END IF;
    IF EXISTS (
      SELECT FROM jsonb_array_elements(blocked_list) entry(value)
      WHERE lower(btrim(CASE WHEN jsonb_typeof(entry.value) = 'object' THEN entry.value->>'email'
        ELSE entry.value #>> '{}' END)) = actor_email
    ) THEN RETURN '{"code":"unauthenticated"}'::jsonb; END IF;
  END IF;

  IF p_action = 'task_actor' THEN
    PERFORM 1 FROM public.bb_members m WHERE m.ic = signed_member
      AND lower(btrim(coalesce(nullif(m.email, ''), split_part(m.ic, '__', 1)))) = actor_email
      AND lower(m.ic) NOT LIKE 'archived\_%'
      AND lower(btrim(coalesce(m.rank, ''))) <> 'deleted'
      AND lower(btrim(coalesce(m.department, ''))) NOT IN ('deleted', 'archived_deleted')
    FOR SHARE;
    IF NOT FOUND THEN RETURN '{"code":"forbidden"}'::jsonb; END IF;
    RETURN '{}'::jsonb;
  END IF;
  RETURN public.rpc_portal_task_brief(
    p_action, p_actor_id, actor_email, p_task_id, p_parent_id, p_offset, p_limit, p_patch, p_expected
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_portal_task_brief_session(text, text, text, text, bigint, integer, integer, jsonb, jsonb)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_portal_task_brief_session(text, text, text, text, bigint, integer, integer, jsonb, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
