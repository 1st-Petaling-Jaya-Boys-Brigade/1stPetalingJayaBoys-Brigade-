-- Stage verified callers before retiring direct account and block-list writes.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.bb_portal_push_sessions ADD COLUMN IF NOT EXISTS member_ic text;

CREATE OR REPLACE FUNCTION public.rpc_admin_update_block_list(
  p_token text, p_action text, p_email text, p_reason text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  admin_session json;
  email text := lower(btrim(p_email));
  reason text := coalesce(nullif(btrim(p_reason), ''), 'Account restricted by administrator');
  entries jsonb;
  existing jsonb;
  audit_action text;
BEGIN
  PERFORM public.bb_require_admin_members(p_token);
  IF p_action IS NULL OR p_action NOT IN ('block', 'unblock', 'update_reason')
    OR email IS NULL OR length(email) > 254 OR email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR length(reason) > 1000 THEN
    RAISE EXCEPTION 'Invalid block-list update' USING ERRCODE = '22023';
  END IF;

  -- Follow the same lock order as administrator role grants and deactivation.
  LOCK TABLE public.bb_members IN SHARE ROW EXCLUSIVE MODE;
  PERFORM pg_advisory_xact_lock(hashtext('bb_admin_roles'));
  PERFORM public.bb_require_admin_members(p_token);
  admin_session := public.rpc_verify_admin_session(p_token);
  IF p_action = 'block' AND (email = admin_session->>'officer_email'
    OR coalesce((public.rpc_get_user_role(email)->>'is_super_admin')::boolean, false)) THEN
    RETURN jsonb_build_object('saved', false, 'code', 'protected_account');
  END IF;

  INSERT INTO public.bb_config (key, value, updated_at)
  VALUES ('bb_blocked_emails', '[]', now()) ON CONFLICT (key) DO NOTHING;
  SELECT value::jsonb INTO entries FROM public.bb_config WHERE key = 'bb_blocked_emails' FOR UPDATE;
  IF jsonb_typeof(entries) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid block list' USING ERRCODE = '22023';
  END IF;
  SELECT entry INTO existing FROM jsonb_array_elements(entries) AS items(entry)
  WHERE lower(btrim(coalesce(entry->>'email', entry #>> '{}'))) = email LIMIT 1;

  IF p_action = 'block' THEN
    IF existing IS NOT NULL THEN RETURN jsonb_build_object('saved', false, 'code', 'already_blocked'); END IF;
    entries := entries || jsonb_build_array(jsonb_build_object('email', email, 'date', current_date,
      'reason', reason, 'blocked_by', admin_session->>'officer_email'));
    audit_action := 'admin.block_email';
  ELSIF p_action = 'unblock' THEN
    IF existing IS NULL THEN RETURN jsonb_build_object('saved', true, 'entries', entries); END IF;
    SELECT coalesce(jsonb_agg(entry ORDER BY position), '[]'::jsonb) INTO entries
    FROM jsonb_array_elements(entries) WITH ORDINALITY AS items(entry, position)
    WHERE lower(btrim(coalesce(entry->>'email', entry #>> '{}'))) IS DISTINCT FROM email;
    audit_action := 'admin.unblock_email';
  ELSE
    IF existing IS NULL THEN RETURN jsonb_build_object('saved', false, 'code', 'not_blocked'); END IF;
    SELECT jsonb_agg(CASE WHEN lower(btrim(coalesce(entry->>'email', entry #>> '{}'))) = email THEN
      CASE WHEN jsonb_typeof(entry) = 'object' THEN entry || jsonb_build_object('reason', reason)
      ELSE jsonb_build_object('email', email, 'date', current_date, 'reason', reason, 'blocked_by', 'Admin') END
      ELSE entry END ORDER BY position) INTO entries
    FROM jsonb_array_elements(entries) WITH ORDINALITY AS items(entry, position);
    audit_action := 'admin.update_block_reason';
  END IF;

  IF NOT public.rpc_append_admin_config_audit(p_token, jsonb_build_object(
    'action', audit_action, 'target_type', 'account', 'target_id', email,
    'details', CASE WHEN p_action = 'unblock' THEN '{}'::jsonb ELSE jsonb_build_object('reason', reason) END
  )) THEN
    RAISE EXCEPTION 'Could not write block-list audit';
  END IF;
  UPDATE public.bb_config SET value = entries::text, updated_at = now() WHERE key = 'bb_blocked_emails';
  RETURN jsonb_build_object('saved', true, 'entries', entries);
END;
$$;

CREATE OR REPLACE FUNCTION public.bb_account_email_is_unblocked(p_email text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
  entries text;
BEGIN
  IF coalesce(p_email, '') = '' THEN RETURN false; END IF;
  SELECT value INTO entries FROM public.bb_config WHERE key = 'bb_blocked_emails';
  IF NOT FOUND THEN RETURN true; END IF;
  IF entries IS NULL OR NOT pg_input_is_valid(entries, 'jsonb') THEN RETURN false; END IF;
  IF jsonb_typeof(entries::jsonb) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  RETURN NOT EXISTS (SELECT FROM jsonb_array_elements(entries::jsonb) AS items(entry)
    WHERE lower(btrim(coalesce(entry->>'email', entry #>> '{}'))) = p_email);
END;
$$;

CREATE OR REPLACE FUNCTION public.bb_account_pbkdf2(p_password text, p_salt text)
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog, extensions, public, pg_temp
AS $$
DECLARE
  password_bytes bytea := convert_to(p_password, 'UTF8');
  round bytea := hmac(decode(p_salt || '00000001', 'hex'), password_bytes, 'sha256');
  derived bit(256) := ('x' || encode(round, 'hex'))::bit(256);
BEGIN
  FOR i IN 2..100000 LOOP
    round := hmac(round, password_bytes, 'sha256');
    derived := derived # ('x' || encode(round, 'hex'))::bit(256);
  END LOOP;
  RETURN (SELECT string_agg(lpad(to_hex(substring(derived FROM byte_index * 8 + 1 FOR 8)::integer), 2, '0'),
    '' ORDER BY byte_index) FROM generate_series(0, 31) AS bytes(byte_index));
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_change_member_password(
  p_member_id text, p_current_password text, p_new_password text, p_upgrade_only boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, extensions, public, pg_temp
AS $$
DECLARE
  account_email text;
  stored text;
  salt text;
  new_digest text;
  attempt_key text;
  valid_password boolean;
BEGIN
  IF p_member_id IS NULL OR length(p_member_id) NOT BETWEEN 1 AND 254
    OR p_current_password IS NULL OR length(p_current_password) NOT BETWEEN 1 AND 1024
    OR p_new_password IS NULL OR length(p_new_password) NOT BETWEEN 1 AND 1024
    OR (coalesce(p_upgrade_only, false) AND p_new_password <> p_current_password)
    OR (NOT coalesce(p_upgrade_only, false) AND length(p_new_password) < 6) THEN
    RETURN '{"saved":false,"code":"invalid_input"}'::jsonb;
  END IF;
  SELECT lower(btrim(coalesce(nullif(m.email, ''), m.ic))) INTO account_email
  FROM public.bb_members m WHERE m.ic = p_member_id
    AND lower(btrim(coalesce(m.department, ''))) NOT IN ('deleted', 'archived_deleted')
    AND left(lower(m.ic), 9) <> 'archived_';
  IF NOT FOUND OR NOT public.bb_account_email_is_unblocked(account_email) THEN
    RETURN '{"saved":false,"code":"invalid_credentials"}'::jsonb;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('account-password:' || account_email, 0));
  attempt_key := 'account-password:' || encode(digest(account_email, 'sha256'), 'hex');
  IF NOT public.rpc_claim_portal_push_limit(attempt_key, 5, 900) THEN
    RETURN '{"saved":false,"code":"rate_limited"}'::jsonb;
  END IF;
  SELECT m.password INTO stored FROM public.bb_members m WHERE m.ic = p_member_id
    AND lower(btrim(coalesce(nullif(m.email, ''), m.ic))) = account_email
    AND lower(btrim(coalesce(m.department, ''))) NOT IN ('deleted', 'archived_deleted') FOR UPDATE;
  IF NOT FOUND OR coalesce(stored, '') = '' OR NOT public.bb_account_email_is_unblocked(account_email) THEN
    RETURN '{"saved":false,"code":"invalid_credentials"}'::jsonb;
  END IF;

  IF stored ~ '^pbkdf2:sha256:100000:[a-fA-F0-9]{32}:[a-fA-F0-9]{64}$' THEN
    IF coalesce(p_upgrade_only, false) THEN RETURN '{"saved":false,"code":"already_upgraded"}'::jsonb; END IF;
    valid_password := public.bb_account_pbkdf2(p_current_password, split_part(stored, ':', 4)) = lower(split_part(stored, ':', 5));
  ELSE
    -- The original clients stored a UTF-8 Base64 credential. Compare its canonical encoding.
    valid_password := replace(encode(convert_to(p_current_password, 'UTF8'), 'base64'), chr(10), '') = stored;
  END IF;
  IF NOT valid_password THEN RETURN '{"saved":false,"code":"invalid_credentials"}'::jsonb; END IF;

  salt := encode(gen_random_bytes(16), 'hex');
  new_digest := 'pbkdf2:sha256:100000:' || salt || ':' || public.bb_account_pbkdf2(p_new_password, salt);
  -- Preserve a shared family credential without overwriting a sibling's distinct credential.
  UPDATE public.bb_members m SET password = new_digest
  WHERE lower(btrim(coalesce(nullif(m.email, ''), m.ic))) = account_email
    AND lower(btrim(coalesce(m.department, ''))) NOT IN ('deleted', 'archived_deleted')
    AND left(lower(m.ic), 9) <> 'archived_' AND m.password = stored;
  DELETE FROM public.bb_portal_push_limits WHERE key = attempt_key;
  INSERT INTO public.bb_audit_logs (actor_id, actor_role, action, target_type, target_id)
  VALUES (account_email, 'member', CASE WHEN p_upgrade_only THEN 'auth.credential_migrated' ELSE 'auth.password_change' END,
    'member', p_member_id);
  RETURN '{"saved":true}'::jsonb;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_update_member_profile(p_token text, p_member_id text, p_updates jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, extensions, public, pg_temp
AS $$
DECLARE
  account_email text;
  consent boolean;
  avatar text;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_member_id IS NULL OR length(p_member_id) NOT BETWEEN 1 AND 254 THEN
    RAISE EXCEPTION 'Verified member session required' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_updates) IS DISTINCT FROM 'object' OR p_updates = '{}'::jsonb
    OR p_updates - 'media_consent' - 'photo_url' <> '{}'::jsonb
    OR (p_updates ? 'media_consent' AND jsonb_typeof(p_updates->'media_consent') IS DISTINCT FROM 'boolean')
    OR (p_updates ? 'photo_url' AND jsonb_typeof(p_updates->'photo_url') NOT IN ('null', 'string')) THEN
    RAISE EXCEPTION 'Invalid profile update' USING ERRCODE = '22023';
  END IF;

  LOCK TABLE public.bb_members IN ROW EXCLUSIVE MODE;
  SELECT lower(btrim(s.email)) INTO account_email FROM public.bb_portal_push_sessions s
  WHERE s.token_hash = encode(digest(p_token, 'sha256'), 'hex') AND s.member_ic = p_member_id
    AND s.expires_at > statement_timestamp();
  IF NOT FOUND OR NOT public.bb_account_email_is_unblocked(account_email) THEN
    RAISE EXCEPTION 'Verified member session required' USING ERRCODE = '42501';
  END IF;
  PERFORM FROM public.bb_members m WHERE m.ic = p_member_id
    AND lower(btrim(coalesce(nullif(m.email, ''), m.ic))) = account_email
    AND lower(btrim(coalesce(m.department, ''))) NOT IN ('deleted', 'archived_deleted')
    AND left(lower(m.ic), 9) <> 'archived_' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Verified member session required' USING ERRCODE = '42501'; END IF;

  IF p_updates ? 'media_consent' THEN
    consent := (p_updates->>'media_consent')::boolean;
    UPDATE public.bb_members SET media_consent = consent WHERE ic = p_member_id;
    INSERT INTO public.bb_audit_logs (actor_id, actor_role, action, target_type, target_id, details)
    VALUES (account_email, 'member', 'member.media_consent_update', 'member', p_member_id,
      jsonb_build_object('media_consent', consent));
  END IF;

  IF p_updates ? 'photo_url' AND EXISTS (SELECT FROM pg_catalog.pg_attribute
    WHERE attrelid = 'public.bb_members'::regclass AND attname = 'photo_url' AND NOT attisdropped) THEN
    avatar := p_updates->>'photo_url';
    IF avatar IS NOT NULL AND (length(avatar) > 2048
      OR avatar !~ '^https://[a-zA-Z0-9.-]+(:[0-9]+)?/storage/v1/object/(public|sign)/avatars/[a-zA-Z0-9@._-]+\.jpg(\?[^[:space:]#]*)?$'
      OR split_part(split_part(avatar, '/avatars/', 2), '?', 1) NOT IN (
        regexp_replace(account_email, '[^a-zA-Z0-9@._-]', '_', 'g') || '.jpg',
        regexp_replace(p_member_id, '[^a-zA-Z0-9@._-]', '_', 'g') || '.jpg'
      )) THEN RAISE EXCEPTION 'Invalid profile photo' USING ERRCODE = '22023'; END IF;
    UPDATE public.bb_members SET photo_url = avatar WHERE ic = p_member_id;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.bb_account_email_is_unblocked(text), public.bb_account_pbkdf2(text, text),
  public.rpc_admin_update_block_list(text, text, text, text), public.rpc_change_member_password(text, text, text, boolean),
  public.rpc_update_member_profile(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_update_block_list(text, text, text, text),
  public.rpc_change_member_password(text, text, text, boolean), public.rpc_update_member_profile(text, text, jsonb)
  TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
