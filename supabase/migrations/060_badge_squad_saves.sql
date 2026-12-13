BEGIN;
SET LOCAL lock_timeout = '5s';

-- Replace the squad save function only. The hosted API rejects unfiltered DELETEs,
-- including on an empty table. Keep the revision check and update only changed rows.
CREATE OR REPLACE FUNCTION public.rpc_admin_badge_squads(
  p_token text, p_squads jsonb DEFAULT NULL, p_revision text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  admin_session jsonb;
  roster jsonb;
  squads jsonb;
  entry jsonb;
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
    FOR entry IN SELECT * FROM jsonb_array_elements(p_squads) LOOP
      leader := entry->>'leader';
      IF jsonb_typeof(entry->'name') IS DISTINCT FROM 'string' OR
         jsonb_typeof(entry->'members') IS DISTINCT FROM 'array' OR
         coalesce(jsonb_typeof(entry->'leader'), '') NOT IN ('null', 'string') OR
         (leader IS NOT NULL AND NOT EXISTS (SELECT FROM public.bb_badge_active_members WHERE ic = leader)) OR
         EXISTS (SELECT FROM jsonb_array_elements_text(entry->'members') m(ic)
           WHERE NOT EXISTS (SELECT FROM public.bb_badge_active_members am WHERE am.ic = m.ic)) THEN
        RAISE EXCEPTION 'Invalid squad or inactive member' USING ERRCODE = '22023';
      END IF;
    END LOOP;

    -- Reject duplicates before an upsert can merge two different rows.
    IF EXISTS (SELECT FROM jsonb_array_elements(p_squads) AS s(item)
               GROUP BY lower(btrim(item->>'name')) HAVING count(*) > 1)
       OR EXISTS (SELECT FROM jsonb_array_elements(p_squads) AS s(item),
                    jsonb_array_elements_text(item->'members') AS m(ic)
                  GROUP BY m.ic HAVING count(*) > 1) THEN
      RAISE EXCEPTION 'Duplicate squad name or member assignment' USING ERRCODE = '23505';
    END IF;

    -- An omitted squad was removed or renamed. Its assignments cascade only
    -- for that squad, and any members moved elsewhere are reattached below.
    DELETE FROM public.bb_badge_squads AS old
      WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(p_squads) AS s(item)
                        WHERE btrim(item->>'name') = old.name);
    INSERT INTO public.bb_badge_squads AS existing (name, leader_ic)
      SELECT btrim(item->>'name'), item->>'leader' FROM jsonb_array_elements(p_squads) AS s(item)
      ON CONFLICT (name) DO UPDATE SET leader_ic = excluded.leader_ic
      WHERE existing.leader_ic IS DISTINCT FROM excluded.leader_ic;

    DELETE FROM public.bb_badge_assignments AS old
      WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(p_squads) AS s(item)
                        WHERE (item->'members') ? old.member_ic);
    INSERT INTO public.bb_badge_assignments AS existing (member_ic, squad_name)
      SELECT m.ic, btrim(item->>'name') FROM jsonb_array_elements(p_squads) AS s(item),
        jsonb_array_elements_text(item->'members') AS m(ic)
      ON CONFLICT (member_ic) DO UPDATE SET squad_name = excluded.squad_name
      WHERE existing.squad_name IS DISTINCT FROM excluded.squad_name;

    INSERT INTO public.bb_audit_logs(actor_id, actor_role, action, target_type, target_id, details)
      VALUES (admin_session->>'officer_email', 'officer_admin', 'badge.squads_update', 'config',
        'bb_badge_squads', jsonb_build_object('squads', jsonb_array_length(p_squads)));
    RETURN public.rpc_admin_badge_squads(p_token);
  END IF;
  RETURN jsonb_build_object('members', roster, 'squads', squads, 'revision', md5(squads::text));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_admin_badge_squads(text,jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_admin_badge_squads(text,jsonb,text) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
