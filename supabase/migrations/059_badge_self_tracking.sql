BEGIN;
SET LOCAL lock_timeout = '5s';

-- Keep 058's verified identity, scoped roster and progress revision checks.
-- Members without a squad leader can manage their own records.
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
  -- Shares the roster lock with updates so a new assignment takes effect
  -- before the next save, even if the member still has the editor open.
  IF p_target = signed_ic THEN
    editing := NOT EXISTS (
      SELECT FROM public.bb_badge_assignments a
      JOIN public.bb_badge_squads s ON s.name = a.squad_name
      JOIN public.bb_badge_active_members leader ON leader.ic = s.leader_ic
      WHERE a.member_ic = signed_ic
    );
  ELSE
    editing := roster @> jsonb_build_array(jsonb_build_object('ic', p_target));
  END IF;
  IF NOT editing AND (p_target IS DISTINCT FROM signed_ic OR p_progress IS NOT NULL) THEN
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
        VALUES (signed_ic, CASE WHEN p_target = signed_ic THEN 'member' ELSE 'squad_leader' END,
          'badge.member_update', 'member_badges', p_target);
      progress := p_progress;
    END IF;
  END IF;
  RETURN jsonb_build_object('target', p_target, 'editable', editing, 'members', roster,
    'progress', progress, 'revision', md5(progress::text));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_badge_tracker(text,text,text,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_badge_tracker(text,text,text,jsonb,text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
