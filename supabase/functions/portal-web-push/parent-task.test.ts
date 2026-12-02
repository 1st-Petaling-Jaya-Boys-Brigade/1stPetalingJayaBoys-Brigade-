import assert from 'node:assert/strict';
import test from 'node:test';
import { handleParentTaskWrite, isParentTaskWriteAction } from './parent-task.ts';

const requestId = 'dc037ac0-e7f3-43f8-b4c1-33b0fe03d9b8';
const session = { ic: 'member@example.invalid', tokenHash: 'a'.repeat(64) };
const noDatabase = () => Promise.reject(new Error('Unexpected database request'));

test('accepts parent write actions and exact identifiers', async () => {
  assert.ok(isParentTaskWriteAction('task_parent_create'));
  assert.ok(!isParentTaskWriteAction('task_parent_complete'));
  for (const id of [42, '01', '42\n', requestId, '9223372036854775808']) {
    assert.equal((await handleParentTaskWrite('task_parent_delete', { id }, session, noDatabase)).status, 400);
  }
  const id = '9223372036854775807';
  const result = await handleParentTaskWrite('task_parent_delete', { id }, session, (path, method, args) => {
    assert.equal(path, 'rpc/rpc_portal_task_parent_write');
    assert.equal(method, 'POST');
    assert.deepEqual(args, { p_action: 'task_parent_delete', p_actor_id: session.ic,
      p_token_hash: session.tokenHash, p_task_id: id });
    return Promise.resolve({ deleted: true, id });
  });
  assert.deepEqual(result, { status: 200, body: { deleted: true, id } });
  assert.equal((await handleParentTaskWrite('task_parent_delete', { id }, session,
    () => Promise.resolve({ deleted: true, id: '42' }))).status, 502);
});

test('passes the exact project confirmation snapshot and validates the result', async () => {
  const tasks = [{ id: '42', department: 'Logistics' }, { id: '43', department: null }];
  const result = await handleParentTaskWrite('task_project_delete', { projectName: ' Equipment ', expectedTasks: tasks },
    session, (_path, _method, args) => {
      assert.equal(args.p_project_name, 'Equipment');
      assert.deepEqual(args.p_expected_tasks, tasks);
      return Promise.resolve({ tasks, projects: [], statuses: {} });
    });
  assert.deepEqual(result, { status: 200, body: { tasks, projects: [], statuses: {} } });
  for (const expectedTasks of [{}, [{ id: 42, department: 'Logistics' }], [{ id: '42', department: null, extra: '' }]]) {
    assert.equal((await handleParentTaskWrite('task_project_delete', { projectName: 'Equipment', expectedTasks },
      session, noDatabase)).status, 400);
  }
  assert.equal((await handleParentTaskWrite('task_project_delete', { projectName: 'Equipment', expectedTasks: tasks },
    session, () => Promise.resolve({ code: 'project_changed' }))).status, 409);
});

test('sends the retry ID and approved create fields', async () => {
  const result = await handleParentTaskWrite('task_parent_create', {
    requestId: requestId.toUpperCase(),
    patch: { title: '  Replace plates ', department: 'Logistics', creator_ic: 'ignored',
      creator_name: 'ignored', created_at: 'ignored', assignee_ic: 'member', assignee_name: 'ignored' },
  }, session, (_path, _method, args) => {
    assert.equal(args.p_request_id, requestId);
    assert.deepEqual(args.p_patch, { title: 'Replace plates', department: 'Logistics', assignee_ic: 'member' });
    return Promise.resolve({ task: { id: '42' } });
  });
  assert.deepEqual(result, { status: 200, body: { task: { id: '42' } } });
});

test('preserves field-specific comparisons and limits the patch schema', async () => {
  for (const patch of [{ creator_ic: 'forged' }, { assignee_name: 'unverified' }, { due_date: '2026-02-29' },
    { department: null }, { unknown: 'value' }, { title: '<invalid binary character>\u0000' }]) {
    assert.equal((await handleParentTaskWrite('task_parent_patch', { id: '42', patch }, session, noDatabase)).status, 400);
  }
  const result = await handleParentTaskWrite('task_parent_patch', {
    id: '42', patch: { description: '<p>New</p>', estimate: '2h' }, expected: { description: '<p>Before</p> ' },
  }, session, (_path, _method, args) => {
    assert.deepEqual(args.p_patch, { description: '<p>New</p>', estimate: '2h' });
    assert.deepEqual(args.p_expected, { description: '<p>Before</p> ' });
    return Promise.resolve({ saved: false, task: { id: '42', description: '<p>Other edit</p>' } });
  });
  assert.deepEqual(result, { status: 200, body: { saved: false, task: { id: '42', description: '<p>Other edit</p>' } } });
  assert.equal((await handleParentTaskWrite('task_parent_patch',
    { id: '42', patch: { title: 'New' }, expected: { status: 'todo' } }, session, noDatabase)).status, 400);
});

test('maps privilege and completion errors without disclosing database details', async () => {
  for (const [code, status] of [['unauthenticated', 401], ['forbidden', 403], ['missing', 404],
    ['conflict', 409], ['completion_required', 409], ['invalid', 400], ['unknown', 502]] as const) {
    const result = await handleParentTaskWrite('task_parent_patch', { id: '42', patch: { title: 'New' } }, session,
      () => Promise.resolve({ code, secret: 'private' }));
    assert.equal(result.status, status);
    assert.ok(!JSON.stringify(result.body).includes('private'));
  }
});
