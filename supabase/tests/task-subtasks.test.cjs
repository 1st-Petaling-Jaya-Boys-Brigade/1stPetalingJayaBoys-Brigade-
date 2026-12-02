const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

// Run from the repository root with a local, unpacked @electric-sql/pglite@0.3.14.
// node supabase/tests/task-subtasks.test.cjs /path/to/package/dist/index.cjs [--benchmark]
// The test creates an in-memory database and does not use environment credentials.
const packagePath = process.argv[2];
if (!packagePath) throw new Error('Supply the local PGlite package dist/index.cjs path.');
const { PGlite } = require(resolve(packagePath));

async function measure(name, request) {
  const started = performance.now();
  const responses = await Promise.all(Array.from({ length: 60 }, async () => {
    const submitted = performance.now();
    await request();
    return performance.now() - submitted;
  }));
  responses.sort((a, b) => a - b);
  console.log(`${name} (60 submissions): ${(performance.now() - started).toFixed(1)}ms total, ${responses[56].toFixed(1)}ms p95`);
}

async function main() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create table public.bb_tasks(
      id bigint primary key, title text not null, description text, department text,
      status text default 'todo', priority text default 'medium', due_date date,
      estimate text, assignee_ic text, assignee_name text, creator_name text, creator_ic text, project_name text,
      created_at timestamptz default now(), completed_at timestamptz, updated_at timestamptz default now()
    );
    create table public.bb_members(ic text primary key, email text, name text, rank text, department text, section text, att_section text);
    create table public.bb_config(key text primary key, value text, updated_at timestamptz default now());
    create table public.bb_portal_push_sessions(token_hash text primary key, email text not null, expires_at timestamptz not null);
    insert into public.bb_portal_push_sessions values
      (repeat('a', 64), 'logistics@example.invalid', now() + interval '10 minutes'),
      (repeat('b', 64), 'logistics@example.invalid', now() - interval '10 minutes'),
      (repeat('c', 64), 'media@example.invalid', now() + interval '10 minutes');
    grant select, update on public.bb_tasks, public.bb_members to service_role;
    grant select on public.bb_config to service_role;
    create function public.rpc_get_user_role(p_email text) returns jsonb language sql as $$
      select case p_email
        when 'taskadmin@example.invalid' then '{"role":"admin","permissions":["tasks"]}'
        when 'otheradmin@example.invalid' then '{"role":"admin","permissions":["gallery"]}'
        when 'superadmin@example.invalid' then '{"role":"super_admin","permissions":[]}'
        else '{"role":"member","permissions":[]}'
      end::jsonb
    $$;
    insert into public.bb_tasks(id, title, description, department) values
      (42,'Parent A','<p>Brief A</p> [Project: Big Project]','Logistics'),
      (43,'Parent B','<p>Brief B</p>','media'),
      (9223372036854775807,'Bigint boundary',null,'hq');
    insert into public.bb_members values
      ('logistics@example.invalid','logistics@example.invalid','Editor','Member','Logistics Department','Member',null),
      ('media@example.invalid','media@example.invalid','Reader','Member','Media Crew','Member',null),
      ('nodept@example.invalid','nodept@example.invalid','No department','Officer',null,'Officer',null),
      ('officer@example.invalid','officer@example.invalid','Officer test','Member','HQ','Member','Officer'),
      ('taskadmin@example.invalid','taskadmin@example.invalid','Admin task','Member','Media','Member',null),
      ('otheradmin@example.invalid','otheradmin@example.invalid','Admin other','Member','Media','Member',null),
      ('superadmin@example.invalid','superadmin@example.invalid','Super admin','Member','HQ','Member',null),
      ('memberid','assignee@example.invalid','Verified Assignee','Corporal','HQ','Member',null);
    insert into public.bb_config(key,value) values
      ('bb_task_subtasks_42','[{"id":"sub_12_ab","text":"Legacy title","completed":true,"created_at":"2025-05-01T01:00:00.000Z"},{"id":"sub_12_ac","text":"Open checklist","completed":false},{"id":"invalid id","completed":true}]'),
      ('bb_task_subtasks_43','{bad-json'),
      ('bb_task_subtasks_999','[{"id":"sub_missing","text":"Orphan"}]'),
      ('bb_task_subtasks_9223372036854775808','[{"id":"sub_out_of_bounds","text":"Out of bounds"}]'),
      ('bb_task_subtasks_042','[{"id":"sub_noncanonical","text":"Noncanonical"}]'),
      ('bb_task_subtasks_42_extra','[{"id":"sub_other_key","text":"Unrelated"}]'),
      ('bb_project_statuses','{"big project":[{"id":"todo","label":"To do"},{"id":"finished","label":"Done"}]}');
  `);
  await db.exec(readFileSync('supabase/migrations/030_task_completion_status_labels.sql','utf8'));
  const migration = readFileSync('supabase/migrations/050_task_subtasks.sql','utf8');
  await db.exec(migration);
  await db.exec(migration);
  await db.exec(readFileSync('supabase/migrations/051_subtask_due_notifications.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/052_task_parent_completion.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/053_subtask_brief_sections.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/056_bind_task_sessions_to_members.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/057_protected_subtask_comments.sql','utf8'));
  await db.exec("update public.bb_portal_push_sessions set member_ic = email; insert into public.bb_portal_push_sessions(token_hash, email, expires_at) values (repeat('d', 64), 'logistics@example.invalid', now() + interval '10 minutes')");

  assert.equal((await db.query('select count(*)::int as count from public.bb_task_subtasks')).rows[0].count, 2);
  assert.equal((await db.query(`select count(*)::int as count from public.bb_config where key like 'bb_task_subtasks_%'`)).rows[0].count, 6);
  assert.deepEqual((await db.query('select legacy_id, title, status from public.bb_task_subtasks order by legacy_id')).rows, [
    { legacy_id: 'sub_12_ab', title: 'Legacy title', status: 'completed' },
    { legacy_id: 'sub_12_ac', title: 'Open checklist', status: 'todo' },
  ]);
  const fn = 'public.rpc_portal_task_brief_session(text, text, text, text, bigint, integer, integer, jsonb, jsonb)';
  const completeFn = 'public.rpc_portal_task_parent_complete(text, text, text, text, text)';
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await db.query("select has_function_privilege($1,$2,'execute') as allowed", [role, completeFn])).rows[0].allowed, false);
    assert.equal((await db.query("select has_function_privilege($1, 'public.rpc_portal_task_child_comment(text,text,text,text,text,text)', 'execute') as allowed", [role])).rows[0].allowed, false);
  }
  for (const role of ['anon', 'authenticated']) {
    assert.deepEqual((await db.query(`select has_table_privilege($1,'public.bb_task_subtasks','select, insert, update, delete') as "table", has_function_privilege($1,$2,'execute') as rpc`, [role, fn])).rows[0], { table: false, rpc: false });
  }

  const rpc = async (action, who = 'logistics', id = null, parent = null, offset = 0, limit = 100, patch = {}, expected = {}, email = who) => {
    const row = await db.query(
      'select public.rpc_portal_task_brief($1,$2,$3,$4,$5,$6,$7,$8,$9) as result',
      [action, who + '@example.invalid', email + '@example.invalid', id, parent, offset, limit, JSON.stringify(patch), JSON.stringify(expected)],
    );
    return row.rows[0].result;
  };
  const id = '591651f6-ee89-4407-9977-e6340d88717a';
  const id2 = '591651f6-ee89-4407-9977-e6340d88717b';
  await db.exec('set role service_role');
  const signedBrief = async (actor, hash) => (await db.query(
    'select public.rpc_portal_task_brief_session($1,$2,$3,$4) as result',
    ['task_brief', actor + '@example.invalid', hash.repeat(64), '42'],
  )).rows[0].result;
  assert.equal((await signedBrief('logistics', 'a')).task.id, '42');
  assert.equal((await signedBrief('logistics', 'b')).code, 'unauthenticated');
  assert.equal((await signedBrief('logistics', 'c')).code, 'forbidden');
  assert.equal((await signedBrief('logistics', 'd')).code, 'unauthenticated');
  assert.equal((await rpc('task_brief', 'nodept', '42')).code, 'forbidden');
  assert.equal((await rpc('task_brief', 'logistics', '42', null, 0, 100, {}, {}, 'media')).code, 'forbidden');
  const root = await rpc('task_brief', 'media', '9223372036854775807');
  assert.equal(root.task.id, '9223372036854775807');
  assert.equal(root.task.parent_task_id, null);
  assert.equal(root.parent, null);
  const list = await rpc('task_children', 'media', null, 42, 0, 1);
  assert.equal(list.hasMore, true);
  assert.equal(list.tasks[0].title, 'Legacy title');
  assert.equal(list.tasks[0].department, 'Logistics');
  assert.equal(list.tasks[0].project_name, 'Big Project');
  assert.equal(Object.hasOwn(list.tasks[0], 'description'), false);
  assert.equal(Object.hasOwn(list.tasks[0], 'attachments'), false);
  assert.equal(Object.hasOwn(list.tasks[0], 'links'), false);
  assert.equal((await rpc('task_children', 'media', null, 42, 1, 1)).hasMore, false);
  assert.equal((await rpc('task_child_create', 'media', id, 42, 0, 100, { title: 'Denied' })).code, 'forbidden');
  assert.equal((await rpc('task_child_create', 'otheradmin', id, 42, 0, 100, { title: 'Denied' })).code, 'forbidden');
  const created = (await rpc('task_child_create', 'logistics', id, 42, 0, 100, { title: 'Subtask' })).task;
  assert.equal(created.id, id);
  assert.equal(created.parent_task_id, '42');
  assert.equal(created.status, 'todo');
  assert.deepEqual((await rpc('task_child_create', 'logistics', id, 42, 0, 100, { title: 'Retry after edit' })).task, created);
  assert.equal((await rpc('task_child_create', 'media', id, 43, 0, 100, { title: 'UUID conflict' })).code, 'conflict');
  assert.equal((await rpc('task_child_create', 'superadmin', id2, 42, 0, 100, { title: 'Super admin allowed' })).task.id, id2);
  assert.equal((await rpc('task_brief', 'media', id)).parent.title, 'Parent A');
  const content = async (actor, hash, section, items, expected) => (await db.query(
    'select public.rpc_portal_task_child_content($1,$2,$3,$4,$5,$6) as result',
    [actor + '@example.invalid', hash.repeat(64), id, section, JSON.stringify(items), JSON.stringify(expected)],
  )).rows[0].result;
  const links = [{ id: 'lnk_reference', title: 'Reference', url: 'https://example.invalid/reference', created_at: '2026-12-02T00:00:00Z' }];
  const files = [{ id: 'att_reference', name: 'Reference.pdf', bucket: 'resources',
    path: 'tasks/' + id + '/1796169600000_reference.pdf', size: '1 KB', uploadedAt: '2026-12-02T00:00:00Z' }];
  assert.equal((await content('media', 'c', 'links', links, [])).code, 'forbidden');
  assert.deepEqual((await content('logistics', 'a', 'links', links, [])).task.links, links);
  assert.equal((await content('logistics', 'a', 'links', [], [])).saved, false);
  assert.equal((await content('logistics', 'a', 'attachments', files, [])).saved, true);
  assert.deepEqual((await rpc('task_brief', 'media', id)).task.attachments, files);
  const commentId = 'cmt_591651f6-ee89-4407-9977-e6340d88716a';
  const comment = async (actor, hash, operation, text = null) => (await db.query(
    'select public.rpc_portal_task_child_comment($1,$2,$3,$4,$5,$6) as result',
    [actor + '@example.invalid', hash.repeat(64), id, operation, commentId, text],
  )).rows[0].result;
  assert.equal((await comment('media', 'c', 'add', 'Outside department')).code, 'forbidden');
  assert.equal((await comment('logistics', 'c', 'add', 'Wrong session')).code, 'forbidden');
  const addedComment = await comment('logistics', 'a', 'add', 'Initial discussion');
  assert.equal(addedComment.task.comments[0].author_ic, 'logistics@example.invalid');
  assert.equal((await comment('logistics', 'a', 'add', 'Initial discussion')).task.comments.length, 1);
  assert.equal((await comment('logistics', 'a', 'edit', 'Updated discussion')).task.comments[0].text, 'Updated discussion');
  assert.equal((await rpc('task_brief', 'logistics', id)).task.comments[0].text, 'Updated discussion');
  assert.equal((await rpc('task_children', 'logistics', null, 42)).tasks.some(task => Object.hasOwn(task, 'comments')), false);
  assert.deepEqual((await comment('logistics', 'a', 'delete')).task.comments, []);
  assert.equal((await rpc('task_child_patch', 'media', id, null, 0, 100, { title: 'Forbidden' })).code, 'forbidden');
  assert.equal((await rpc('task_child_patch', 'taskadmin', id, null, 0, 100, { assignee_ic: 'missing@example.invalid' })).code, 'invalid');
  assert.equal((await rpc('task_child_patch', 'taskadmin', id, null, 0, 100, { status: 'unknown' })).code, 'invalid');
  const saved = await rpc('task_child_patch', 'taskadmin', id, null, 0, 100,
    { description: '<p>New text</p>', status: 'Done', due_date: '2026-12-20', assignee_ic: 'assignee@example.invalid' },
    { description: null },
  );
  assert.equal(saved.saved, true);
  assert.equal(saved.task.status, 'finished');
  assert.equal(saved.task.assignee_ic, 'memberid');
  assert.equal(saved.task.assignee_name, 'Verified Assignee');
  assert.equal(saved.task.due_date, '2026-12-20');
  assert.ok(saved.task.completed_at);
  const conflict = await rpc('task_child_patch', 'officer', id, null, 0, 100, { description: 'Overwrite' }, { description: null });
  assert.equal(conflict.saved, false);
  assert.equal(conflict.task.description, '<p>New text</p>');
  assert.equal((await rpc('task_child_patch', 'officer', id, null, 0, 100, { status: 'todo' })).task.completed_at, null);
  assert.equal((await rpc('task_child_delete', 'media', id)).code, 'forbidden');
  assert.equal((await rpc('task_child_delete', 'officer', id)).deleted, true);
  assert.equal((await db.query('select object_path from public.bb_task_subtask_storage_deletions')).rows[0].object_path, files[0].path);
  assert.equal((await rpc('task_child_delete', 'officer', id)).code, 'missing');
  await db.exec(`reset role;
    update public.bb_tasks set status = 'completed', due_date = '2025-01-03' where id = 42;
    update public.bb_tasks set due_date = '2025-01-04', assignee_name = 'Existing Task Assignee' where id = 43;
    update public.bb_task_subtasks set due_date = '2025-01-05', assignee_name = 'Child Assignee' where id = '591651f6-ee89-4407-9977-e6340d88717b';
    update public.bb_task_subtasks set due_date = '2025-01-06' where legacy_id = 'sub_12_ab';
    set role service_role;
  `);
  const summary = (await db.query("select public.rpc_weekly_task_summary('2025-01-04') as result")).rows[0].result;
  assert.equal(summary.length, 2);
  assert.deepEqual(summary.find(item => item.id === id2), {
    id: id2, title: 'Super admin allowed', assignee: 'Child Assignee', due_date: '2025-01-05',
    parent_id: '42', parent_title: 'Parent A', project: 'Big Project',
  });
  const notices = (await db.query('select public.rpc_task_reminder_assignments() as result')).rows[0].result;
  assert.equal(notices.length, 2);
  assert.deepEqual(notices.find(item => item.assignee_name === 'Child Assignee'), {
    due_day: '2025-01-05', assignee_ic: null, assignee_email: null, assignee_name: 'Child Assignee', reminder_kind: 'overdue',
  });
  const complete = async (hash, who = 'logistics', confirmation = null, target = 'finished', parentId = '42') => (await db.query(
    'select public.rpc_portal_task_parent_complete($1, $2, $3, $4, $5) as result',
    [who + '@example.invalid', hash.repeat(64), parentId, target, confirmation],
  )).rows[0].result;
  await db.exec("update public.bb_tasks set status = 'todo' where id = 42");
  assert.equal((await complete('b')).code, 'unauthenticated');
  assert.equal((await complete('c', 'media')).code, 'forbidden');
  assert.equal((await complete('a', 'logistics', null, 'todo')).code, 'invalid');
  const preview = await complete('a');
  assert.equal(preview.openCount, 2);
  assert.equal((await signedBrief('logistics', 'a')).task.status, 'todo');
  // A newly added child changes what the member must confirm.
  await rpc('task_child_create', 'logistics', id, 42, 0, 100, { title: 'Changed during confirmation' });
  const changed = await complete('a', 'logistics', preview.confirmation);
  assert.equal(changed.openCount, 3);
  assert.notEqual(changed.confirmation, preview.confirmation);
  assert.equal((await signedBrief('logistics', 'a')).task.status, 'todo');
  const finished = await complete('a', 'logistics', changed.confirmation);
  assert.equal(finished.task.status, 'finished');
  assert.equal(finished.completedSubtasks, 3);
  assert.ok(finished.task.completed_at);
  const afterCompletion = await rpc('task_children', 'logistics', null, 42);
  assert.equal(afterCompletion.tasks.find(item => item.title === 'Legacy title').status, 'completed');
  assert.equal(afterCompletion.tasks.filter(item => item.status === 'finished').length, 3);
  assert.equal((await complete('a', 'logistics', changed.confirmation)).completedSubtasks, 0);
  await db.exec("update public.bb_tasks set status = 'todo' where id = 42");
  assert.deepEqual((await rpc('task_children', 'logistics', null, 42)).tasks, afterCompletion.tasks);
  assert.equal((await complete('c', 'media', null, 'completed', '43')).completedSubtasks, 0);
  await db.exec('reset role; delete from public.bb_tasks where id = 42');
  assert.equal((await db.query('select count(*)::int as count from public.bb_task_subtasks')).rows[0].count, 0);
  console.log('PostgreSQL task-subtask migration, authorization, CRUD, atomic parent completion, weekly summary and reminders passed.');

  if (process.argv.includes('--benchmark')) {
    await db.exec(`
      insert into public.bb_tasks (id, title, department, project_name)
      select id, 'Parent ' || id, 'Logistics', 'Big project' from generate_series(1000, 1999) id;
      insert into public.bb_task_subtasks (parent_task_id, title, description)
      select parent.id, 'Child ' || series.id, repeat(md5((parent.id * series.id)::text), 50)
      from public.bb_tasks parent cross join generate_series(1, 24) series(id) where parent.id between 1000 and 1999;
      analyze public.bb_tasks;
      analyze public.bb_task_subtasks;
      select set_config('work_mem', '16MB', false);
    `);
    const childId = (await db.query('select id from public.bb_task_subtasks where parent_task_id = 1000 limit 1')).rows[0].id;
    await db.exec('set role service_role');
    await rpc('task_children');
    await rpc('task_brief', 'logistics', childId);
    await measure('Existing parent primary-key lookup', () => db.query('select * from public.bb_tasks where id = 1000'));
    await measure('Protected child brief', () => rpc('task_brief', 'logistics', childId));
    await measure('Protected first 100 child summaries', () => rpc('task_children'));
  }
  await db.close();
}

main().catch(error => {
  console.error(error.message, error.detail || '', error.where || '');
  process.exitCode = 1;
});
