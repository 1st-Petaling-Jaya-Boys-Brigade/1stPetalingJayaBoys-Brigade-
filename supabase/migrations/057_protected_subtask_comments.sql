BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.bb_task_subtasks ADD COLUMN IF NOT EXISTS comments jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(comments) = 'array');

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
    'description', (p_child).description, 'attachments', (p_child).attachments,
    'links', (p_child).links, 'comments', (p_child).comments
  ) ELSE '{}'::jsonb END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_portal_task_child_comment(
  p_actor_id text, p_token_hash text, p_task_id text, p_operation text, p_comment_id text, p_text text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  auth_result jsonb;
  actor public.bb_members%rowtype;
  parent public.bb_tasks%rowtype;
  child public.bb_task_subtasks%rowtype;
  actor_email text;
  member_role jsonb;
  can_moderate boolean;
  previous jsonb;
  items jsonb;
BEGIN
  IF p_task_id IS NULL OR p_task_id !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
    OR p_operation IS NULL OR p_operation NOT IN ('add', 'edit', 'delete')
    OR p_comment_id IS NULL OR p_comment_id !~ '^cmt_[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$'
    OR (p_operation <> 'delete' AND (nullif(btrim(p_text), '') IS NULL OR length(p_text) > 2000)) THEN
    RETURN '{"code":"invalid"}'::jsonb;
  END IF;

  auth_result := public.rpc_portal_task_brief_session('task_brief', p_actor_id, p_token_hash, p_task_id);
  IF auth_result ? 'code' THEN RETURN auth_result; END IF;
  SELECT * INTO STRICT actor FROM public.bb_members WHERE ic = p_actor_id FOR SHARE;
  SELECT * INTO parent FROM public.bb_tasks WHERE id = (auth_result->'task'->>'parent_task_id')::bigint FOR SHARE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;
  actor_email := lower(btrim(coalesce(nullif(actor.email, ''), split_part(actor.ic, '__', 1))));
  member_role := public.rpc_get_user_role(actor_email);
  can_moderate := coalesce(member_role->>'role' = 'super_admin' OR
    (member_role->>'role' = 'admin' AND member_role->'permissions' ? 'tasks'), false);

  IF NOT can_moderate AND public.bb_task_brief_department(actor.department) <>
    public.bb_task_brief_department(coalesce(nullif(parent.department, ''), public.bb_task_brief_project(parent)))
    AND lower(btrim(coalesce(nullif(actor.att_section, ''), actor.section, ''))) <> 'officer'
    AND lower(btrim(coalesce(actor.rank, ''))) NOT IN (
      'officer', 'captain', 'honarary captain', 'honorary captain', 'lieutenant', 'chaplain', 'warrant officer', 'instructor'
    ) THEN RETURN '{"code":"forbidden"}'::jsonb; END IF;

  SELECT * INTO child FROM public.bb_task_subtasks WHERE id = p_task_id::uuid AND parent_task_id = parent.id FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"code":"missing"}'::jsonb; END IF;
  SELECT element INTO previous FROM jsonb_array_elements(child.comments) element WHERE element->>'id' = p_comment_id;

  IF p_operation = 'add' THEN
    IF previous IS NOT NULL THEN
      IF previous->>'author_ic' IS DISTINCT FROM actor.ic OR previous->>'text' IS DISTINCT FROM p_text THEN
        RETURN '{"code":"conflict"}'::jsonb;
      END IF;
      RETURN jsonb_build_object('saved', true, 'task', public.bb_task_brief_child_dto(child, parent, true));
    END IF;
    IF jsonb_array_length(child.comments) >= 200 THEN RETURN '{"code":"invalid"}'::jsonb; END IF;
    items := child.comments || jsonb_build_array(jsonb_build_object('id', p_comment_id, 'task_id', p_task_id,
      'author_ic', actor.ic, 'author_name', coalesce(nullif(actor.name, ''), 'Member'), 'author_email', actor_email,
      'text', p_text, 'created_at', statement_timestamp()));
  ELSE
    IF previous IS NULL THEN RETURN '{"code":"missing"}'::jsonb; END IF;
    IF previous->>'author_ic' IS DISTINCT FROM actor.ic AND NOT (p_operation = 'delete' AND can_moderate) THEN
      RETURN '{"code":"forbidden"}'::jsonb;
    END IF;
    SELECT coalesce(jsonb_agg(CASE WHEN item->>'id' = p_comment_id
      THEN item || jsonb_build_object('text', p_text, 'edited_at', statement_timestamp()) ELSE item END ORDER BY position), '[]'::jsonb)
    INTO items FROM jsonb_array_elements(child.comments) WITH ORDINALITY AS rows(item, position)
    WHERE p_operation <> 'delete' OR item->>'id' <> p_comment_id;
  END IF;

  UPDATE public.bb_task_subtasks SET comments = items, updated_at = statement_timestamp()
  WHERE id = child.id RETURNING * INTO child;
  RETURN jsonb_build_object('saved', true, 'task', public.bb_task_brief_child_dto(child, parent, true));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_portal_task_child_comment(text, text, text, text, text, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_portal_task_child_comment(text, text, text, text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
