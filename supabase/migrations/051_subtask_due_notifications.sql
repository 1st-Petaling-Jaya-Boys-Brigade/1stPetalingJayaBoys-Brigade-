BEGIN;

-- Both scheduled jobs use the same source so a subtask is evaluated independently
-- of the parent’s completion or due date while inheriting the parent’s project.
CREATE VIEW public.bb_task_due_sources AS
  SELECT t.title, t.department, t.due_date::text AS due_date, to_jsonb(t) AS data
  FROM public.bb_tasks t
  WHERE t.due_date IS NOT NULL
  UNION ALL
  SELECT s.title, p.department, s.due_date::text,
    to_jsonb(s) || jsonb_build_object(
      'project_name', public.bb_task_brief_project(p),
      'department', p.department,
      'parent_title', p.title
    )
  FROM public.bb_task_subtasks s
  JOIN public.bb_tasks p ON p.id = s.parent_task_id
  WHERE s.due_date IS NOT NULL;

REVOKE ALL ON public.bb_task_due_sources FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.bb_task_due_sources TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_weekly_task_summary(p_week_start date)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH config AS (
    SELECT (SELECT value::jsonb FROM public.bb_config WHERE key = 'bb_project_statuses') AS statuses
  ), due_tasks AS (
    SELECT t.title, task.data,
      coalesce(
        nullif(btrim(task.data->>'project_name'), ''),
        nullif(btrim(task.data->>'project'), ''),
        nullif(btrim(substring(task.data->>'description' FROM '(?i)\[Project:\s*([^]|]+)')), ''),
        CASE lower(t.department)
          WHEN 'department_nco' THEN 'Department NCO'
          WHEN 'secretariat' THEN 'Secretariat'
          WHEN 'logistics' THEN 'Logistics'
          WHEN 'media' THEN 'Media'
          WHEN 'hq' THEN 'HQ'
          WHEN 'officer' THEN 'Officers'
          WHEN 'officers' THEN 'Officers'
          ELSE 'No project'
        END
      ) AS project,
      CASE WHEN task.due_day ~ '^\d{4}-\d{2}-\d{2}$'
        AND pg_input_is_valid(task.due_day, 'date') THEN task.due_day::date END AS due_date
    FROM public.bb_task_due_sources t
    CROSS JOIN config
    CROSS JOIN LATERAL (SELECT t.data AS data, left(t.due_date::text, 10) AS due_day) task
    WHERE t.due_date IS NOT NULL
      AND nullif(btrim(t.title), '') IS NOT NULL
      AND nullif(task.data->>'id', '') IS NOT NULL
      AND left(task.data->>'id', 5) <> 'temp_'
      AND NOT public.task_status_is_complete(task.data, config.statuses)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'project', task.project,
    'title', task.title,
    'id', task.data->>'id',
    'parent_id', task.data->>'parent_task_id',
    'parent_title', task.data->>'parent_title',
    'due_date', task.due_date,
    'assignee', coalesce(names.display_names, member.display_names, 'Unassigned')
  ) ORDER BY lower(task.project), task.due_date, lower(task.title), task.project), '[]'::jsonb)
  FROM due_tasks task
  LEFT JOIN LATERAL (
    SELECT string_agg(btrim(value), ', ' ORDER BY position) AS display_names
    FROM regexp_split_to_table(coalesce(nullif(task.data->>'assignee_name', ''), task.data->>'assignee', ''), ',')
      WITH ORDINALITY AS part(value, position)
    WHERE value ~ '[[:alpha:]]' AND value NOT LIKE '%@%'
      AND lower(btrim(value)) NOT IN ('unassigned', 'none')
  ) names ON true
  LEFT JOIN LATERAL (
    SELECT string_agg(DISTINCT btrim(m.name), ', ' ORDER BY btrim(m.name)) AS display_names
    FROM regexp_split_to_table(concat_ws(',', task.data->>'assignee_ic', task.data->>'assignee_email'), ',') AS member_key(value)
    JOIN public.bb_members m ON lower(m.ic) = lower(btrim(member_key.value))
      OR lower(m.email) = lower(btrim(member_key.value))
    WHERE btrim(member_key.value) <> '' AND m.name ~ '[[:alpha:]]' AND m.name NOT LIKE '%@%'
      AND names.display_names IS NULL
  ) member ON true
  WHERE extract(isodow FROM p_week_start) = 6
    AND task.due_date <= p_week_start + 6;
$$;

REVOKE ALL ON FUNCTION public.rpc_weekly_task_summary(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_weekly_task_summary(date) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_task_reminder_assignments()
RETURNS jsonb
LANGUAGE sql STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH config AS (
    SELECT
      (SELECT value::jsonb FROM public.bb_config WHERE key = 'bb_project_statuses') AS statuses,
      (statement_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS today_date
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'assignee_ic', task.data->>'assignee_ic',
    'assignee_email', task.data->>'assignee_email',
    'assignee_name', coalesce(nullif(task.data->>'assignee_name', ''), task.data->>'assignee'),
    'due_day', task.due_day,
    'reminder_kind', CASE
      WHEN task.due_day::date < config.today_date THEN 'overdue'
      ELSE 'due_soon'
    END
  )), '[]'::jsonb)
  FROM public.bb_task_due_sources t
  CROSS JOIN config
  CROSS JOIN LATERAL (SELECT t.data AS data, left(t.due_date::text, 10) AS due_day) task
  WHERE t.due_date IS NOT NULL
    AND task.due_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND pg_input_is_valid(task.due_day, 'date')
    AND task.due_day::date <= (config.today_date + 2)
    AND nullif(task.data->>'id', '') IS NOT NULL
    AND left(task.data->>'id', 5) <> 'temp_'
    AND NOT public.task_status_is_complete(task.data, config.statuses);
$$;

REVOKE EXECUTE ON FUNCTION public.rpc_task_reminder_assignments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_task_reminder_assignments() TO service_role;

COMMIT;
