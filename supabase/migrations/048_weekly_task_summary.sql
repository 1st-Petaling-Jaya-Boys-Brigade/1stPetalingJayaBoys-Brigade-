BEGIN;

-- Only the summary job's service role can read this cross-project view.
CREATE FUNCTION public.rpc_weekly_task_summary(p_week_start date)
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
    FROM public.bb_tasks t
    CROSS JOIN config
    CROSS JOIN LATERAL (SELECT to_jsonb(t) AS data, left(t.due_date::text, 10) AS due_day) task
    WHERE t.due_date IS NOT NULL
      AND nullif(btrim(t.title), '') IS NOT NULL
      AND nullif(task.data->>'id', '') IS NOT NULL
      AND left(task.data->>'id', 5) <> 'temp_'
      AND NOT public.task_status_is_complete(task.data, config.statuses)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'project', task.project,
    'title', task.title,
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

-- An accepted or uncertain send must never be retried automatically.
CREATE TABLE public.bb_weekly_task_summary_deliveries (
  week_start date PRIMARY KEY CHECK (extract(isodow FROM week_start) = 6),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'queued', 'rejected', 'unknown')),
  message_id text
);

ALTER TABLE public.bb_weekly_task_summary_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bb_weekly_task_summary_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.bb_weekly_task_summary_deliveries TO service_role;

-- Supabase Cron uses UTC by default. Saturday 00:00 UTC is Saturday 08:00 MYT.
-- An installation without both Vault entries makes no HTTP request.
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

SELECT cron.schedule('weekly-task-summary', '0 0 * * 6', $job$
  SELECT net.http_post(
    url := endpoint.decrypted_secret,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Weekly-Task-Summary-Key', auth.decrypted_secret),
    body := '{"dryRun":false}'::jsonb,
    timeout_milliseconds := 25000
  )
  FROM (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'weekly_task_summary_endpoint' LIMIT 1) endpoint
  CROSS JOIN (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'weekly_task_summary_job_key' LIMIT 1) auth
  WHERE endpoint.decrypted_secret LIKE 'https://%/functions/v1/weekly-task-summary'
    AND length(auth.decrypted_secret) >= 32;
$job$);

NOTIFY pgrst, 'reload schema';
COMMIT;
