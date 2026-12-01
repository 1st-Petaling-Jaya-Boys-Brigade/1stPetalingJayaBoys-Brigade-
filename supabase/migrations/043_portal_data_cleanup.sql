BEGIN;
SET LOCAL lock_timeout = '5s';

-- Project names were stored in three formats before project_name was added.
CREATE FUNCTION public.bb_task_project_key(p_task public.bb_tasks)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT lower(coalesce(
    nullif(btrim(p_task.project_name), ''),
    nullif(btrim(to_jsonb(p_task)->>'project'), ''),
    nullif(btrim((regexp_match(p_task.description, '\[Project:\s*([^\]|]+)', 'i'))[1]), ''),
    CASE lower(p_task.department)
      WHEN 'department_nco' THEN 'Department NCO'
      WHEN 'secretariat' THEN 'Secretariat'
      WHEN 'logistics' THEN 'Logistics'
      WHEN 'media' THEN 'Media'
      WHEN 'hq' THEN 'HQ'
      WHEN 'officer' THEN 'Officers'
      WHEN 'officers' THEN 'Officers'
    END
  ));
$$;

CREATE FUNCTION public.rpc_get_project_tasks(p_project_name text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id::text, 'department', t.department) ORDER BY t.id), '[]')
  FROM public.bb_tasks t
  WHERE public.bb_task_project_key(t) = lower(btrim(p_project_name));
$$;

CREATE FUNCTION public.rpc_delete_task_project(p_project_name text, p_expected_tasks jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_key text := lower(btrim(p_project_name));
  v_tasks jsonb;
  v_count integer;
  v_projects jsonb;
  v_statuses jsonb;
BEGIN
  IF coalesce(v_key, '') = '' THEN
    RAISE EXCEPTION 'Project name is required' USING ERRCODE = '22023';
  END IF;
  -- Keep project membership stable between validation and deletion.
  LOCK TABLE public.bb_tasks IN SHARE ROW EXCLUSIVE MODE;
  v_tasks := public.rpc_get_project_tasks(p_project_name);
  IF v_tasks IS DISTINCT FROM p_expected_tasks THEN
    RAISE EXCEPTION 'Project tasks changed' USING ERRCODE = '40001';
  END IF;
  DELETE FROM public.bb_tasks t WHERE public.bb_task_project_key(t) = v_key;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> jsonb_array_length(v_tasks) THEN
    RAISE EXCEPTION 'Project deletion was not authorized' USING ERRCODE = '42501';
  END IF;

  UPDATE public.bb_config c
    SET value = (SELECT coalesce(jsonb_agg(entry ORDER BY ordinal), '[]')
      FROM jsonb_array_elements(c.value::jsonb) WITH ORDINALITY AS project(entry, ordinal)
      WHERE lower(btrim(entry #>> '{}')) IS DISTINCT FROM v_key)::text,
      updated_at = clock_timestamp()
    WHERE c.key = 'bb_projects'
    RETURNING c.value::jsonb INTO v_projects;
  UPDATE public.bb_config c
    SET value = (c.value::jsonb - v_key)::text, updated_at = clock_timestamp()
    WHERE c.key = 'bb_project_statuses'
    RETURNING c.value::jsonb INTO v_statuses;

  IF EXISTS (
    SELECT FROM public.bb_config c
    WHERE (c.key = 'bb_projects' AND EXISTS (
      SELECT FROM jsonb_array_elements_text(c.value::jsonb) AS project(name)
      WHERE lower(btrim(project.name)) = v_key
    )) OR (c.key = 'bb_project_statuses' AND c.value::jsonb ? v_key)
  ) THEN
    RAISE EXCEPTION 'Project catalog deletion was not authorized' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object('tasks', v_tasks, 'projects', coalesce(v_projects, '[]'), 'statuses', coalesce(v_statuses, '{}'));
END;
$$;

REVOKE ALL ON FUNCTION public.bb_task_project_key(public.bb_tasks), public.rpc_get_project_tasks(text),
  public.rpc_delete_task_project(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bb_task_project_key(public.bb_tasks), public.rpc_get_project_tasks(text),
  public.rpc_delete_task_project(text, jsonb) TO anon, authenticated;

-- Once a reminder list has moved to explicit mutations, reject whole-list writes
-- from old tabs. A legacy tab may still carry a snapshot from before a deletion.
CREATE FUNCTION public.bb_guard_calendar_reminder_format()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  IF left(OLD.key, length('bb_member_reminders_')) = 'bb_member_reminders_'
    AND left(ltrim(OLD.value), 1) = '{'
    AND (NEW.key IS DISTINCT FROM OLD.key OR left(ltrim(NEW.value), 1) IS DISTINCT FROM '{') THEN
    RAISE EXCEPTION 'Refresh the portal before changing calendar reminders' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER bb_guard_calendar_reminder_format
BEFORE UPDATE ON public.bb_config
FOR EACH ROW EXECUTE FUNCTION public.bb_guard_calendar_reminder_format();

CREATE FUNCTION public.rpc_sync_calendar_reminders(
  p_key text, p_changes jsonb, p_legacy jsonb, p_device text, p_sequence integer
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_current jsonb;
  v_reminders jsonb;
  v_value text;
  v_clients jsonb := '{}'::jsonb;
  v_revision bigint := 0;
BEGIN
  IF p_key IS NULL OR p_key !~ '^bb_member_reminders_[A-Za-z0-9_-]{1,254}$'
    OR jsonb_typeof(p_changes) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_legacy) IS DISTINCT FROM 'array'
    OR p_sequence IS NULL OR p_sequence < 0
    OR (p_changes <> '{}' AND (p_sequence = 0 OR p_device IS NULL OR p_device !~ '^[A-Za-z0-9-]{1,64}$')) THEN
    RAISE EXCEPTION 'Invalid calendar reminder request' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_key, 0));
  SELECT value::jsonb INTO v_current FROM public.bb_config WHERE key = p_key FOR UPDATE;

  IF NOT FOUND AND p_changes = '{}' AND p_legacy = '[]' THEN
    RETURN jsonb_build_object('reminders', '[]'::jsonb, 'revision', 0);
  END IF;
  IF jsonb_typeof(v_current) = 'object' THEN
    v_reminders := v_current->'reminders';
    v_clients := coalesce(v_current->'clients', '{}'::jsonb);
    v_revision := coalesce((v_current->>'revision')::bigint, 0);
    IF p_changes = '{}' OR p_sequence <= coalesce((v_clients->>p_device)::integer, 0) THEN
      RETURN jsonb_build_object('reminders', v_reminders, 'revision', v_revision);
    END IF;
  ELSE
    -- Import an old cache once. A deletion marker on either side wins during
    -- conversion, after which only explicit additions and deletions are synced.
    SELECT coalesce(jsonb_agg(reminder), '[]') INTO v_reminders
    FROM (
      SELECT DISTINCT ON (entry->>'id') entry AS reminder
      FROM jsonb_array_elements(p_legacy || coalesce(v_current, '[]')) AS item(entry)
      WHERE jsonb_typeof(entry->'id') = 'string'
      ORDER BY entry->>'id', (entry->>'deleted' = 'true') DESC NULLS LAST
    ) AS migrated
    WHERE reminder->>'deleted' IS DISTINCT FROM 'true';
  END IF;

  SELECT coalesce(jsonb_agg(reminder), '[]') INTO v_reminders FROM (
    SELECT entry AS reminder FROM jsonb_array_elements(v_reminders) AS item(entry)
    WHERE NOT (p_changes ? (entry->>'id'))
    UNION ALL
    SELECT entry FROM jsonb_each(p_changes) AS change(id, entry)
    WHERE jsonb_typeof(entry) = 'object' AND entry->>'id' = id AND id <> ''
  ) AS changed;
  -- Acknowledge a batch once per originating browser. An interrupted request can
  -- be retried even if a different browser has since removed an added reminder.
  IF p_changes <> '{}' THEN
    v_clients := v_clients || jsonb_build_object(p_device, p_sequence);
  END IF;
  v_revision := v_revision + 1;
  v_value := jsonb_build_object('reminders', v_reminders, 'clients', v_clients, 'revision', v_revision)::text;
  INSERT INTO public.bb_config (key, value, updated_at) VALUES (p_key, v_value, clock_timestamp())
  ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  WHERE bb_config.value::jsonb IS NOT DISTINCT FROM v_current;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Calendar reminders changed during synchronization' USING ERRCODE = '40001';
  END IF;
  RETURN jsonb_build_object('reminders', v_reminders, 'revision', v_revision);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_sync_calendar_reminders(text, jsonb, jsonb, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_sync_calendar_reminders(text, jsonb, jsonb, text, integer) TO anon, authenticated;

CREATE FUNCTION public.rpc_expire_legacy_otp(p_key text, p_code text, p_expires_at bigint)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  UPDATE public.bb_config
  SET value = '{"expires_at":0}', updated_at = clock_timestamp()
  WHERE key = p_key AND p_key ~ '^bb_(reg|reset)_otp_[A-Za-z0-9_]+$'
    AND value::jsonb->>'code' = p_code AND value::jsonb->>'expires_at' = p_expires_at::text;
$$;
REVOKE ALL ON FUNCTION public.rpc_expire_legacy_otp(text, text, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_expire_legacy_otp(text, text, bigint) TO anon, authenticated;

-- Some installations deployed the verified console before the audit ledger.
CREATE TABLE IF NOT EXISTS public.bb_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp timestamptz NOT NULL DEFAULT now(),
  actor_id text NOT NULL,
  actor_role text DEFAULT 'member',
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  details jsonb DEFAULT '{}'::jsonb,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bb_audit_logs_timestamp ON public.bb_audit_logs (timestamp DESC);
ALTER TABLE public.bb_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bb_audit_logs FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_prevent_audit_log_tamper()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Audit events are append-only';
END;
$$;
DROP TRIGGER IF EXISTS trg_no_update_delete_audit_logs ON public.bb_audit_logs;
CREATE TRIGGER trg_no_update_delete_audit_logs BEFORE UPDATE OR DELETE ON public.bb_audit_logs
FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_audit_log_tamper();

CREATE OR REPLACE FUNCTION public.rpc_append_admin_config_audit(p_token text, p_entry jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session json := public.rpc_verify_admin_session(p_token);
  v_id uuid;
BEGIN
  IF NOT coalesce((v_session->>'valid')::boolean, false)
    OR p_entry->>'action' IS NULL OR length(p_entry::text) > 8192 THEN RETURN false; END IF;
  v_id := CASE WHEN p_entry->>'id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    (p_entry->>'id')::uuid ELSE gen_random_uuid() END;
  INSERT INTO public.bb_audit_logs (id, actor_id, actor_role, action, target_type, target_id, details)
  VALUES (v_id, v_session->>'officer_email', 'officer_admin', p_entry->>'action',
    coalesce(p_entry->>'target_type', 'unknown'), p_entry->>'target_id', coalesce(p_entry->'details', '{}'))
  ON CONFLICT (id) DO NOTHING;
  RETURN true;
END;
$$;

CREATE FUNCTION public.rpc_get_admin_audit_logs(p_token text, p_limit integer, p_offset integer, p_action text, p_actor_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_logs jsonb;
  v_total bigint;
BEGIN
  IF (public.rpc_verify_admin_session(p_token)->>'scope') IS DISTINCT FROM 'super_admin' THEN
    RAISE EXCEPTION 'Super Admin session required' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO v_total FROM public.bb_audit_logs
  WHERE (p_action IS NULL OR action = p_action) AND (p_actor_id IS NULL OR lower(actor_id) = lower(p_actor_id));
  SELECT coalesce(jsonb_agg(to_jsonb(log) ORDER BY log.timestamp DESC, log.id DESC), '[]') INTO v_logs
  FROM (
    SELECT * FROM public.bb_audit_logs
    WHERE (p_action IS NULL OR action = p_action) AND (p_actor_id IS NULL OR lower(actor_id) = lower(p_actor_id))
    ORDER BY timestamp DESC, id DESC
    LIMIT least(greatest(p_limit, 1), 200) OFFSET greatest(p_offset, 0)
  ) AS log;
  RETURN jsonb_build_object('success', true, 'total', v_total, 'logs', v_logs);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_get_admin_audit_logs(text, integer, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_get_admin_audit_logs(text, integer, integer, text, text) TO anon, authenticated;

DO $$
DECLARE
  v_old record;
  v_entry jsonb;
BEGIN
  IF to_regprocedure('public.rpc_get_audit_logs(integer,integer,text,text)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.rpc_get_audit_logs(integer, integer, text, text) FROM PUBLIC, anon, authenticated;
  END IF;
  FOR v_old IN SELECT key, value, updated_at FROM public.bb_config
    WHERE key ~ '^bb_audit_event_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  LOOP
    BEGIN
      v_entry := v_old.value::jsonb;
      INSERT INTO public.bb_audit_logs (id, timestamp, actor_id, actor_role, action, target_type, target_id, details)
      VALUES (substr(v_old.key, 16)::uuid, coalesce((v_entry->>'timestamp')::timestamptz, v_old.updated_at, now()),
        v_entry->>'actor_id', coalesce(v_entry->>'actor_role', 'officer_admin'), v_entry->>'action',
        coalesce(v_entry->>'target_type', 'unknown'), v_entry->>'target_id', coalesce(v_entry->'details', '{}'))
      ON CONFLICT (id) DO NOTHING;
      -- A preexisting ID with different content may represent a distinct event.
      IF EXISTS (SELECT FROM public.bb_audit_logs a WHERE a.id = substr(v_old.key, 16)::uuid AND
        a.actor_id = v_entry->>'actor_id' AND a.action = v_entry->>'action' AND
        a.actor_role = coalesce(v_entry->>'actor_role', 'officer_admin') AND
        a.target_type = coalesce(v_entry->>'target_type', 'unknown') AND
        a.target_id IS NOT DISTINCT FROM v_entry->>'target_id' AND a.details = coalesce(v_entry->'details', '{}')) THEN
        DELETE FROM public.bb_config WHERE key = v_old.key AND value = v_old.value;
      END IF;
    EXCEPTION WHEN data_exception OR not_null_violation THEN
      RAISE NOTICE 'An invalid legacy audit record was retained in bb_config';
    END;
  END LOOP;
END;
$$;

CREATE FUNCTION public.bb_member_ephemeral_config_keys(p_member public.bb_members)
RETURNS text[] LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT DISTINCT config_key FROM unnest(ARRAY[p_member.ic, p_member.email]) AS alias(identity)
    CROSS JOIN LATERAL (
      VALUES
        ('bb_member_reminders_' || regexp_replace(alias.identity, '[^A-Za-z0-9_-]', '_', 'g')),
        ('bb_onboarding_' || regexp_replace(lower(btrim(alias.identity)), '[^A-Za-z0-9]', '_', 'g')),
        (CASE WHEN lower(btrim(alias.identity)) ~ '^[a-z0-9_.+@~-]+$' THEN
          'bb_notif_dismissed_' || replace(replace(lower(btrim(alias.identity)), '@', '%40'), '+', '%2B') END)
    ) AS keys(config_key)
    WHERE nullif(btrim(alias.identity), '') IS NOT NULL AND config_key IS NOT NULL
  );
$$;
REVOKE ALL ON FUNCTION public.bb_member_ephemeral_config_keys(public.bb_members) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rpc_deactivate_member_accounts(p_token text, p_member_ids text[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_session json := public.rpc_verify_admin_session(p_token);
  v_count integer := cardinality(p_member_ids);
  v_updated integer;
  v_removed_aliases text[];
  v_revoked_emails text[];
BEGIN
  IF NOT coalesce((v_session->>'valid')::boolean, false)
     OR NOT coalesce(v_session->>'scope' = 'super_admin' OR (v_session->'permissions')::jsonb ? 'members', false) THEN
    RAISE EXCEPTION 'Member administration session required' USING ERRCODE = '42501';
  END IF;
  LOCK TABLE public.bb_members IN SHARE ROW EXCLUSIVE MODE;
  PERFORM pg_advisory_xact_lock(hashtext('bb_admin_roles'));
  v_session := public.rpc_verify_admin_session(p_token);
  IF NOT coalesce((v_session->>'valid')::boolean, false)
     OR NOT coalesce(v_session->>'scope' = 'super_admin' OR (v_session->'permissions')::jsonb ? 'members', false) THEN
    RAISE EXCEPTION 'Member administration session required' USING ERRCODE = '42501';
  END IF;
  IF v_count IS NULL OR v_count NOT BETWEEN 1 AND 200 OR EXISTS (
    SELECT FROM public.bb_members m WHERE m.ic = ANY(p_member_ids) AND (
      lower(btrim(coalesce(nullif(m.email, ''), m.ic))) = v_session->>'officer_email' OR
      (public.rpc_get_user_role(coalesce(nullif(m.email, ''), m.ic))->>'is_super_admin')::boolean)
  ) THEN RAISE EXCEPTION 'Invalid deactivation selection'; END IF;

  UPDATE public.bb_members SET department = 'deleted'
    WHERE ic = ANY(p_member_ids) AND coalesce(department, '') NOT IN ('deleted', 'archived_deleted');
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> v_count THEN RAISE EXCEPTION 'Member selection changed'; END IF;
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.bb_members'::regclass
    AND attname = 'photo_url' AND NOT attisdropped) THEN
    UPDATE public.bb_members SET photo_url = NULL WHERE ic = ANY(p_member_ids) AND photo_url IS NOT NULL;
  END IF;

  SELECT ARRAY(
    SELECT DISTINCT lower(btrim(alias.identity)) FROM public.bb_members m
    CROSS JOIN LATERAL unnest(ARRAY[m.ic, m.email, m.name]) AS alias(identity)
    WHERE m.ic = ANY(p_member_ids) AND nullif(btrim(alias.identity), '') IS NOT NULL
    EXCEPT
    SELECT lower(btrim(alias.identity)) FROM public.bb_members m
    CROSS JOIN LATERAL unnest(ARRAY[m.ic, m.email, m.name]) AS alias(identity)
    WHERE coalesce(m.department, '') NOT IN ('deleted', 'archived_deleted')
  ) INTO v_removed_aliases;

  UPDATE public.bb_config
  SET value = (value::jsonb - v_removed_aliases)::text, updated_at = clock_timestamp()
  WHERE key = 'bb_member_pfps' AND value::jsonb ?| v_removed_aliases;

  -- Preserve aliases and preferences still in use by an active family account.
  DELETE FROM public.bb_config c WHERE c.key IN (
    SELECT unnest(public.bb_member_ephemeral_config_keys(m))
    FROM public.bb_members m WHERE m.ic = ANY(p_member_ids)
    EXCEPT
    SELECT unnest(public.bb_member_ephemeral_config_keys(m))
    FROM public.bb_members m WHERE coalesce(m.department, '') NOT IN ('deleted', 'archived_deleted')
  );

  SELECT ARRAY(
    SELECT lower(btrim(coalesce(nullif(m.email, ''), m.ic))) FROM public.bb_members m
    WHERE m.ic = ANY(p_member_ids)
    EXCEPT
    SELECT lower(btrim(coalesce(nullif(m.email, ''), m.ic))) FROM public.bb_members m
    WHERE coalesce(m.department, '') NOT IN ('deleted', 'archived_deleted')
  ) INTO v_revoked_emails;
  DELETE FROM public.bb_admin_member_signins WHERE email = ANY(v_revoked_emails);
  DELETE FROM public.bb_admin_sessions WHERE officer_email = ANY(v_revoked_emails);
  DELETE FROM public.bb_portal_push_sessions WHERE email = ANY(v_revoked_emails);
  DELETE FROM public.bb_portal_push_devices WHERE member_ic = ANY(p_member_ids);
  IF to_regclass('public.bb_password_resets') IS NOT NULL THEN
    DELETE FROM public.bb_password_resets WHERE lower(btrim(email)) = ANY(v_revoked_emails);
  END IF;

  INSERT INTO public.bb_config (key, value, updated_at) VALUES ('bb_deleted_members', to_jsonb(p_member_ids)::text, now())
  ON CONFLICT (key) DO UPDATE SET value = (bb_config.value::jsonb || excluded.value::jsonb)::text, updated_at = now();
  IF NOT public.rpc_append_admin_config_audit(p_token, jsonb_build_object(
    'action', 'member.deactivate', 'target_type', 'account', 'details', jsonb_build_object('count', v_count)
  )) THEN RAISE EXCEPTION 'Could not persist deactivation audit'; END IF;
  RETURN v_updated;
END;
$$;

-- Maintenance goes through the trusted reminder runner. The direct bb_config
-- delete policy continues to deny client deletes.
CREATE FUNCTION public.rpc_cleanup_portal_data()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_otp record;
  v_deadline text;
BEGIN
  IF to_regclass('public.bb_turnstile_tokens') IS NOT NULL THEN
    DELETE FROM public.bb_turnstile_tokens WHERE expires_at <= now();
  END IF;
  IF to_regclass('public.bb_password_resets') IS NOT NULL THEN
    DELETE FROM public.bb_password_resets WHERE used OR expires_at <= now();
  END IF;
  DELETE FROM public.bb_admin_sessions WHERE expires_at <= now();
  DELETE FROM public.bb_admin_member_signins WHERE expires_at <= now();
  DELETE FROM public.bb_admin_signin_attempts WHERE retry_after <= now();
  DELETE FROM public.bb_portal_push_sessions WHERE expires_at <= now();
  DELETE FROM public.bb_portal_push_limits WHERE resets_at <= now();
  IF to_regclass('public.bb_task_reminder_deliveries') IS NOT NULL THEN
    DELETE FROM public.bb_task_reminder_deliveries
    WHERE reminder_day < (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 7;
  END IF;

  -- Legacy registration and recovery fallbacks store a millisecond deadline.
  -- Compare against the same payload so a concurrent resend remains in place.
  FOR v_otp IN SELECT key, value FROM public.bb_config
    WHERE key ~ '^bb_(reset|reg)_otp_[A-Za-z0-9_]+$'
  LOOP
    BEGIN
      v_deadline := v_otp.value::jsonb->>'expires_at';
      IF v_deadline ~ '^[0-9]{1,16}$' AND v_deadline::numeric <= extract(epoch FROM now()) * 1000 THEN
        DELETE FROM public.bb_config WHERE key = v_otp.key AND value = v_otp.value;
      END IF;
    EXCEPTION WHEN data_exception THEN
      CONTINUE;
    END;
  END LOOP;

  -- Current Arcade games and cumulative stats remain available. Dated game
  -- progress older than 30 days is outside the cross-device continuation window.
  WITH old_progress AS (
    SELECT c.key FROM public.bb_config c
    CROSS JOIN LATERAL (
      SELECT coalesce(
        substring(c.key FROM '^bb_wordle_([0-9]{4}-[0-9]{2}-[0-9]{2})_bb_arcade_[A-Za-z0-9_-]+$'),
        substring(c.key FROM '^bb_trivia_[A-Za-z0-9_-]+_([0-9]{4}-[0-9]{2}-[0-9]{2})$')
      ) AS game_day
    ) dated
    WHERE c.updated_at < now() - interval '30 days'
      AND dated.game_day < to_char((now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 30, 'YYYY-MM-DD')
    ORDER BY c.updated_at LIMIT 1000 FOR UPDATE OF c SKIP LOCKED
  )
  DELETE FROM public.bb_config c USING old_progress p WHERE c.key = p.key;

  -- Take a consistent inventory of task IDs before removing stale detail
  -- records. The grace period leaves time for pending sync and archival.
  LOCK TABLE public.bb_tasks IN SHARE MODE;
  WITH orphan_details AS (
    SELECT c.key FROM public.bb_config c
    CROSS JOIN LATERAL (
      SELECT substring(c.key FROM '^bb_task_(?:subtasks|attachments|links|comments)_(.+)$') AS task_id
    ) detail
    WHERE detail.task_id IS NOT NULL
      AND c.updated_at < now() - interval '30 days'
      AND NOT EXISTS (SELECT FROM public.bb_tasks t WHERE t.id::text = detail.task_id)
    ORDER BY c.updated_at LIMIT 1000 FOR UPDATE OF c SKIP LOCKED
  )
  DELETE FROM public.bb_config c USING orphan_details d WHERE c.key = d.key;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_cleanup_portal_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_cleanup_portal_data() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
