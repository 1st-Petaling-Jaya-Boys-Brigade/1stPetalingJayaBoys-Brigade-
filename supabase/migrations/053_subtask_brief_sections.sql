BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.bb_task_subtasks
  ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachments) = 'array'),
  ADD COLUMN IF NOT EXISTS links jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(links) = 'array');

CREATE TABLE IF NOT EXISTS public.bb_task_subtask_storage_deletions (
  bucket_id text NOT NULL CHECK (bucket_id IN ('resources', 'gallery')),
  object_path text NOT NULL CHECK (object_path ~ '^tasks/[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}/[0-9]{13}_[a-zA-Z0-9._-]+$'),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  PRIMARY KEY (bucket_id, object_path)
);
ALTER TABLE public.bb_task_subtask_storage_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bb_task_subtask_storage_deletions FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.bb_task_subtask_storage_deletions TO service_role;
CREATE INDEX IF NOT EXISTS bb_task_subtask_storage_pending
ON public.bb_task_subtask_storage_deletions (next_attempt_at) WHERE deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.bb_queue_removed_subtask_files()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  retained jsonb := CASE WHEN TG_OP = 'DELETE' THEN '[]'::jsonb ELSE NEW.attachments END;
BEGIN
  INSERT INTO public.bb_task_subtask_storage_deletions (bucket_id, object_path)
  SELECT removed->>'bucket', removed->>'path'
  FROM jsonb_array_elements(OLD.attachments) AS removed
  WHERE removed->>'bucket' IN ('resources', 'gallery')
    AND removed->>'path' ~ ('^tasks/' || OLD.id::text || '/[0-9]{13}_[a-zA-Z0-9._-]+$')
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(retained) item
      WHERE item->>'bucket' = removed->>'bucket' AND item->>'path' = removed->>'path'
    )
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bb_queue_removed_subtask_files() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS bb_queue_removed_subtask_files ON public.bb_task_subtasks;
CREATE TRIGGER bb_queue_removed_subtask_files AFTER UPDATE OF attachments OR DELETE ON public.bb_task_subtasks
FOR EACH ROW EXECUTE FUNCTION public.bb_queue_removed_subtask_files();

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
  ) || CASE WHEN p_include_description THEN jsonb_build_object(
    'description', (p_child).description, 'attachments', (p_child).attachments, 'links', (p_child).links
  ) ELSE '{}'::jsonb END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_portal_task_child_content(
  p_actor_id text, p_token_hash text, p_task_id text, p_section text, p_items jsonb, p_expected jsonb
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  access_result jsonb;
  actor public.bb_members%rowtype;
  parent public.bb_tasks%rowtype;
  child public.bb_task_subtasks%rowtype;
  member_role jsonb;
  saved_items jsonb;
BEGIN
  IF p_task_id IS NULL OR p_task_id !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
    OR p_section IS NULL OR p_section NOT IN ('attachments', 'links')
    OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_typeof(p_expected) IS DISTINCT FROM 'array' THEN
    RETURN '{"code":"invalid"}'::jsonb;
  END IF;
  IF jsonb_array_length(p_items) > 32 OR octet_length(p_items::text) > 32000 THEN
    RETURN '{"code":"invalid"}'::jsonb;
  END IF;

  access_result := public.rpc_portal_task_brief_session('task_brief', p_actor_id, p_token_hash, p_task_id);
  IF access_result ? 'code' THEN RETURN access_result; END IF;
  SELECT m.* INTO STRICT actor FROM public.bb_members m WHERE m.ic = p_actor_id;
  SELECT t.* INTO parent FROM public.bb_tasks t WHERE t.id = (access_result->'task'->>'parent_task_id')::bigint FOR SHARE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;

  IF public.bb_task_brief_department(actor.department) <>
      public.bb_task_brief_department(coalesce(nullif(parent.department, ''), public.bb_task_brief_project(parent)))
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

  SELECT s.* INTO child FROM public.bb_task_subtasks s WHERE s.id = p_task_id::uuid AND s.parent_task_id = parent.id FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;

  saved_items := CASE p_section WHEN 'attachments' THEN child.attachments ELSE child.links END;
  IF saved_items = p_items THEN
    RETURN jsonb_build_object('saved', true, 'task', public.bb_task_brief_child_dto(child, parent, true));
  END IF;
  IF saved_items <> p_expected THEN
    RETURN jsonb_build_object('saved', false, 'task', public.bb_task_brief_child_dto(child, parent, true));
  END IF;
  IF p_section = 'attachments' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) item
    WHERE coalesce(item->>'bucket' IN ('resources', 'gallery'), false) IS FALSE
       OR coalesce(item->>'path' ~ ('^tasks/' || child.id::text || '/[0-9]{13}_[a-zA-Z0-9._-]+$'), false) IS FALSE
       OR EXISTS (SELECT 1 FROM public.bb_task_subtask_storage_deletions q
         WHERE q.bucket_id = item->>'bucket' AND q.object_path = item->>'path')
  ) THEN RETURN '{"code":"invalid"}'::jsonb; END IF;

  UPDATE public.bb_task_subtasks s SET
    attachments = CASE p_section WHEN 'attachments' THEN p_items ELSE s.attachments END,
    links = CASE p_section WHEN 'links' THEN p_items ELSE s.links END,
    updated_at = statement_timestamp()
  WHERE s.id = child.id RETURNING * INTO child;
  RETURN jsonb_build_object('saved', true, 'task', public.bb_task_brief_child_dto(child, parent, true));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_portal_task_child_content(text, text, text, text, jsonb, jsonb)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_portal_task_child_content(text, text, text, text, jsonb, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
