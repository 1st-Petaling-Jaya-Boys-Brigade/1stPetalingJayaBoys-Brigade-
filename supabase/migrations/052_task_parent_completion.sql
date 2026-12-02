BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.rpc_portal_task_parent_complete(
  p_actor_id text, p_token_hash text, p_task_id text, p_status text, p_confirmation text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  access_result jsonb;
  actor public.bb_members%rowtype;
  parent public.bb_tasks%rowtype;
  project_name text;
  project_statuses jsonb;
  member_role jsonb;
  open_ids uuid[];
  confirmation text;
  completion timestamptz := statement_timestamp();
BEGIN
  IF p_task_id IS NULL OR p_task_id !~ '^[1-9][0-9]{0,18}$'
    OR NOT pg_input_is_valid(p_task_id, 'bigint') OR nullif(btrim(p_status), '') IS NULL THEN
    RETURN '{"code":"invalid"}'::jsonb;
  END IF;

  -- Reuse the existing session, block list and member checks.
  access_result := public.rpc_portal_task_brief_session('task_brief', p_actor_id, p_token_hash, p_task_id);
  IF access_result ? 'code' THEN RETURN access_result; END IF;
  SELECT m.* INTO STRICT actor FROM public.bb_members m WHERE m.ic = p_actor_id;

  -- Child operations lock this same parent before writing. Holding the parent
  -- lock keeps the confirmed set stable through the entire completion.
  SELECT t.* INTO parent FROM public.bb_tasks t WHERE t.id = p_task_id::bigint FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;

  project_name := public.bb_task_brief_project(parent);
  IF public.bb_task_brief_department(actor.department) <>
      public.bb_task_brief_department(coalesce(nullif(parent.department, ''), project_name))
      AND lower(btrim(coalesce(nullif(actor.att_section, ''), actor.section, ''))) <> 'officer'
      AND lower(btrim(coalesce(actor.rank, ''))) NOT IN (
        'officer', 'captain', 'honarary captain', 'honorary captain', 'lieutenant', 'chaplain', 'warrant officer', 'instructor'
      ) THEN
    member_role := public.rpc_get_user_role(lower(btrim(coalesce(nullif(actor.email, ''), split_part(actor.ic, '__', 1)))));
    IF NOT coalesce(member_role->>'role' = 'super_admin' OR
      (member_role->>'role' = 'admin' AND member_role->'permissions' ? 'tasks'), false) THEN
      RETURN '{"code":"forbidden"}'::jsonb;
    END IF;
  END IF;

  SELECT CASE WHEN pg_input_is_valid(raw.value, 'jsonb') THEN raw.value::jsonb END INTO project_statuses
  FROM public.bb_config c
  CROSS JOIN LATERAL (SELECT to_jsonb(c.value) #>> '{}' AS value) raw
  WHERE c.key = 'bb_project_statuses';

  IF NOT public.task_status_is_complete(jsonb_build_object('status', p_status, 'project_name', project_name), project_statuses) THEN
    RETURN '{"code":"invalid"}'::jsonb;
  END IF;

  SELECT coalesce(array_agg(s.id ORDER BY s.id), '{}'::uuid[]) INTO open_ids
  FROM public.bb_task_subtasks s
  WHERE s.parent_task_id = parent.id
    AND NOT public.task_status_is_complete(jsonb_build_object('status', s.status, 'project_name', project_name), project_statuses);

  IF cardinality(open_ids) > 0 THEN
    confirmation := md5(jsonb_build_array(parent.id, parent.status, p_status, open_ids)::text);
    IF p_confirmation IS DISTINCT FROM confirmation THEN
      RETURN jsonb_build_object('openCount', cardinality(open_ids), 'confirmation', confirmation);
    END IF;
  END IF;

  UPDATE public.bb_task_subtasks SET status = p_status, completed_at = completion, updated_at = completion
  WHERE parent_task_id = parent.id AND id = ANY(open_ids);
  IF parent.status IS DISTINCT FROM p_status THEN
    UPDATE public.bb_tasks t SET status = p_status, completed_at = CASE
      WHEN public.task_status_is_complete(to_jsonb(t), project_statuses) THEN t.completed_at ELSE completion END
    WHERE t.id = parent.id RETURNING * INTO parent;
  END IF;
  RETURN jsonb_build_object('task', public.bb_task_brief_parent_dto(parent, false), 'completedSubtasks', cardinality(open_ids));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_portal_task_parent_complete(text, text, text, text, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_portal_task_parent_complete(text, text, text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
