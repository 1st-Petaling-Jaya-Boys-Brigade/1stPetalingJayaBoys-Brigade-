BEGIN;
SET LOCAL lock_timeout = '5s';

-- Apply alongside the legacy parent-write cutover in production. The foreign key
-- cascades a parent deletion even while the Edge feature flag is off.
CREATE TABLE IF NOT EXISTS public.bb_task_subtasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_task_id bigint NOT NULL REFERENCES public.bb_tasks(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (btrim(title) <> ''),
  description text,
  status text NOT NULL DEFAULT 'todo',
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  due_date date,
  estimate text,
  assignee_ic text,
  assignee_name text,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  legacy_id text,
  UNIQUE (parent_task_id, legacy_id)
);

CREATE INDEX IF NOT EXISTS bb_task_subtasks_parent_list ON public.bb_task_subtasks (parent_task_id, created_at, id);
CREATE INDEX IF NOT EXISTS bb_task_subtasks_list ON public.bb_task_subtasks (created_at, id);

ALTER TABLE public.bb_task_subtasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bb_task_subtasks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bb_task_subtasks TO service_role;

-- Keep the source checklist rows for old clients and for reconciliation before
-- cutover. A replay of the initial import does not overwrite edited children.
WITH config_rows AS (
  SELECT substring(c.key FROM '^bb_task_subtasks_([1-9][0-9]{0,18})$') AS parent_id,
    to_jsonb(c.value) #>> '{}' AS raw_value, c.updated_at
  FROM public.bb_config c
  WHERE c.key LIKE 'bb\_task\_subtasks\_%'
), checklists AS (
  SELECT t.id AS parent_task_id,
    CASE WHEN pg_input_is_valid(config.raw_value, 'jsonb') THEN config.raw_value::jsonb END AS items,
    config.updated_at
  FROM config_rows config
  JOIN public.bb_tasks t ON t.id = CASE WHEN pg_input_is_valid(config.parent_id, 'bigint') THEN config.parent_id::bigint END
), legacy_items AS (
  SELECT list.parent_task_id, item->>'id' AS legacy_id, item, list.updated_at, item_order
  FROM checklists list
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(list.items) = 'array' THEN list.items ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS checklist(item, item_order)
  WHERE jsonb_typeof(item->'id') = 'string' AND item->>'id' ~ '^[a-zA-Z0-9_-]{1,120}$'
), legacy_rows AS (
  SELECT DISTINCT ON (parent_task_id, legacy_id)
    parent_task_id, legacy_id, item, updated_at,
    CASE WHEN item->>'created_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      AND pg_input_is_valid(item->>'created_at', 'timestamptz') THEN (item->>'created_at')::timestamptz END AS created_at,
    CASE WHEN item->>'completed_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
      AND pg_input_is_valid(item->>'completed_at', 'timestamptz') THEN (item->>'completed_at')::timestamptz END AS completed_at
  FROM legacy_items
  ORDER BY parent_task_id, legacy_id, item_order DESC
)
INSERT INTO public.bb_task_subtasks (parent_task_id, legacy_id, title, status, created_at, completed_at)
SELECT parent_task_id, legacy_id,
  CASE WHEN jsonb_typeof(item->'text') = 'string' AND nullif(btrim(item->>'text'), '') IS NOT NULL
    THEN item->>'text' ELSE 'Sub-task' END,
  CASE WHEN item->'completed' = 'true'::jsonb THEN 'completed' ELSE 'todo' END,
  coalesce(created_at, updated_at, statement_timestamp()),
  CASE WHEN item->'completed' = 'true'::jsonb THEN completed_at END
FROM legacy_rows
ON CONFLICT (parent_task_id, legacy_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.bb_task_brief_department(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN dept IN ('department_nco', 'nco') OR dept LIKE '%department nco%' OR dept LIKE '%dept nco%' THEN 'department_nco'
    WHEN dept LIKE '%officer%' THEN 'officers'
    WHEN dept LIKE '%secretariat%' THEN 'secretariat'
    WHEN dept LIKE '%logistics%' THEN 'logistics'
    WHEN dept LIKE '%media%' THEN 'media'
    WHEN dept LIKE '%hq%' THEN 'hq'
    ELSE ''
  END
  FROM (SELECT lower(regexp_replace(coalesce(p_value, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g')) AS dept) normalized;
$$;

CREATE OR REPLACE FUNCTION public.bb_task_brief_project(p_parent public.bb_tasks)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT coalesce(
    nullif(btrim((p_parent).project_name), ''),
    nullif(btrim(to_jsonb(p_parent)->>'project'), ''),
    nullif(btrim((regexp_match((p_parent).description, '\[Project:\s*([^\]|]+)', 'i'))[1]), ''),
    CASE lower((p_parent).department)
      WHEN 'department_nco' THEN 'Department NCO'
      WHEN 'secretariat' THEN 'Secretariat'
      WHEN 'logistics' THEN 'Logistics'
      WHEN 'media' THEN 'Media'
      WHEN 'hq' THEN 'HQ'
      WHEN 'officer' THEN 'Officers'
      WHEN 'officers' THEN 'Officers'
    END
  );
$$;

CREATE OR REPLACE FUNCTION public.bb_task_brief_parent_dto(p_parent public.bb_tasks, p_include_description boolean)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', (p_parent).id::text, 'parent_task_id', NULL, 'title', (p_parent).title,
    'department', (p_parent).department, 'project_name', public.bb_task_brief_project(p_parent),
    'status', (p_parent).status, 'priority', (p_parent).priority, 'due_date', (p_parent).due_date,
    'estimate', (p_parent).estimate, 'estimated_hours', data->'estimated_hours',
    'assignee_ic', (p_parent).assignee_ic, 'assignee_name', data->'assignee_name',
    'assignee_email', data->'assignee_email', 'assignee', data->'assignee',
    'creator_name', (p_parent).creator_name, 'creator_ic', (p_parent).creator_ic,
    'created_at', (p_parent).created_at, 'completed_at', (p_parent).completed_at, 'updated_at', (p_parent).updated_at
  ) || CASE WHEN p_include_description THEN jsonb_build_object('description', (p_parent).description) ELSE '{}'::jsonb END
  FROM (SELECT to_jsonb(p_parent) AS data) row_data;
$$;

CREATE OR REPLACE FUNCTION public.bb_task_brief_child_dto(
  p_child public.bb_task_subtasks, p_parent public.bb_tasks, p_include_description boolean
)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', (p_child).id::text, 'parent_task_id', (p_child).parent_task_id::text, 'title', (p_child).title,
    'department', (p_parent).department, 'project_name', public.bb_task_brief_project(p_parent),
    'status', (p_child).status, 'priority', (p_child).priority, 'due_date', (p_child).due_date,
    'estimate', (p_child).estimate, 'assignee_ic', (p_child).assignee_ic, 'assignee_name', (p_child).assignee_name,
    'created_at', (p_child).created_at, 'completed_at', (p_child).completed_at, 'updated_at', (p_child).updated_at
  ) || CASE WHEN p_include_description THEN jsonb_build_object('description', (p_child).description) ELSE '{}'::jsonb END;
$$;

-- Callable only by the Edge service after its portal session and member checks.
-- The transaction locks the parent through a child write and the child through a
-- compare-and-save, so a move, cascade, or competing edit cannot invalidate the check.
CREATE OR REPLACE FUNCTION public.rpc_portal_task_brief(
  p_action text, p_actor_id text, p_actor_email text, p_task_id text DEFAULT NULL,
  p_parent_id bigint DEFAULT NULL, p_offset integer DEFAULT 0, p_limit integer DEFAULT 100,
  p_patch jsonb DEFAULT '{}'::jsonb, p_expected jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  actor public.bb_members%rowtype;
  parent public.bb_tasks%rowtype;
  child public.bb_task_subtasks%rowtype;
  member_role jsonb;
  actor_department text;
  parent_id bigint := p_parent_id;
  child_id uuid;
  project_name text;
  project_statuses jsonb;
  configured_status text;
  next_status text;
  completion timestamptz;
  assignment_id text;
  assignment_name text;
  mutation boolean := p_action IN ('task_child_create', 'task_child_patch', 'task_child_delete');
BEGIN
  SELECT m.* INTO actor FROM public.bb_members m
  WHERE m.ic = p_actor_id
    AND lower(btrim(coalesce(nullif(m.email, ''), split_part(m.ic, '__', 1)))) = p_actor_email
    AND lower(m.ic) NOT LIKE 'archived\_%'
    AND lower(btrim(coalesce(m.rank, ''))) <> 'deleted'
  FOR SHARE;
  actor_department := public.bb_task_brief_department(actor.department);
  IF NOT FOUND OR actor_department = '' THEN
    RETURN '{"code":"forbidden"}'::jsonb;
  END IF;

  IF p_action = 'task_children' THEN
    IF p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
      RETURN '{"code":"invalid"}'::jsonb;
    END IF;
    IF p_parent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.bb_tasks t WHERE t.id = p_parent_id) THEN
      RETURN '{"code":"missing"}'::jsonb;
    END IF;
    RETURN (
      WITH page AS (
        SELECT s.id, s.created_at, public.bb_task_brief_child_dto(s, t, false) AS dto
        FROM public.bb_task_subtasks s
        JOIN public.bb_tasks t ON t.id = s.parent_task_id
        WHERE p_parent_id IS NULL OR s.parent_task_id = p_parent_id
        ORDER BY s.created_at, s.id OFFSET p_offset LIMIT (p_limit + 1)
      ), tasks AS (
        SELECT coalesce(jsonb_agg(dto ORDER BY created_at, id), '[]'::jsonb) AS rows
        FROM (SELECT * FROM page ORDER BY created_at, id LIMIT p_limit) items
      )
      SELECT jsonb_build_object('tasks', tasks.rows, 'hasMore', (SELECT count(*) > p_limit FROM page)) FROM tasks
    );
  END IF;

  IF p_action = 'task_brief' AND p_task_id ~ '^[1-9][0-9]{0,18}$' AND pg_input_is_valid(p_task_id, 'bigint') THEN
    SELECT t.* INTO parent FROM public.bb_tasks t WHERE t.id = p_task_id::bigint;
    IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;
    RETURN jsonb_build_object('task', public.bb_task_brief_parent_dto(parent, true), 'parent', NULL);
  END IF;
  IF p_action IS NULL OR (p_action <> 'task_brief' AND NOT mutation) OR p_task_id IS NULL
      OR p_task_id !~ '^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$' THEN
    RETURN '{"code":"invalid"}'::jsonb;
  END IF;
  child_id := p_task_id::uuid;

  IF p_action = 'task_brief' THEN
    SELECT jsonb_build_object('task', public.bb_task_brief_child_dto(s, t, true),
      'parent', public.bb_task_brief_parent_dto(t, false))
      INTO member_role
    FROM public.bb_task_subtasks s
    JOIN public.bb_tasks t ON t.id = s.parent_task_id
    WHERE s.id = child_id;
    RETURN coalesce(member_role, '{"code":"missing"}'::jsonb);
  END IF;

  IF p_action <> 'task_child_create' THEN
    SELECT s.parent_task_id INTO parent_id FROM public.bb_task_subtasks s WHERE s.id = child_id;
  END IF;
  SELECT t.* INTO parent FROM public.bb_tasks t WHERE t.id = parent_id FOR SHARE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;

  project_name := public.bb_task_brief_project(parent);
  IF actor_department <> public.bb_task_brief_department(coalesce(nullif(parent.department, ''), project_name))
      AND lower(btrim(coalesce(nullif(actor.att_section, ''), actor.section, ''))) <> 'officer'
      AND lower(btrim(coalesce(actor.rank, ''))) NOT IN (
        'officer', 'captain', 'honarary captain', 'honorary captain', 'lieutenant', 'chaplain', 'warrant officer', 'instructor'
      ) THEN
    member_role := public.rpc_get_user_role(p_actor_email);
    IF NOT coalesce(member_role->>'role' = 'super_admin' OR
      (member_role->>'role' = 'admin' AND member_role->'permissions' ? 'tasks'), false) THEN
      RETURN '{"code":"forbidden"}'::jsonb;
    END IF;
  END IF;

  IF p_action = 'task_child_create' THEN
    IF nullif(btrim(p_patch->>'title'), '') IS NULL OR length(p_patch->>'title') > 300 THEN
      RETURN '{"code":"invalid"}'::jsonb;
    END IF;
    INSERT INTO public.bb_task_subtasks (id, parent_task_id, title)
    VALUES (child_id, parent.id, p_patch->>'title') ON CONFLICT (id) DO NOTHING RETURNING * INTO child;
    IF NOT FOUND THEN
      SELECT s.* INTO child FROM public.bb_task_subtasks s WHERE s.id = child_id AND s.parent_task_id = parent.id;
      IF NOT FOUND THEN RETURN '{"code":"conflict"}'::jsonb; END IF;
    END IF;
    RETURN jsonb_build_object('task', public.bb_task_brief_child_dto(child, parent, true));
  END IF;

  SELECT s.* INTO child FROM public.bb_task_subtasks s WHERE s.id = child_id AND s.parent_task_id = parent.id FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;

  IF p_action = 'task_child_delete' THEN
    DELETE FROM public.bb_task_subtasks s WHERE s.id = child_id AND s.parent_task_id = parent.id;
    IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;
    RETURN '{"deleted":true}'::jsonb;
  END IF;

  IF NOT to_jsonb(child) @> coalesce(p_expected, '{}'::jsonb) THEN
    RETURN jsonb_build_object('saved', false, 'task', public.bb_task_brief_child_dto(child, parent, true));
  END IF;

  assignment_id := child.assignee_ic;
  assignment_name := child.assignee_name;
  IF p_patch ? 'assignee_ic' THEN
    assignment_id := NULL;
    assignment_name := NULL;
    IF p_patch->>'assignee_ic' IS NOT NULL THEN
      SELECT m.ic, m.name INTO assignment_id, assignment_name
      FROM public.bb_members m
      WHERE (m.ic = p_patch->>'assignee_ic' OR lower(m.email) = lower(p_patch->>'assignee_ic'))
        AND lower(m.ic) NOT LIKE 'archived\_%'
        AND lower(btrim(coalesce(m.rank, ''))) <> 'deleted'
        AND lower(btrim(coalesce(m.department, ''))) NOT IN ('deleted', 'archived_deleted')
        AND (public.bb_task_brief_department(m.department) <> ''
          OR lower(btrim(coalesce(nullif(m.att_section, ''), m.section, ''))) IN ('officer', 'nco')
          OR lower(btrim(coalesce(m.rank, ''))) IN ('officer', 'captain', 'honarary captain', 'honorary captain',
            'lieutenant', 'chaplain', 'warrant officer', 'instructor', 'staff sergeant', 'sergeant', 'corporal', 'lance corporal'))
      ORDER BY (m.ic = p_patch->>'assignee_ic') DESC, m.ic
      LIMIT 1;
      IF NOT FOUND THEN RETURN '{"code":"invalid"}'::jsonb; END IF;
    END IF;
  END IF;

  next_status := child.status;
  completion := child.completed_at;
  IF p_patch ? 'status' THEN
    SELECT CASE WHEN pg_input_is_valid(raw.value, 'jsonb') THEN raw.value::jsonb END INTO project_statuses
    FROM public.bb_config c
    CROSS JOIN LATERAL (SELECT to_jsonb(c.value) #>> '{}' AS value) raw
    WHERE c.key = 'bb_project_statuses';
    next_status := lower(btrim(p_patch->>'status'));
    SELECT lower(btrim(coalesce(item->>'id', item->>'key'))) INTO configured_status
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(project_statuses->lower(project_name)) = 'array' THEN project_statuses->lower(project_name) ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS statuses(item, position)
    WHERE next_status IN (lower(btrim(coalesce(item->>'id', item->>'key'))), lower(btrim(item->>'label')))
    ORDER BY (lower(btrim(coalesce(item->>'id', item->>'key'))) = next_status) DESC NULLS LAST, position
    LIMIT 1;
    IF configured_status IS NOT NULL THEN
      next_status := configured_status;
    ELSIF next_status IN ('complete', 'done') THEN
      next_status := 'completed';
    ELSIF next_status IS NULL OR next_status NOT IN ('planning', 'todo', 'inprogress', 'inreview', 'completed') THEN
      RETURN '{"code":"invalid"}'::jsonb;
    END IF;

    IF next_status IS DISTINCT FROM child.status THEN
      IF NOT public.task_status_is_complete(jsonb_build_object('status', next_status, 'project_name', project_name), project_statuses) THEN
        completion := NULL;
      ELSIF NOT public.task_status_is_complete(jsonb_build_object('status', child.status, 'project_name', project_name), project_statuses) THEN
        completion := statement_timestamp();
      END IF;
    END IF;
  END IF;

  UPDATE public.bb_task_subtasks s SET
    title = coalesce(p_patch->>'title', s.title),
    description = CASE WHEN p_patch ? 'description' THEN p_patch->>'description' ELSE s.description END,
    status = next_status,
    priority = coalesce(p_patch->>'priority', s.priority),
    due_date = CASE WHEN p_patch ? 'due_date' THEN (p_patch->>'due_date')::date ELSE s.due_date END,
    estimate = CASE WHEN p_patch ? 'estimate' THEN p_patch->>'estimate' ELSE s.estimate END,
    assignee_ic = assignment_id,
    assignee_name = assignment_name,
    completed_at = completion,
    updated_at = statement_timestamp()
  WHERE s.id = child_id AND s.parent_task_id = parent.id RETURNING * INTO child;
  RETURN jsonb_build_object('saved', true, 'task', public.bb_task_brief_child_dto(child, parent, true));
END;
$$;

-- Verify the session inside the same request as the task lookup. This allows
-- invocation from the Edge Function without expanding its base table grants.
CREATE OR REPLACE FUNCTION public.rpc_portal_task_brief_session(
  p_action text, p_actor_id text, p_token_hash text, p_task_id text DEFAULT NULL,
  p_parent_id bigint DEFAULT NULL, p_offset integer DEFAULT 0, p_limit integer DEFAULT 100,
  p_patch jsonb DEFAULT '{}'::jsonb, p_expected jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor_email text;
  blocked_text text;
  blocked_list jsonb;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN '{"code":"unauthenticated"}'::jsonb;
  END IF;
  SELECT lower(btrim(session.email)) INTO actor_email
  FROM public.bb_portal_push_sessions session
  WHERE session.token_hash = p_token_hash AND session.expires_at > statement_timestamp()
  FOR SHARE;
  IF NOT FOUND OR coalesce(actor_email, '') = '' THEN RETURN '{"code":"unauthenticated"}'::jsonb; END IF;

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
  RETURN public.rpc_portal_task_brief(
    p_action, p_actor_id, actor_email, p_task_id, p_parent_id, p_offset, p_limit, p_patch, p_expected
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bb_task_brief_department(text), public.bb_task_brief_project(public.bb_tasks),
  public.bb_task_brief_parent_dto(public.bb_tasks, boolean),
  public.bb_task_brief_child_dto(public.bb_task_subtasks, public.bb_tasks, boolean),
  public.rpc_portal_task_brief(text, text, text, text, bigint, integer, integer, jsonb, jsonb),
  public.rpc_portal_task_brief_session(text, text, text, text, bigint, integer, integer, jsonb, jsonb)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bb_task_brief_department(text), public.bb_task_brief_project(public.bb_tasks),
  public.bb_task_brief_parent_dto(public.bb_tasks, boolean),
  public.bb_task_brief_child_dto(public.bb_task_subtasks, public.bb_tasks, boolean),
  public.rpc_portal_task_brief(text, text, text, text, bigint, integer, integer, jsonb, jsonb),
  public.rpc_portal_task_brief_session(text, text, text, text, bigint, integer, integer, jsonb, jsonb)
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
