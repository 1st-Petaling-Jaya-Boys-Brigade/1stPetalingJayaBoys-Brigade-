const parentTaskWrites = ['task_parent_create', 'task_parent_patch', 'task_parent_delete', 'task_project_delete'] as const;
type ParentTaskWrite = typeof parentTaskWrites[number];
type Fields = Record<string, unknown>;
type Database = (path: string, method: 'POST', args: Fields) => Promise<Fields>;
type RequestResult = { status: number; body: Fields };

const maxTaskId = '9223372036854775807';
const uuidPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const controlPattern = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]/u;
const patchLimits: Record<string, number> = {
  title: 300, description: 40_000, department: 150, project_name: 200, status: 100,
  priority: 20, due_date: 10, estimate: 100, assignee_ic: 2048,
};
const optionalFields = new Set(['description', 'due_date', 'estimate', 'project_name', 'assignee_ic']);
const createHints = new Set(['creator_name', 'creator_ic', 'created_at']);
const invalid: RequestResult = { status: 400, body: { error: 'Invalid task request' } };
const invalidResponse: RequestResult = { status: 502, body: { error: 'Portal service could not verify the task result' } };
const errors = new Map<string, RequestResult>([
  ['invalid', invalid],
  ['unauthenticated', { status: 401, body: { error: 'Sign in to open Tasks' } }],
  ['forbidden', { status: 403, body: { error: 'Task access required' } }],
  ['missing', { status: 404, body: { error: 'Task is unavailable' } }],
  ['conflict', { status: 409, body: { error: 'Task creation request is already in use' } }],
  ['project_changed', { status: 409, body: { error: 'Project tasks changed. Refresh the board before retrying.' } }],
  ['completion_required', { status: 409, body: { error: 'Review the open subtasks before completing this task' } }],
  ['unavailable', { status: 503, body: { error: 'Project deletion is unavailable' } }],
]);

export function isParentTaskWriteAction(value: unknown): value is ParentTaskWrite {
  return parentTaskWrites.some(action => action === value);
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTaskId(value: unknown): value is string {
  return typeof value === 'string' && value === value.trim() && /^[1-9]\d{0,18}$/.test(value) &&
    (value.length < maxTaskId.length || value <= maxTaskId);
}

function validText(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !controlPattern.test(value);
}

function isDueDate(value: string): boolean {
  if (value.length !== 10 || !datePattern.test(value) || value.startsWith('0000')) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validatedPatch(input: unknown, create = false): Fields | null {
  if (!isFields(input)) return null;
  const fields: Fields = {};
  for (const [field, value] of Object.entries(input)) {
    if ((create && createHints.has(field)) || (field === 'assignee_name' && (create || Object.hasOwn(input, 'assignee_ic')))) {
      if (value !== null && !validText(value, 2048)) return null;
      continue;
    }
    if (field === 'assignee_email' && Object.hasOwn(input, 'assignee_ic') && value === null) continue;
    if (!Object.hasOwn(patchLimits, field)) return null;
    if (value === null) {
      if (!optionalFields.has(field)) return null;
      fields[field] = null;
      continue;
    }
    if (!validText(value, patchLimits[field])) return null;
    const cleaned = field === 'description' ? value : value.trim();
    if (!cleaned && field !== 'description' && !optionalFields.has(field)) return null;
    if (field === 'priority' && !['low', 'medium', 'high'].includes(cleaned)) return null;
    if (field === 'due_date' && cleaned && !isDueDate(cleaned)) return null;
    fields[field] = field === 'description' ? cleaned : cleaned || null;
  }
  return fields;
}

function validatedExpected(input: unknown, patch: Fields): Fields | null {
  if (!isFields(input)) return null;
  const fields: Fields = {};
  for (const [field, value] of Object.entries(input)) {
    if (!Object.hasOwn(patch, field) || (value !== null && !validText(value, 40_000))) return null;
    fields[field] = value;
  }
  return fields;
}

function isProjectSnapshot(value: unknown): value is Fields[] {
  return Array.isArray(value) && value.length <= 1000 && value.every(entry =>
    isFields(entry) && Object.keys(entry).length === 2 && isTaskId(entry.id) &&
    (entry.department === null || validText(entry.department, 150))
  );
}

export async function handleParentTaskWrite(action: ParentTaskWrite, data: Fields, session: { ic: string; tokenHash: string }, database: Database): Promise<RequestResult> {
  const args: Fields = { p_action: action, p_actor_id: session.ic, p_token_hash: session.tokenHash };
  if (action === 'task_project_delete') {
    const { projectName, expectedTasks } = data;
    if (!validText(projectName, 200) || !projectName.trim() || !isProjectSnapshot(expectedTasks)) return invalid;
    Object.assign(args, { p_project_name: projectName.trim(), p_expected_tasks: expectedTasks });
  } else if (action === 'task_parent_create') {
    const { requestId } = data;
    const patch = validatedPatch(data.patch, true);
    if (typeof requestId !== 'string' || requestId.length !== 36 || !uuidPattern.test(requestId) ||
        !patch?.title || !patch.department) return invalid;
    Object.assign(args, { p_request_id: requestId.toLowerCase(), p_patch: patch });
  } else {
    if (!isTaskId(data.id)) return invalid;
    args.p_task_id = data.id;
    if (action === 'task_parent_patch') {
      const patch = validatedPatch(data.patch);
      const expected = patch && validatedExpected(data.expected === undefined ? {} : data.expected, patch);
      if (!patch || !Object.keys(patch).length || !expected) return invalid;
      Object.assign(args, { p_patch: patch, p_expected: expected });
    }
  }

  const result = await database('rpc/rpc_portal_task_parent_write', 'POST', args);
  if (!isFields(result)) return invalidResponse;
  if (typeof result.code === 'string') return errors.get(result.code) || invalidResponse;
  if (action === 'task_project_delete') {
    if (isProjectSnapshot(result.tasks) && Array.isArray(result.projects) &&
        result.projects.every(project => typeof project === 'string') && isFields(result.statuses)) {
      return { status: 200, body: { tasks: result.tasks, projects: result.projects, statuses: result.statuses } };
    }
    return invalidResponse;
  }
  if (action === 'task_parent_delete') {
    return result.deleted === true && result.id === data.id
      ? { status: 200, body: { deleted: true, id: result.id } } : invalidResponse;
  }
  if (!isFields(result.task) || !isTaskId(result.task.id)) return invalidResponse;
  if (action === 'task_parent_create') return { status: 200, body: { task: result.task } };
  if (result.task.id === data.id && typeof result.saved === 'boolean') {
    return { status: 200, body: { task: result.task, saved: result.saved } };
  }
  return invalidResponse;
}
