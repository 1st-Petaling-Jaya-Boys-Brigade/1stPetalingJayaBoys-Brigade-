const taskActions = ['task_brief', 'task_children', 'task_child_create', 'task_child_patch', 'task_child_content', 'task_child_comment', 'task_child_delete', 'task_parent_complete'] as const;
type TaskAction = typeof taskActions[number];
type TaskSession = { ic: string; tokenHash: string };
type Fields = Record<string, unknown>;
type RequestResult = { status: number; body: Fields };
type Database = (path: string, method: 'POST', args: Fields) => Promise<Fields>;

const uuidPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const bigintPattern = /^[1-9]\d{0,18}$/;
const maximumParentId = '9223372036854775807';
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const controlPattern = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]/u;
const editableFields = new Set(['title', 'description', 'status', 'priority', 'due_date', 'estimate', 'assignee_ic']);
const invalid: RequestResult = { status: 400, body: { error: 'Invalid task request' } };
const taskErrors = new Map<string, RequestResult>([
  ['invalid', invalid],
  ['unauthenticated', { status: 401, body: { error: 'Sign in to open Tasks' } }],
  ['forbidden', { status: 403, body: { error: 'Task access required' } }],
  ['missing', { status: 404, body: { error: 'Task is unavailable' } }],
  ['conflict', { status: 409, body: { error: 'Task could not be saved because its identity is already in use' } }],
]);

export function isTaskAction(value: unknown): value is TaskAction {
  return typeof value === 'string' && taskActions.some(action => action === value);
}

function isParentId(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && bigintPattern.test(value) &&
    (value.length < maximumParentId.length || value <= maximumParentId);
}

function isChildId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && uuidPattern.test(value);
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !controlPattern.test(value);
}

function isDueDate(value: string): boolean {
  if (value.length !== 10 || !datePattern.test(value) || value.startsWith('0000')) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isEditableValue(field: string, value: unknown, compare: boolean): boolean {
  if (value === null) return compare || ['description', 'due_date', 'estimate', 'assignee_ic'].includes(field);
  if (field === 'description') return validText(value, 20_000);
  if (field === 'title') return validText(value, compare ? 20_000 : 300) && (compare || value.trim().length > 0);
  if (field === 'status') return validText(value, 100) && value.trim().length > 0;
  if (field === 'priority') return typeof value === 'string' && ['low', 'medium', 'high'].includes(value);
  if (field === 'due_date') return value === '' || (typeof value === 'string' && isDueDate(value));
  if (field === 'estimate') return validText(value, 100);
  return field === 'assignee_ic' && validText(value, 254);
}

function validatedPatch(input: unknown, compare = false): Fields | null {
  if (!isFields(input)) return null;
  const result: Fields = {};
  for (const [field, value] of Object.entries(input)) {
    // The directory already sends display data alongside the assignee ID.
    if (!compare && ['assignee_name', 'assignee_email'].includes(field) && Object.hasOwn(input, 'assignee_ic')) {
      if (value !== null && !validText(value, 254)) return null;
      continue;
    }
    if (!editableFields.has(field) || !isEditableValue(field, value, compare)) return null;
    if (!compare && typeof value === 'string' && field !== 'description') {
      const trimmed = value.trim();
      result[field] = trimmed || null;
    } else {
      result[field] = value;
    }
  }
  return result;
}

function validContentSection(section: unknown, input: unknown, id: string): input is Fields[] {
  if (section !== 'attachments' && section !== 'links') return false;
  if (!Array.isArray(input) || input.length > 32 || new TextEncoder().encode(JSON.stringify(input)).length > 30_000) return false;
  const ids = new Set<string>();
  for (const row of input) {
    if (!isFields(row) || typeof row.id !== 'string' || !/^[a-zA-Z0-9_-]{1,90}$/.test(row.id) || ids.has(row.id)) return false;
    ids.add(row.id);
    if (section === 'links') {
      if (!Object.keys(row).every(key => ['id', 'title', 'url', 'created_at'].includes(key)) ||
          !validText(row.title, 1500) || !row.title.trim() || !validText(row.url, 1500) ||
          !validText(row.created_at, 40)) return false;
      if (!row.url) {
        if (!isParentId(row.title) && !isChildId(row.title)) return false;
      } else {
        try {
          const url = new URL(row.url);
          if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return false;
        } catch { return false; }
      }
    } else if (
      !Object.keys(row).every(key => ['id', 'name', 'path', 'bucket', 'size', 'uploadedAt'].includes(key)) ||
      !validText(row.name, 300) || !row.name.trim() || !validText(row.size, 40) || !validText(row.uploadedAt, 40) ||
      (row.bucket !== 'resources' && row.bucket !== 'gallery') || !validText(row.path, 420) ||
      !row.path.startsWith('tasks/' + id + '/') || !/^\d{13}_[a-zA-Z0-9._-]+$/.test(row.path.slice(43))
    ) return false;
  }
  return true;
}

export async function handleTaskRequest(action: TaskAction, data: Fields, session: TaskSession, database: Database): Promise<RequestResult> {
  const args: Fields = { p_action: action, p_actor_id: session.ic, p_token_hash: session.tokenHash };
  if (action === 'task_child_comment') {
    const { id, operation, comment } = data;
    if (!isChildId(id) || (operation !== 'add' && operation !== 'edit' && operation !== 'delete') ||
        !isFields(comment) || typeof comment.id !== 'string' || !/^cmt_[a-f0-9-]{36}$/i.test(comment.id) ||
        (operation !== 'delete' && (!validText(comment.text, 2000) || !comment.text.trim()))) return invalid;
    const result = await database('rpc/rpc_portal_task_child_comment', 'POST', {
      p_actor_id: session.ic, p_token_hash: session.tokenHash, p_task_id: id.toLowerCase(),
      p_operation: operation, p_comment_id: comment.id, p_text: operation === 'delete' ? null : comment.text,
    });
    if (typeof result.code === 'string') return taskErrors.get(result.code) || invalid;
    if (isFields(result.task) && result.saved === true) return { status: 200, body: { task: result.task, saved: true } };
    return { status: 502, body: { error: 'Portal service could not verify the comment' } };
  }
  if (action === 'task_child_content') {
    const { id, section, items, expected } = data;
    if (!isChildId(id) || !validContentSection(section, items, id) || !validContentSection(section, expected, id)) return invalid;
    const result = await database('rpc/rpc_portal_task_child_content', 'POST', {
      p_actor_id: session.ic, p_token_hash: session.tokenHash, p_task_id: id.toLowerCase(),
      p_section: section, p_items: items, p_expected: expected,
    });
    if (typeof result.code === 'string') return taskErrors.get(result.code) || invalid;
    if (isFields(result.task) && typeof result.saved === 'boolean') {
      return { status: 200, body: { task: result.task, saved: result.saved } };
    }
    return { status: 502, body: { error: 'Portal service could not verify the task result' } };
  }
  if (action === 'task_parent_complete') {
    const { id, status, confirmation = null } = data;
    if (!isParentId(id) || !validText(status, 100) || !status.trim() ||
        (confirmation !== null && (typeof confirmation !== 'string' || !/^[a-f0-9]{32}$/.test(confirmation)))) return invalid;
    const result = await database('rpc/rpc_portal_task_parent_complete', 'POST', {
      p_actor_id: session.ic, p_token_hash: session.tokenHash, p_task_id: id, p_status: status.trim(), p_confirmation: confirmation,
    });
    if (typeof result.code === 'string') return taskErrors.get(result.code) || invalid;
    if (typeof result.openCount === 'number' && Number.isSafeInteger(result.openCount) && result.openCount > 0 &&
        typeof result.confirmation === 'string' && /^[a-f0-9]{32}$/.test(result.confirmation)) {
      return { status: 200, body: { openCount: result.openCount, confirmation: result.confirmation } };
    }
    if (isFields(result.task) && typeof result.completedSubtasks === 'number' &&
        Number.isSafeInteger(result.completedSubtasks) && result.completedSubtasks >= 0) {
      return { status: 200, body: { task: result.task, completedSubtasks: result.completedSubtasks } };
    }
    return { status: 502, body: { error: 'Portal service could not verify the task result' } };
  }
  if (action === 'task_children') {
    const { parentId = null, offset = 0, limit = 100 } = data;
    if ((parentId !== null && !isParentId(parentId)) || typeof offset !== 'number' || !Number.isInteger(offset) ||
        offset < 0 || offset > 100_000 || typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200) {
      return invalid;
    }
    Object.assign(args, { p_parent_id: parentId, p_offset: offset, p_limit: limit });
  } else {
    const { id } = data;
    if (!isChildId(id) && !(action === 'task_brief' && isParentId(id))) return invalid;
    args.p_task_id = id.toLowerCase();
  }
  if (action === 'task_child_create') {
    if (!isParentId(data.parentId) || !validText(data.title, 300) || !data.title.trim()) return invalid;
    Object.assign(args, { p_parent_id: data.parentId, p_patch: { title: data.title.trim() } });
  }
  if (action === 'task_child_patch') {
    const patch = validatedPatch(data.patch);
    const expected = validatedPatch(data.expected === undefined ? {} : data.expected, true);
    if (!patch || !Object.keys(patch).length || !expected) return invalid;
    Object.assign(args, { p_patch: patch, p_expected: expected });
  }

  const result = await database('rpc/rpc_portal_task_brief_session', 'POST', args);
  if (typeof result.code === 'string') return taskErrors.get(result.code) || invalid;
  if (action === 'task_children' && Array.isArray(result.tasks) && typeof result.hasMore === 'boolean') {
    return { status: 200, body: { tasks: result.tasks, hasMore: result.hasMore } };
  }
  if (action === 'task_child_delete' && result.deleted === true) return { status: 200, body: { deleted: true } };
  if (action === 'task_brief' && isFields(result.task) && (result.parent === null || isFields(result.parent))) {
    return { status: 200, body: { task: result.task, parent: result.parent } };
  }
  if (action === 'task_child_create' && isFields(result.task)) return { status: 200, body: { task: result.task } };
  if (action === 'task_child_patch' && isFields(result.task) && typeof result.saved === 'boolean') {
    return { status: 200, body: { task: result.task, saved: result.saved } };
  }
  return { status: 502, body: { error: 'Portal service could not verify the task result' } };
}
