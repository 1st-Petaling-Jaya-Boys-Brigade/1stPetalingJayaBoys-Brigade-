BEGIN;
SET LOCAL lock_timeout = '5s';

-- Current sign-in functions bind sessions to the selected member. Older installs
-- only have the email, so retain compatibility with those sessions below.
ALTER TABLE public.bb_portal_push_sessions ADD COLUMN IF NOT EXISTS member_ic text;

-- Badge squads are assigned explicitly. A profile's platoon is never an access grant.
CREATE TABLE IF NOT EXISTS public.bb_badge_squads (
  name text PRIMARY KEY CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 80),
  leader_ic text REFERENCES public.bb_members(ic) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS bb_badge_squad_names ON public.bb_badge_squads (lower(name));
CREATE TABLE IF NOT EXISTS public.bb_badge_assignments (
  member_ic text PRIMARY KEY REFERENCES public.bb_members(ic) ON DELETE CASCADE,
  squad_name text NOT NULL REFERENCES public.bb_badge_squads(name) ON DELETE CASCADE
);

ALTER TABLE public.bb_badge_squads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bb_badge_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bb_member_badges ENABLE ROW LEVEL SECURITY;
-- Older installs have several permissive policies with different names.
DROP POLICY IF EXISTS badge_tracker_rpc_only ON public.bb_member_badges;
CREATE POLICY badge_tracker_rpc_only ON public.bb_member_badges AS RESTRICTIVE
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
REVOKE ALL ON public.bb_badge_squads, public.bb_badge_assignments, public.bb_member_badges
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE VIEW public.bb_badge_active_members AS
  SELECT ic, name, rank, squad, lower(btrim(coalesce(nullif(email, ''), split_part(ic, '__', 1)))) AS login_email
  FROM public.bb_members
  WHERE lower(btrim(coalesce(department, ''))) NOT IN ('deleted', 'archived_deleted')
    AND lower(btrim(coalesce(rank, ''))) <> 'deleted' AND left(lower(ic), 9) <> 'archived_';
REVOKE ALL ON public.bb_badge_active_members FROM PUBLIC, anon, authenticated;

-- Remove access on deactivation or identity changes, including later reuse of an email.
CREATE OR REPLACE FUNCTION public.bb_reset_badge_assignment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email OR NOT EXISTS (
    SELECT FROM public.bb_badge_active_members WHERE ic = NEW.ic
  ) THEN
    UPDATE public.bb_badge_squads SET leader_ic = NULL WHERE leader_ic = OLD.ic;
    DELETE FROM public.bb_badge_assignments WHERE member_ic = OLD.ic;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bb_reset_badge_assignment() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS bb_reset_badge_assignment ON public.bb_members;
CREATE TRIGGER bb_reset_badge_assignment AFTER UPDATE OF email, department, rank ON public.bb_members
  FOR EACH ROW EXECUTE FUNCTION public.bb_reset_badge_assignment();

-- The admin sheet is saved as one revision so a move never grants two leaders access.
CREATE OR REPLACE FUNCTION public.rpc_admin_badge_squads(
  p_token text, p_squads jsonb DEFAULT NULL, p_revision text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  admin_session jsonb;
  roster jsonb;
  squads jsonb;
  entry jsonb;
  squad_name text;
  leader text;
BEGIN
  IF p_squads IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('bb_badge_squads'));
  ELSE
    PERFORM pg_advisory_xact_lock_shared(hashtext('bb_badge_squads'));
  END IF;
  admin_session := public.rpc_verify_admin_session(p_token)::jsonb;
  IF NOT coalesce((admin_session->>'valid')::boolean AND
    (admin_session->>'scope' = 'super_admin' OR (admin_session->>'scope' = 'admin'
      AND jsonb_typeof(admin_session->'permissions') = 'array' AND admin_session->'permissions' ? 'badges')), false) THEN
    RAISE EXCEPTION 'Badge administration required' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('ic', ic, 'name', name, 'rank', rank, 'platoon', squad)
    ORDER BY name, ic), '[]') INTO roster FROM public.bb_badge_active_members;

  SELECT coalesce(jsonb_agg(jsonb_build_object('name', s.name, 'leader', s.leader_ic,
    'members', ARRAY(SELECT a.member_ic FROM public.bb_badge_assignments a
      WHERE a.squad_name = s.name ORDER BY a.member_ic)) ORDER BY s.name), '[]')
    INTO squads FROM public.bb_badge_squads s;

  IF p_squads IS NOT NULL THEN
    IF p_revision IS DISTINCT FROM md5(squads::text) THEN
      RAISE EXCEPTION 'Squads changed. Reload and try again.' USING ERRCODE = '40001';
    END IF;
    IF jsonb_typeof(p_squads) <> 'array' OR octet_length(p_squads::text) > 524288 THEN
      RAISE EXCEPTION 'Invalid squad list' USING ERRCODE = '22023';
    END IF;
    DELETE FROM public.bb_badge_squads;
    FOR entry IN SELECT * FROM jsonb_array_elements(p_squads) LOOP
      squad_name := btrim(entry->>'name');
      leader := entry->>'leader';
      IF jsonb_typeof(entry->'name') IS DISTINCT FROM 'string' OR
         jsonb_typeof(entry->'members') IS DISTINCT FROM 'array' OR
         coalesce(jsonb_typeof(entry->'leader'), '') NOT IN ('null', 'string') OR
         (leader IS NOT NULL AND NOT EXISTS (SELECT FROM public.bb_badge_active_members WHERE ic = leader)) OR
         EXISTS (SELECT FROM jsonb_array_elements_text(entry->'members') m(ic)
           WHERE NOT EXISTS (SELECT FROM public.bb_badge_active_members am WHERE am.ic = m.ic)) THEN
        RAISE EXCEPTION 'Invalid squad or inactive member' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.bb_badge_squads VALUES (squad_name, leader);
      INSERT INTO public.bb_badge_assignments
        SELECT value, squad_name FROM jsonb_array_elements_text(entry->'members');
    END LOOP;
    INSERT INTO public.bb_audit_logs(actor_id, actor_role, action, target_type, target_id, details)
      VALUES (admin_session->>'officer_email', 'officer_admin', 'badge.squads_update', 'config',
        'bb_badge_squads', jsonb_build_object('squads', jsonb_array_length(p_squads)));
    RETURN public.rpc_admin_badge_squads(p_token);
  END IF;
  RETURN jsonb_build_object('members', roster, 'squads', squads, 'revision', md5(squads::text));
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_badge_tracker(
  p_token text, p_actor text, p_target text, p_progress jsonb DEFAULT NULL, p_revision text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  signed_ic text;
  signed_email text;
  blocked jsonb;
  roster jsonb;
  progress jsonb;
  editing boolean;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Sign in again' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('bb_badge_squads'));
  -- Some deployed sign-in services issue email-only sessions. Never guess a family account.
  SELECT lower(btrim(s.email)), s.member_ic INTO signed_email, signed_ic
    FROM public.bb_portal_push_sessions s
    WHERE s.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
      AND s.expires_at > statement_timestamp() FOR SHARE;
  IF signed_ic IS NULL THEN
    -- Count inactive profiles too. Archiving a sibling must never transfer an
    -- email-only session to the remaining profile.
    SELECT min(ic) INTO signed_ic FROM public.bb_members
      WHERE lower(btrim(coalesce(nullif(email, ''), split_part(ic, '__', 1)))) = signed_email
      HAVING count(*) = 1;
  END IF;
  SELECT value::jsonb INTO blocked FROM public.bb_config WHERE key = 'bb_blocked_emails';
  IF signed_ic IS NULL OR signed_ic IS DISTINCT FROM p_actor OR coalesce(signed_email, '') = ''
    OR NOT EXISTS (SELECT FROM public.bb_badge_active_members WHERE ic = signed_ic AND login_email = signed_email)
    OR EXISTS (SELECT FROM jsonb_array_elements(blocked) e
      WHERE lower(btrim(coalesce(e->>'email', e #>> '{}'))) = signed_email) THEN
    RAISE EXCEPTION 'Sign in again' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('ic', m.ic, 'name', m.name, 'squad', s.name, 'rank', m.rank)
    ORDER BY s.name, m.name, m.ic), '[]') INTO roster
    FROM public.bb_badge_squads s JOIN public.bb_badge_assignments a ON a.squad_name = s.name
    JOIN public.bb_badge_active_members m ON m.ic = a.member_ic
    WHERE s.leader_ic = signed_ic AND a.member_ic <> signed_ic;
  editing := p_target IS DISTINCT FROM signed_ic;
  IF (editing AND NOT roster @> jsonb_build_array(jsonb_build_object('ic', p_target)))
     OR (NOT editing AND p_progress IS NOT NULL) THEN
    RAISE EXCEPTION 'Badge tracker access denied' USING ERRCODE = '42501';
  END IF;

  IF p_progress IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('bb_member_badges'), hashtext(p_target));
  END IF;
  SELECT badge_data::jsonb INTO progress FROM public.bb_member_badges WHERE ic = p_target;
  progress := coalesce(progress, '{}'::jsonb);
  IF p_progress IS NOT NULL THEN
    IF jsonb_typeof(p_progress) <> 'object' OR octet_length(p_progress::text) > 131072 THEN
      RAISE EXCEPTION 'Invalid badge progress' USING ERRCODE = '22023';
    END IF;
    IF p_revision IS DISTINCT FROM md5(progress::text) THEN
      RAISE EXCEPTION 'Progress changed. Reload and try again.' USING ERRCODE = '40001';
    END IF;
    IF progress IS DISTINCT FROM p_progress THEN
      INSERT INTO public.bb_member_badges (ic, badge_data, updated_at)
        VALUES (p_target, p_progress::text, clock_timestamp())
        ON CONFLICT (ic) DO UPDATE SET badge_data = excluded.badge_data, updated_at = excluded.updated_at;
      INSERT INTO public.bb_audit_logs(actor_id, actor_role, action, target_type, target_id)
        VALUES (signed_ic, 'squad_leader', 'badge.member_update', 'member_badges', p_target);
      progress := p_progress;
    END IF;
  END IF;
  RETURN jsonb_build_object('target', p_target, 'editable', editing, 'members', roster,
    'progress', progress, 'revision', md5(progress::text));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_badge_tracker(text,text,text,jsonb,text),
  public.rpc_admin_badge_squads(text,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_badge_tracker(text,text,text,jsonb,text),
  public.rpc_admin_badge_squads(text,jsonb,text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
