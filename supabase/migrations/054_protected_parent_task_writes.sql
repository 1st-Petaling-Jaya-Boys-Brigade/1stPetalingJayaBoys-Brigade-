BEGIN;
SET LOCAL lock_timeout = '5s';

-- Keep completed request IDs even when the task is deleted. A delayed retry must
-- never create a second task or recreate one that was intentionally deleted.
CREATE TABLE IF NOT EXISTS public.bb_parent_task_create_requests (
  actor_ic text NOT NULL,
  request_id uuid NOT NULL,
  payload_hash bytea NOT NULL,
  task_id bigint NOT NULL,
  PRIMARY KEY (actor_ic, request_id)
);

ALTER TABLE public.bb_parent_task_create_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bb_parent_task_create_requests FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rpc_portal_task_parent_write(
  p_action text, p_actor_id text, p_token_hash text, p_task_id text DEFAULT NULL,
  p_request_id uuid DEFAULT NULL, p_patch jsonb DEFAULT '{}'::jsonb, p_expected jsonb DEFAULT '{}'::jsonb,
  p_project_name text DEFAULT NULL, p_expected_tasks jsonb DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  access_result jsonb;
  actor public.bb_members%rowtype;
  actor_department text;
  actor_role jsonb;
  is_admin boolean;
  can_manage_all boolean;
  task public.bb_tasks%rowtype;
  candidate public.bb_tasks%rowtype;
  project_tasks jsonb;
  source_project text;
  target_project text;
  target_department text;
  project_statuses jsonb;
  target_status text;
  configured_status text;
  fingerprint bytea;
  prior_request public.bb_parent_task_create_requests%rowtype;
  assignment_keys text[];
  assignment_ids text[] := '{}'::text[];
  assignment_names text[] := '{}'::text[];
  assignment_key text;
  assignee public.bb_members%rowtype;
  editable_fields text[] := ARRAY[
    'title', 'description', 'department', 'project_name', 'status', 'priority', 'due_date', 'estimate', 'assignee_ic'
  ];
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('task_parent_create', 'task_parent_patch', 'task_parent_delete', 'task_project_delete')
    OR (p_action = 'task_parent_create' AND (p_request_id IS NULL OR p_task_id IS NOT NULL))
    OR (p_action IN ('task_parent_patch', 'task_parent_delete') AND (
      p_request_id IS NOT NULL OR p_task_id IS NULL OR p_task_id !~ '^[1-9][0-9]{0,18}$'
      OR NOT pg_input_is_valid(p_task_id, 'bigint')
    ))
    OR (p_action <> 'task_project_delete' AND (p_project_name IS NOT NULL OR p_expected_tasks IS NOT NULL))
    OR jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR jsonb_typeof(p_expected) IS DISTINCT FROM 'object' THEN
    RETURN '{"code":"invalid"}'::jsonb;
  END IF;
  IF EXISTS (
    SELECT FROM jsonb_each(p_patch) field(key, value)
    WHERE NOT (field.key = ANY(editable_fields)) OR jsonb_typeof(field.value) NOT IN ('string', 'null')
      OR (field.key IN ('title', 'department', 'status', 'priority') AND nullif(btrim(field.value #>> '{}'), '') IS NULL)
  ) OR EXISTS (
    SELECT FROM jsonb_each(p_expected) field(key, value)
    WHERE NOT (p_patch ? field.key) OR jsonb_typeof(field.value) NOT IN ('string', 'null')
  ) OR (p_action = 'task_parent_create' AND NOT (p_patch ?& ARRAY['title', 'department']))
    OR (p_action = 'task_parent_patch' AND p_patch = '{}'::jsonb)
    OR (p_action IN ('task_parent_delete', 'task_project_delete') AND p_patch <> '{}'::jsonb)
    OR (p_action <> 'task_parent_patch' AND p_expected <> '{}'::jsonb)
    OR (p_patch->>'priority' IS NOT NULL AND p_patch->>'priority' NOT IN ('low', 'medium', 'high'))
    OR (p_patch->>'due_date' IS NOT NULL AND NOT pg_input_is_valid(p_patch->>'due_date', 'date')) THEN
    RETURN '{"code":"invalid"}'::jsonb;
  END IF;

  -- The exact-member verifier is installed separately. Until then this action
  -- is unavailable and the existing verifier rejects it.
  access_result := public.rpc_portal_task_brief_session('task_actor', p_actor_id, p_token_hash);
  IF access_result IS DISTINCT FROM '{}'::jsonb THEN
    RETURN coalesce(access_result, '{"code":"unauthenticated"}'::jsonb);
  END IF;
  SELECT m.* INTO STRICT actor FROM public.bb_members m WHERE m.ic = p_actor_id FOR SHARE;
  actor_department := public.bb_task_brief_department(actor.department);
  actor_role := public.rpc_get_user_role(lower(btrim(coalesce(nullif(actor.email, ''), split_part(actor.ic, '__', 1)))));
  is_admin := coalesce(actor_role->>'role' = 'super_admin' OR
    (actor_role->>'role' = 'admin' AND actor_role->'permissions' ? 'tasks'), false);
  can_manage_all := is_admin
    OR lower(btrim(coalesce(nullif(actor.att_section, ''), actor.section, ''))) = 'officer'
    OR lower(btrim(coalesce(actor.rank, ''))) IN (
      'officer', 'captain', 'honarary captain', 'honorary captain', 'lieutenant', 'chaplain', 'warrant officer', 'instructor'
    );
  IF NOT can_manage_all AND actor_department = '' THEN
    RETURN '{"code":"forbidden"}'::jsonb;
  END IF;

  IF p_action = 'task_project_delete' THEN
    IF p_task_id IS NOT NULL OR p_request_id IS NOT NULL
      OR nullif(btrim(p_project_name), '') IS NULL OR length(p_project_name) > 200
      OR jsonb_typeof(p_expected_tasks) IS DISTINCT FROM 'array' THEN
      RETURN '{"code":"invalid"}'::jsonb;
    END IF;
    IF jsonb_array_length(p_expected_tasks) > 1000 OR EXISTS (
      SELECT FROM jsonb_array_elements(p_expected_tasks) entry(value)
      WHERE CASE WHEN jsonb_typeof(entry.value) <> 'object' THEN true
        ELSE NOT (entry.value ?& ARRAY['id', 'department'])
          OR entry.value - ARRAY['id', 'department'] <> '{}'::jsonb
          OR jsonb_typeof(entry.value->'id') <> 'string' OR entry.value->>'id' !~ '^[1-9][0-9]{0,18}$'
          OR NOT pg_input_is_valid(entry.value->>'id', 'bigint')
          OR jsonb_typeof(entry.value->'department') NOT IN ('string', 'null')
      END
    ) THEN
      RETURN '{"code":"invalid"}'::jsonb;
    END IF;
    IF to_regprocedure('public.rpc_get_project_tasks(text)') IS NULL
      OR to_regprocedure('public.rpc_delete_task_project(text,jsonb)') IS NULL THEN
      RETURN '{"code":"unavailable"}'::jsonb;
    END IF;

    -- Exclude new writes and outstanding row locks before taking the project
    -- snapshot. Plain task reads can continue.
    LOCK TABLE public.bb_tasks IN EXCLUSIVE MODE;
    project_tasks := public.rpc_get_project_tasks(p_project_name);
    IF project_tasks IS DISTINCT FROM p_expected_tasks THEN RETURN '{"code":"project_changed"}'::jsonb; END IF;
    IF NOT can_manage_all AND (project_tasks = '[]'::jsonb OR EXISTS (
      SELECT FROM jsonb_array_elements(project_tasks) entry(value)
      WHERE public.bb_task_brief_department(entry.value->>'department') <> actor_department
    )) THEN
      RETURN '{"code":"forbidden"}'::jsonb;
    END IF;
    RETURN public.rpc_delete_task_project(p_project_name, p_expected_tasks);
  END IF;

  -- Match the lock order of legacy project deletion, and take the same parent
  -- row lock used to serialize writes with child mutations and completion.
  LOCK TABLE public.bb_tasks IN ROW EXCLUSIVE MODE;
  IF p_action <> 'task_parent_create' THEN
    SELECT t.* INTO task FROM public.bb_tasks t WHERE t.id = p_task_id::bigint FOR UPDATE;
    IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;
    source_project := public.bb_task_brief_project(task);
    IF NOT can_manage_all AND actor_department <>
      public.bb_task_brief_department(coalesce(nullif(btrim(task.department), ''), source_project)) THEN
      RETURN '{"code":"forbidden"}'::jsonb;
    END IF;
    IF p_action = 'task_parent_delete' THEN
      DELETE FROM public.bb_tasks WHERE id = task.id;
      IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;
      RETURN jsonb_build_object('deleted', true, 'id', task.id::text);
    END IF;
    IF NOT (to_jsonb(task) @> p_expected) THEN
      RETURN jsonb_build_object('saved', false, 'task', public.bb_task_brief_parent_dto(task, true));
    END IF;
  ELSE
    fingerprint := sha256(convert_to(p_patch::text, 'UTF8'));
    PERFORM pg_advisory_xact_lock(hashtextextended(jsonb_build_array(actor.ic, p_request_id)::text, 1963133));
    SELECT q.* INTO prior_request FROM public.bb_parent_task_create_requests q
    WHERE q.actor_ic = actor.ic AND q.request_id = p_request_id;
    IF FOUND THEN
      IF prior_request.payload_hash <> fingerprint THEN RETURN '{"code":"conflict"}'::jsonb; END IF;
      SELECT t.* INTO task FROM public.bb_tasks t WHERE t.id = prior_request.task_id FOR SHARE;
      IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;
      IF NOT can_manage_all AND actor_department <>
        public.bb_task_brief_department(coalesce(nullif(btrim(task.department), ''), public.bb_task_brief_project(task))) THEN
        RETURN '{"code":"forbidden"}'::jsonb;
      END IF;
      RETURN jsonb_build_object('task', public.bb_task_brief_parent_dto(task, true));
    END IF;
  END IF;

  candidate := jsonb_populate_record(task, p_patch);
  IF p_patch ? 'department' THEN
    candidate.department := coalesce(nullif(public.bb_task_brief_department(candidate.department), ''),
      CASE WHEN can_manage_all AND lower(btrim(candidate.department)) = 'general' THEN 'general' END);
    IF candidate.department IS NULL THEN RETURN '{"code":"invalid"}'::jsonb; END IF;
  END IF;
  target_project := public.bb_task_brief_project(candidate);
  target_department := public.bb_task_brief_department(coalesce(nullif(btrim(candidate.department), ''), target_project));
  IF NOT can_manage_all AND target_department <> actor_department THEN
    RETURN '{"code":"forbidden"}'::jsonb;
  END IF;
  IF target_project IS NOT NULL AND (target_project IS DISTINCT FROM source_project OR candidate.department IS DISTINCT FROM task.department) THEN
    -- Serialize protected writes that put a task into the same project.
    PERFORM pg_advisory_xact_lock(hashtextextended(lower(target_project), 4639407));
    IF NOT can_manage_all AND (
      public.bb_task_brief_department(target_project) NOT IN ('', actor_department)
      OR EXISTS (
        SELECT FROM public.bb_tasks t
        WHERE lower(public.bb_task_brief_project(t)) = lower(target_project)
          AND t.id IS DISTINCT FROM task.id
          AND public.bb_task_brief_department(coalesce(nullif(btrim(t.department), ''), target_project)) <> actor_department
      )
    ) THEN
      RETURN '{"code":"forbidden"}'::jsonb;
    END IF;
  END IF;

  IF p_patch ? 'assignee_ic' THEN
    assignment_keys := string_to_array(p_patch->>'assignee_ic', ',');
    IF cardinality(assignment_keys) > 30 THEN RETURN '{"code":"invalid"}'::jsonb; END IF;
    FOREACH assignment_key IN ARRAY coalesce(assignment_keys, '{}'::text[]) LOOP
      assignment_key := btrim(assignment_key);
      BEGIN
        -- Prefer the member ID. A shared email by itself can only resolve a
        -- member when exactly one active profile matches it.
        SELECT m.* INTO STRICT assignee FROM public.bb_members m
        WHERE (m.ic = assignment_key OR (lower(m.email) = lower(assignment_key)
            AND NOT EXISTS (SELECT FROM public.bb_members account WHERE account.ic = assignment_key)))
          AND lower(m.ic) NOT LIKE 'archived\_%'
          AND lower(btrim(coalesce(m.rank, ''))) <> 'deleted'
          AND lower(btrim(coalesce(m.department, ''))) NOT IN ('deleted', 'archived_deleted')
        FOR SHARE;
      EXCEPTION WHEN no_data_found OR too_many_rows THEN
        RETURN '{"code":"invalid"}'::jsonb;
      END;
      IF public.bb_task_brief_department(assignee.department) = ''
        AND lower(btrim(coalesce(nullif(assignee.att_section, ''), assignee.section, ''))) NOT IN ('officer', 'nco')
        AND lower(btrim(coalesce(assignee.rank, ''))) NOT IN ('officer', 'captain', 'honarary captain', 'honorary captain',
          'lieutenant', 'chaplain', 'warrant officer', 'instructor', 'staff sergeant', 'sergeant', 'corporal', 'lance corporal')
        AND coalesce(public.rpc_get_user_role(lower(btrim(coalesce(nullif(assignee.email, ''), split_part(assignee.ic, '__', 1)))))
          ->>'role', '') NOT IN ('admin', 'super_admin') THEN
        RETURN '{"code":"invalid"}'::jsonb;
      END IF;
      IF NOT (assignee.ic = ANY(assignment_ids)) THEN
        assignment_ids := array_append(assignment_ids, assignee.ic);
        assignment_names := array_append(assignment_names, assignee.name);
      END IF;
    END LOOP;
    candidate.assignee_ic := nullif(array_to_string(assignment_ids, ','), '');
    candidate.assignee_name := nullif(array_to_string(assignment_names, ', '), '');
  END IF;

  SELECT CASE WHEN pg_input_is_valid(raw.value, 'jsonb') THEN raw.value::jsonb END INTO project_statuses
  FROM public.bb_config c
  CROSS JOIN LATERAL (SELECT to_jsonb(c.value) #>> '{}' AS value) raw
  WHERE c.key = 'bb_project_statuses'
  FOR SHARE OF c;

  IF p_action = 'task_parent_create' OR (p_patch ? 'status' AND candidate.status IS DISTINCT FROM task.status) THEN
    target_status := lower(btrim(coalesce(candidate.status, 'todo')));
    SELECT lower(btrim(coalesce(nullif(item->>'id', ''), item->>'key'))) INTO configured_status
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(project_statuses->lower(target_project)) = 'array'
        THEN project_statuses->lower(target_project) ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS statuses(item, position)
    WHERE target_status IN (lower(btrim(coalesce(nullif(item->>'id', ''), item->>'key'))), lower(btrim(item->>'label')))
    ORDER BY (lower(btrim(coalesce(nullif(item->>'id', ''), item->>'key'))) = target_status) DESC NULLS LAST, position
    LIMIT 1;
    candidate.status := coalesce(configured_status, CASE WHEN target_status IN ('done', 'complete') THEN 'completed' ELSE target_status END);
    IF configured_status IS NULL AND candidate.status NOT IN ('planning', 'todo', 'inprogress', 'inreview', 'completed') THEN
      RETURN '{"code":"invalid"}'::jsonb;
    END IF;
  END IF;

  IF p_action = 'task_parent_create' THEN
    INSERT INTO public.bb_tasks(title, description, department, project_name, status, priority, due_date, estimate,
      assignee_ic, assignee_name, creator_ic, creator_name)
    VALUES (candidate.title, candidate.description, candidate.department, candidate.project_name, candidate.status,
      coalesce(candidate.priority, 'medium'), candidate.due_date, candidate.estimate,
      candidate.assignee_ic, candidate.assignee_name, actor.ic, actor.name)
    RETURNING * INTO task;
    INSERT INTO public.bb_parent_task_create_requests(actor_ic, request_id, payload_hash, task_id)
    VALUES (actor.ic, p_request_id, fingerprint, task.id);
    RETURN jsonb_build_object('task', public.bb_task_brief_parent_dto(task, true));
  END IF;

  IF (candidate.status IS DISTINCT FROM task.status OR target_project IS DISTINCT FROM source_project)
    AND public.task_status_is_complete(to_jsonb(candidate), project_statuses)
    AND EXISTS (
      SELECT FROM public.bb_task_subtasks s WHERE s.parent_task_id = task.id
        AND NOT public.task_status_is_complete(jsonb_build_object('status', s.status, 'project_name', target_project), project_statuses)
    ) THEN
    RETURN '{"code":"completion_required"}'::jsonb;
  END IF;
  UPDATE public.bb_tasks SET title = candidate.title, description = candidate.description, department = candidate.department,
    project_name = candidate.project_name, status = candidate.status, priority = candidate.priority, due_date = candidate.due_date,
    estimate = candidate.estimate, assignee_ic = candidate.assignee_ic, assignee_name = candidate.assignee_name,
    updated_at = statement_timestamp()
  WHERE id = task.id RETURNING * INTO task;
  -- Some older schemas store an additional assignee email. Clear it only when
  -- present, leaving the same function usable with schemas that omit the column.
  IF p_patch ? 'assignee_ic' AND to_jsonb(task)->>'assignee_email' IS NOT NULL THEN
    UPDATE public.bb_tasks SET assignee_email = NULL WHERE id = task.id RETURNING * INTO task;
  END IF;
  RETURN jsonb_build_object('saved', true, 'task', public.bb_task_brief_parent_dto(task, true));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_portal_task_parent_write(text, text, text, text, uuid, jsonb, jsonb, text, jsonb)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_portal_task_parent_write(text, text, text, text, uuid, jsonb, jsonb, text, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
