import assert from 'node:assert/strict';
import test from 'node:test';
import { handleTaskRequest } from './task-brief.ts';

const uuid = 'c31d7859-187c-4a72-bbaa-64a64ed99e2f';
const actor = { ic: 'member@example.com', tokenHash: 'a'.repeat(64) };
const noDatabase = () => Promise.reject(new Error('Unexpected database request'));

test('uses exact task identities and rejects malformed IDs before querying', async () => {
  for (const id of [12, '01', '12.5', '9223372036854775808', `${uuid}!`, '12\n']) {
    assert.equal((await handleTaskRequest('task_brief', { id }, actor, noDatabase)).status, 400);
  }
  for (const id of ['9223372036854775807', uuid]) {
    const result = await handleTaskRequest('task_brief', { id }, actor, (path, method, args) => {
      assert.equal(path, 'rpc/rpc_portal_task_brief_session');
      assert.equal(method, 'POST');
      assert.equal(args.p_task_id, id);
      return Promise.resolve({ task: { id }, parent: null });
    });
    assert.deepEqual(result, { status: 200, body: { task: { id }, parent: null } });
  }
});

test('bounds child pagination and preserves the client id on create retries', async () => {
  assert.equal((await handleTaskRequest('task_children', { offset: 0, limit: 201 }, actor, noDatabase)).status, 400);
  assert.equal((await handleTaskRequest('task_children', { offset: '0' }, actor, noDatabase)).status, 400);
  const list = await handleTaskRequest('task_children', { parentId: '25' }, actor, (_path, _method, args) => {
    assert.equal(args.p_parent_id, '25');
    assert.equal(args.p_offset, 0);
    assert.equal(args.p_limit, 100);
    return Promise.resolve({ tasks: [], hasMore: false });
  });
  assert.equal(list.status, 200);
  for (let i = 0; i < 2; i++) {
    await handleTaskRequest('task_child_create', { id: uuid.toUpperCase(), parentId: '25', title: ' Inspect ' }, actor, (_path, _method, args) => {
      assert.equal(args.p_task_id, uuid);
      assert.deepEqual(args.p_patch, { title: 'Inspect' });
      return Promise.resolve({ task: { id: uuid } });
    });
  }
});

test('preserves the expected field value, derives assignee display data, and reports conflict', async () => {
  const result = await handleTaskRequest('task_child_patch', {
    id: uuid, patch: { description: '', assignee_ic: 'staff@example.com', assignee_name: 'Unverified name' },
    expected: { description: '<p>Earlier</p> ' },
  }, actor, (_path, _method, args) => {
    assert.equal(args.p_actor_id, actor.ic);
    assert.equal(args.p_token_hash, actor.tokenHash);
    assert.deepEqual(args.p_patch, { description: '', assignee_ic: 'staff@example.com' });
    assert.deepEqual(args.p_expected, { description: '<p>Earlier</p> ' });
    return Promise.resolve({ saved: false, task: { id: uuid, description: 'Already changed' } });
  });
  assert.deepEqual(result, { status: 200, body: { saved: false, task: { id: uuid, description: 'Already changed' } } });
  for (const patch of [{ department: 'logistics' }, { assignee_name: 'Unverified' }, { due_date: '2026-02-29' }, { priority: 'invalid' }]) {
    assert.equal((await handleTaskRequest('task_child_patch', { id: uuid, patch }, actor, noDatabase)).status, 400);
  }
});

test('returns fixed error messages and confirms deletes only on the protected result', async () => {
  for (const [code, status] of [['unauthenticated', 401], ['forbidden', 403], ['missing', 404], ['conflict', 409], ['invalid', 400]] as const) {
    const result = await handleTaskRequest('task_child_delete', { id: uuid }, actor,
      () => Promise.resolve({ code, privateDetails: 'Private' }));
    assert.equal(result.status, status);
    assert.ok(!JSON.stringify(result.body).includes('Private'));
  }
  assert.deepEqual(await handleTaskRequest('task_child_delete', { id: uuid }, actor,
    () => Promise.resolve({ deleted: true })), { status: 200, body: { deleted: true } });
});

test('parent completion passes a confirmation only for an exact main task ID', async () => {
  const confirmation = 'a'.repeat(32);
  assert.equal((await handleTaskRequest('task_parent_complete', { id: uuid, status: 'completed' }, actor, noDatabase)).status, 400);
  assert.equal((await handleTaskRequest('task_parent_complete', { id: '42', status: 'completed', confirmation: true }, actor, noDatabase)).status, 400);
  for (const approved of [null, confirmation]) {
    const body = approved ? { task: { id: '42', status: 'completed' }, completedSubtasks: 2 } : { openCount: 2, confirmation };
    const result = await handleTaskRequest('task_parent_complete', { id: '42', status: 'completed', confirmation: approved }, actor,
      (path, method, args) => {
        assert.equal(path, 'rpc/rpc_portal_task_parent_complete');
        assert.equal(method, 'POST');
        assert.equal(args.p_confirmation, approved);
        assert.equal(args.p_status, 'completed');
        assert.equal(args.p_token_hash, actor.tokenHash);
        return Promise.resolve(body);
      });
    assert.deepEqual(result, { status: 200, body });
  }
});

test('subtask attachment metadata is limited to the selected child and scoped RPC', async () => {
  const file = { id: 'att_test', path: 'tasks/' + uuid + '/1796169600000_notes.pdf', name: 'Notes.pdf',
    bucket: 'resources', size: '1 KB', uploadedAt: '2026-12-02T00:00:00Z' };
  const data = { id: uuid, section: 'attachments', items: [file], expected: [] };
  const result = await handleTaskRequest('task_child_content', data, actor, (path, method, args) => {
    assert.equal(path, 'rpc/rpc_portal_task_child_content');
    assert.equal(method, 'POST');
    assert.equal(args.p_task_id, uuid);
    assert.equal(args.p_token_hash, actor.tokenHash);
    assert.deepEqual(args.p_items, [file]);
    return Promise.resolve({ saved: true, task: { id: uuid, attachments: [file] } });
  });
  assert.equal(result.status, 200);
  assert.equal((await handleTaskRequest('task_child_content', {
    ...data, items: [{ ...file, path: 'tasks/42/1796169600000_notes.pdf' }],
  }, actor, noDatabase)).status, 400);
});
