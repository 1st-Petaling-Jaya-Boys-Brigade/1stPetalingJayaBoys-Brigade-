import { timingSafeEqual } from 'node:crypto';

type Env = (name: string) => string | undefined;
type Task = {
  id?: string;
  project: string;
  title: string;
  due_date: string;
  assignee: string;
  parent_id?: string | null;
  parent_title?: string | null;
};
type DeliveryStatus = 'queued' | 'rejected' | 'unknown';
type GroupParticipant = {
  id?: string;
  lid?: string;
  phoneNumber?: string;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
};

const DAY_MS = 86_400_000;
const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_GREEN_MESSAGE_LENGTH = 20_000;
const dayLabel = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
});

function json(status: number, body: object) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function nextSaturday(malaysiaTime: Date) {
  const days = (6 - malaysiaTime.getUTCDay() + 7) % 7;
  return dateKey(new Date(malaysiaTime.getTime() + days * DAY_MS));
}

function sameKey(candidate: string | null, expected: string | undefined) {
  if (!candidate || !expected || expected.length < 32) return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(candidate);
  const b = encoder.encode(expected);
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}

function singleLine(value: string) {
  return value.replace(/[\r\n\t\u2028\u2029]+/g, ' ').trim();
}

function formatDate(date: string) {
  return dayLabel.format(new Date(date + 'T00:00:00Z'));
}

export function buildTaskSummary(tasks: Task[], weekStart: string) {
  const weekEnd = dateKey(new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * DAY_MS));
  const projects = new Map<string, { name: string; tasks: Task[] }>();
  for (const task of tasks) {
    const project = singleLine(task.project);
    const key = project.toLowerCase();
    if (!projects.has(key)) projects.set(key, { name: project, tasks: [] });
    projects.get(key)!.tasks.push(task);
  }

  const lines = ['*Tasks Summary for this week*', formatDate(weekStart) + ' – ' + formatDate(weekEnd)];
  let overdue = 0;
  const appendTask = (task: Task, indent = '') => {
    const pastDue = task.due_date < weekStart;
    if (pastDue) overdue++;
    const dueDate = '`' + formatDate(task.due_date) + '`';
    const assignee = '_' + singleLine(task.assignee) + '_';
    const status = pastDue ? 'Overdue' : 'Due this week';
    lines.push(`${indent}- ${singleLine(task.title)}: ${dueDate} (${status}) [ ${assignee} ]`);
  };
  for (const project of projects.values()) {
    lines.push('', project.name);
    const subtasks = new Map<string, Task[]>();
    for (const task of project.tasks.filter(task => task.parent_id)) {
      const parentId = task.parent_id!;
      if (!subtasks.has(parentId)) subtasks.set(parentId, []);
      subtasks.get(parentId)!.push(task);
    }
    for (const task of project.tasks.filter(task => !task.parent_id)) {
      appendTask(task);
      if (!task.id) continue;
      for (const subtask of subtasks.get(task.id) || []) appendTask(subtask, '  ');
      subtasks.delete(task.id);
    }
    for (const subtasksOfParent of subtasks.values()) {
      lines.push('- ' + singleLine(subtasksOfParent[0].parent_title || 'Task') + ' (subtasks)');
      for (const subtask of subtasksOfParent) appendTask(subtask, '  ');
    }
  }
  if (!tasks.length) lines.push('', 'No overdue tasks or tasks due this week.');
  return { message: lines.join('\n'), overdue, dueThisWeek: tasks.length - overdue, projects: projects.size };
}

function groupDestination(env: Env) {
  try {
    const base = new URL(env('WEEKLY_TASK_GREEN_API_URL') || '');
    const instance = env('WEEKLY_TASK_GREEN_API_INSTANCE_ID') || '';
    const token = env('WEEKLY_TASK_GREEN_API_TOKEN') || '';
    const chatId = env('WEEKLY_TASK_WHATSAPP_GROUP_ID') || '';
    if (base.protocol !== 'https:' || base.port || base.username || base.password || base.pathname !== '/' ||
      base.search || base.hash || !/^(?:\d+\.)?api\.green-?api\.com$/.test(base.hostname) ||
      !/^\d{5,20}$/.test(instance) || !/^[a-zA-Z0-9_-]{16,160}$/.test(token) ||
      !/^\d{5,30}(?:-\d{1,20})?@g\.us$/.test(chatId)) return null;
    const urlFor = (method: 'sendMessage' | 'getGroupData' | 'getWaSettings') =>
      new URL('/waInstance' + instance + '/' + method + '/' + token, base);
    return { urlFor, chatId };
  } catch {
    return null;
  }
}

export async function handleWeeklyTaskSummary(
  request: Request, env: Env, fetcher = fetch, now = new Date()
): Promise<Response> {
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!sameKey(request.headers.get('X-Weekly-Task-Summary-Key'), env('WEEKLY_TASK_SUMMARY_JOB_KEY'))) {
    return json(401, { error: 'Unauthorized' });
  }
  let dryRun: boolean;
  let verifyGroup: boolean;
  try {
    const body = await request.json();
    if (typeof body?.dryRun !== 'boolean') return json(400, { error: 'Explicit dryRun value required' });
    dryRun = body.dryRun;
    verifyGroup = body.verifyGroup === true;
    if (verifyGroup && !dryRun) return json(400, { error: 'Group verification requires a dry run' });
  } catch {
    return json(400, { error: 'Invalid request' });
  }

  const malaysiaTime = new Date(now.getTime() + MALAYSIA_OFFSET_MS);
  if (!dryRun && (malaysiaTime.getUTCDay() !== 6 || malaysiaTime.getUTCHours() !== 8)) {
    return json(409, { error: 'Outside the Saturday 08:00 Malaysia delivery hour' });
  }
  const destination = groupDestination(env);
  if (!destination && (!dryRun || verifyGroup)) return json(503, { error: 'WhatsApp group delivery is not configured' });

  const project = env('SUPABASE_URL');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!project || !serviceKey) return json(503, { error: 'Task database is not configured' });
  const db = async (path: string, method: string, body: object, prefer?: string) => {
    const response = await fetcher(new URL('/rest/v1/' + path, project), {
      method,
      headers: {
        apikey: serviceKey,
        Authorization: 'Bearer ' + serviceKey,
        'Content-Type': 'application/json',
        ...(prefer ? { Prefer: prefer } : {})
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Task database request failed');
    }
    return response;
  };

  const weekStart = nextSaturday(malaysiaTime);
  const deliveries = 'bb_weekly_task_summary_deliveries';
  try {
    const tasksResponse = await db('rpc/rpc_weekly_task_summary', 'POST', { p_week_start: weekStart });
    const tasks: unknown = await tasksResponse.json();
    if (!Array.isArray(tasks)) throw new Error('Unexpected response from task database');
    const { message, ...counts } = buildTaskSummary(tasks, weekStart);
    const metrics = { weekStart, ...counts };
    if (message.length > MAX_GREEN_MESSAGE_LENGTH) {
      return json(422, { ...metrics, error: 'Complete summary exceeds the WhatsApp provider message limit' });
    }
    if (verifyGroup && destination) {
      const response = await fetcher(destination.urlFor('getGroupData'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupId: destination.chatId }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) {
        await response.body?.cancel();
        return json(502, { error: 'WhatsApp group verification failed', providerStatus: response.status });
      }
      const group = await response.json();
      if (group?.groupId !== destination.chatId || typeof group.subject !== 'string' || !group.subject.trim()) {
        return json(502, { error: 'WhatsApp provider could not confirm the configured group' });
      }
      const participantsCanPost = typeof group.allowParticipantsSendMessages === 'boolean'
        ? group.allowParticipantsSendMessages : null;
      // GREEN-API can omit the invite link even when the sender is an admin.
      let senderIsAdmin: boolean | null = typeof group.groupInviteLink === 'string' &&
        group.groupInviteLink.startsWith('https://chat.whatsapp.com/') ? true : null;
      if (participantsCanPost !== true && senderIsAdmin === null) {
        const accountResponse = await fetcher(destination.urlFor('getWaSettings'), {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(8000)
        });
        if (!accountResponse.ok) {
          await accountResponse.body?.cancel();
          return json(502, { error: 'WhatsApp sender verification failed', providerStatus: accountResponse.status });
        }
        const account = await accountResponse.json();
        const identifiers = new Set<string>();
        if (typeof account?.chatId === 'string' && account.chatId) identifiers.add(account.chatId);
        if (typeof account?.phone === 'string' && /^\d+$/.test(account.phone)) identifiers.add(account.phone + '@c.us');
        const participants: Array<GroupParticipant | null> = Array.isArray(group.participants) ? group.participants : [];
        const sender = participants.find(participant =>
          [participant?.id, participant?.lid, participant?.phoneNumber].some(id => id && identifiers.has(id)));
        if (identifiers.has(group.owner) || sender?.isAdmin === true || sender?.isSuperAdmin === true) {
          senderIsAdmin = true;
        } else if (sender?.isAdmin === false && sender?.isSuperAdmin === false) {
          senderIsAdmin = false;
        }
      }
      const senderCanPost = participantsCanPost === true || senderIsAdmin === true
        ? true : participantsCanPost === false && senderIsAdmin === false ? false : null;
      return json(200, {
        ...metrics, dryRun: true, destinationConfigured: true, groupName: group.subject,
        participantsCanPost, senderIsAdmin, senderCanPost
      });
    }
    if (dryRun || !destination) return json(200, { ...metrics, dryRun: true, destinationConfigured: Boolean(destination) });

    const claimed = await db(deliveries + '?on_conflict=week_start&select=week_start', 'POST',
      { week_start: weekStart }, 'resolution=ignore-duplicates,return=representation');
    const claim: unknown = await claimed.json();
    if (!Array.isArray(claim)) throw new Error('Unexpected delivery record');
    if (!claim.length) return json(200, { ...metrics, alreadyAttempted: true });

    let status: DeliveryStatus = 'unknown';
    let messageId: string | null = null;
    try {
      const response = await fetcher(destination.urlFor('sendMessage'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId: destination.chatId, message, linkPreview: false }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000)
      });
      if (response.ok) {
        const result = await response.json();
        if (typeof result.idMessage === 'string' && /^[A-Z0-9_-]{1,128}$/i.test(result.idMessage)) {
          messageId = result.idMessage;
          status = 'queued';
        }
      } else {
        if (response.status >= 400 && response.status < 500) status = 'rejected';
        await response.body?.cancel();
      }
    } catch {
      // A failed response does not establish whether the provider queued the message.
    }

    await db(deliveries + '?week_start=eq.' + weekStart, 'PATCH', { status, message_id: messageId }, 'return=minimal');
    if (status !== 'queued') console.error('Weekly task summary delivery', weekStart, status);
    return json(status === 'queued' ? 202 : 502, { ...metrics, status });
  } catch {
    console.error('Weekly task summary job failed', weekStart);
    return json(502, { weekStart, error: 'Weekly task summary job could not complete' });
  }
}
