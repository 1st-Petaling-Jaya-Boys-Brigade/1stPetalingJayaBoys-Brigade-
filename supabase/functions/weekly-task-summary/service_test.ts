import assert from 'node:assert/strict';
import { buildTaskSummary, handleWeeklyTaskSummary } from './service.ts';

const saturday = new Date('2026-12-05T00:00:00Z');
const group = '120363000000000123@g.us';
const jobKey = 'test-job-key'.repeat(4);
const env: Record<string, string> = {
  SUPABASE_URL: 'https://database.example.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  WEEKLY_TASK_SUMMARY_JOB_KEY: jobKey,
  WEEKLY_TASK_GREEN_API_URL: 'https://7103.api.greenapi.com',
  WEEKLY_TASK_GREEN_API_INSTANCE_ID: '7103000012',
  WEEKLY_TASK_GREEN_API_TOKEN: 'test-linked-account-token',
  WEEKLY_TASK_WHATSAPP_GROUP_ID: group
};
const tasks = [
  { project: 'HQ', title: 'Write a brief', due_date: '2026-12-05', assignee: 'Unassigned' },
  { project: 'Recruitment Programme', title: 'Target Workbook Rework', due_date: '2026-11-26', assignee: 'Jeshua Test' },
  { project: 'Recruitment Programme', title: 'Review\nnext steps', due_date: '2026-12-11', assignee: 'Jordan Test' }
];

function request(dryRun: boolean, key = jobKey) {
  return new Request('https://database.example.test/functions/v1/weekly-task-summary', {
    method: 'POST',
    headers: { 'X-Weekly-Task-Summary-Key': key },
    body: JSON.stringify({ dryRun })
  });
}

function harness(result: 'queued' | 'timeout' = 'queued') {
  let claimed = false;
  const databaseCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const providerCalls: Array<{ body: Record<string, unknown>; hostname: string }> = [];
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    const body = JSON.parse(String(init?.body));
    if (url.hostname === 'database.example.test') {
      databaseCalls.push({ path: url.pathname, body });
      if (url.pathname.endsWith('/rpc_weekly_task_summary')) return Promise.resolve(Response.json(tasks));
      if (init?.method === 'POST') {
        const rows = claimed ? [] : [{ week_start: body.week_start }];
        claimed = true;
        assert.match(new Headers(init.headers).get('Prefer') || '', /resolution=ignore-duplicates/);
        return Promise.resolve(Response.json(rows));
      }
      if (init?.method === 'PATCH') return Promise.resolve(new Response(null, { status: 204 }));
    }
    providerCalls.push({ body, hostname: url.hostname });
    assert.equal(new Headers(init?.headers).has('Authorization'), false);
    if (result === 'timeout') return Promise.reject(new Error('Provider response lost'));
    return Promise.resolve(Response.json({ idMessage: 'ABC123' }));
  };
  return { fetcher, databaseCalls, providerCalls };
}

Deno.test('dry run uses the upcoming Malaysia week and does not claim a send', async () => {
  const mock = harness();
  const response = await handleWeeklyTaskSummary(request(true), name => env[name], mock.fetcher,
    new Date('2026-12-04T15:00:00Z'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    weekStart: '2026-12-05', overdue: 1, dueThisWeek: 2, projects: 2, dryRun: true, destinationConfigured: true
  });
  assert.deepEqual(mock.databaseCalls.map(call => call.body), [{ p_week_start: '2026-12-05' }]);
  assert.equal(mock.providerCalls.length, 0);
});

Deno.test('group verification returns only destination checks and never sends a message', async () => {
  const mock = harness();
  let lookups = 0;
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'database.example.test') return mock.fetcher(input, init);
    lookups++;
    assert.match(url.pathname, /\/getGroupData\//);
    assert.deepEqual(JSON.parse(String(init?.body)), { groupId: group });
    return Promise.resolve(Response.json({
      groupId: group, subject: 'Tasks', allowParticipantsSendMessages: true,
      participants: [{ id: 'private-participant' }]
    }));
  };
  const probe = new Request(request(true), { body: JSON.stringify({ dryRun: true, verifyGroup: true }) });
  const response = await handleWeeklyTaskSummary(probe, name => env[name], fetcher, saturday);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.groupName, 'Tasks');
  assert.equal(result.senderCanPost, true);
  assert.equal(result.participants, undefined);
  assert.equal(lookups, 1);
  assert.deepEqual(mock.databaseCalls.map(call => call.body), [{ p_week_start: '2026-12-05' }]);
  assert.equal(mock.providerCalls.length, 0);
});

Deno.test('group verification checks sender membership when regular participants cannot post', async () => {
  for (const isAdmin of [true, false]) {
    const mock = harness();
    const fetcher: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === 'database.example.test') return mock.fetcher(input, init);
      if (url.pathname.includes('/getGroupData/')) {
        return Promise.resolve(Response.json({
          groupId: group, subject: 'Tasks', allowParticipantsSendMessages: false,
          participants: [
            { lid: '111111111@lid', isAdmin: true, isSuperAdmin: true },
            { lid: '222222222@lid', isAdmin, isSuperAdmin: false }
          ]
        }));
      }
      assert.match(url.pathname, /\/getWaSettings\//);
      assert.equal(init?.method, 'GET');
      return Promise.resolve(Response.json({ chatId: '222222222@lid' }));
    };
    const probe = new Request(request(true), { body: JSON.stringify({ dryRun: true, verifyGroup: true }) });
    const response = await handleWeeklyTaskSummary(probe, name => env[name], fetcher, saturday);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.participantsCanPost, false);
    assert.equal(result.senderIsAdmin, isAdmin);
    assert.equal(result.senderCanPost, isAdmin);
    assert.equal(result.participants, undefined);
    assert.equal(mock.databaseCalls.length, 1);
  }
});

Deno.test('Saturday 8am sends one formatted group message, even on repeat invocation', async () => {
  const mock = harness();
  const results = await Promise.all([1, 2].map(() =>
    handleWeeklyTaskSummary(request(false), name => env[name], mock.fetcher, saturday)));
  assert.deepEqual(results.map(response => response.status).sort(), [200, 202]);
  assert.equal(mock.providerCalls.length, 1);
  assert.equal(mock.providerCalls[0].hostname, '7103.api.greenapi.com');
  assert.equal(mock.providerCalls[0].body.chatId, group);
  assert.equal(mock.providerCalls[0].body.message, [
    '*Tasks Summary for this week*',
    '5 Dec 2026 – 11 Dec 2026',
    '',
    'HQ',
    '- Write a brief: `5 Dec 2026` (Due this week) [ _Unassigned_ ]',
    '',
    'Recruitment Programme',
    '- Target Workbook Rework: `26 Nov 2026` (Overdue) [ _Jeshua Test_ ]',
    '- Review next steps: `11 Dec 2026` (Due this week) [ _Jordan Test_ ]'
  ].join('\n'));
  assert.ok(mock.databaseCalls.some(call => call.body.status === 'queued' && call.body.message_id === 'ABC123'));
});

Deno.test('subtasks retain their own due dates and are grouped beneath the parent', () => {
  const result = buildTaskSummary([
    { id: '10', project: 'HQ', title: 'Prepare parade', due_date: '2026-12-06', assignee: 'Parent Assignee' },
    { project: 'HQ', parent_id: '10', parent_title: 'Prepare parade', title: 'Confirm venue',
      due_date: '2026-12-04', assignee: 'Child Assignee' },
    { project: 'HQ', parent_id: '20', parent_title: 'Completed parent', title: 'File report',
      due_date: '2026-12-05', assignee: 'Another Assignee' }
  ], '2026-12-05');
  assert.equal(result.overdue, 1);
  assert.equal(result.dueThisWeek, 2);
  assert.ok(result.message.includes('- Prepare parade: `6 Dec 2026` (Due this week) [ _Parent Assignee_ ]\n'
    + '  - Confirm venue: `4 Dec 2026` (Overdue) [ _Child Assignee_ ]'));
  assert.ok(result.message.includes('- Completed parent (subtasks)\n'
    + '  - File report: `5 Dec 2026` (Due this week) [ _Another Assignee_ ]'));
});

Deno.test('authorization, time and exact group destination are required to send', async () => {
  const mock = harness();
  assert.equal((await handleWeeklyTaskSummary(request(false, 'wrong'), name => env[name], mock.fetcher, saturday)).status, 401);
  assert.equal((await handleWeeklyTaskSummary(request(false), name => env[name], mock.fetcher,
    new Date('2026-12-04T23:59:59Z'))).status, 409);
  assert.equal((await handleWeeklyTaskSummary(request(false),
    name => name === 'WEEKLY_TASK_WHATSAPP_GROUP_ID' ? '60123456789@c.us' : env[name], mock.fetcher, saturday)).status, 503);
  assert.equal(mock.databaseCalls.length + mock.providerCalls.length, 0);
});

Deno.test('uncertain outcome is retained and a repeated job does not post again', async () => {
  const mock = harness('timeout');
  const first = await handleWeeklyTaskSummary(request(false), name => env[name], mock.fetcher, saturday);
  const second = await handleWeeklyTaskSummary(request(false), name => env[name], mock.fetcher, saturday);
  assert.equal(first.status, 502);
  assert.equal((await second.json()).alreadyAttempted, true);
  assert.equal(mock.providerCalls.length, 1);
  assert.ok(mock.databaseCalls.some(call => call.body.status === 'unknown'));
});
