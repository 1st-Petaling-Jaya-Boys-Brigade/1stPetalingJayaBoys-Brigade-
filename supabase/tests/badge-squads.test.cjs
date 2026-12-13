// node supabase/tests/badge-squads.test.cjs /path/to/pglite/dist/index.cjs
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const migration = ['058_badge_squads.sql', '059_badge_self_tracking.sql', '060_badge_squad_saves.sql']
  .map(file => readFileSync('supabase/migrations/' + file, 'utf8')).join('\n');

async function fixture(PGlite) {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create table bb_members(ic text primary key, name text, rank text, squad text, email text, department text);
    create table bb_config(key text primary key, value text);
    create table bb_portal_push_sessions(token_hash text primary key, email text, expires_at timestamptz);
    create table bb_member_badges(id bigserial primary key, ic text unique, badge_data text, updated_at timestamptz);
    create table bb_audit_logs(actor_id text not null, actor_role text, action text not null, target_type text not null, target_id text, details jsonb);
    grant all on bb_member_badges to anon, authenticated;
    create policy old_access on bb_member_badges using (true) with check (true);
    create function rpc_verify_admin_session(p_token text) returns json language sql as $$
      select case p_token when 'admin' then '{"valid":true,"scope":"admin","permissions":["badges"],"officer_email":"admin@example.invalid"}'::json
        when 'root' then '{"valid":true,"scope":"super_admin","officer_email":"root@example.invalid"}'::json
        when 'other' then '{"valid":true,"scope":"admin","permissions":["members"]}'::json
        else '{"valid":false}'::json end
    $$;
    insert into bb_members values
      ('a','Alicia Tan','Corporal','Hotel','a@example.invalid','Media'),
      ('b','Ben Lee','Sergeant','Hotel','b@example.invalid','Media'),
      ('c','Chen Lim','Private','Hotel','c@example.invalid','Media'),
      ('d','Darshan Kumar','Private','Alpha','d@example.invalid','HQ'),
      ('e','Emily Chan','Private','Alpha','e@example.invalid','HQ'),
      ('x','Archived','Private','Alpha','x@example.invalid','deleted');
    insert into bb_member_badges(ic,badge_data) values ('c','{"bb4":true,"bb6":{"advanced":true}}');
  `);
  const tokens = {};
  for (const id of ['a', 'b', 'c', 'd', 'e', 'x']) {
    tokens[id] = randomBytes(32).toString('hex');
    await db.query("insert into bb_portal_push_sessions values ($1,$2,now()+interval '1 hour')",
      [createHash('sha256').update(tokens[id]).digest('hex'), id + '@example.invalid']);
  }
  await db.exec(migration);
  await db.exec(migration);
  await db.exec('set role anon');
  return { db, tokens };
}

async function main() {
  const { PGlite } = require(resolve(process.argv[2]));
  const { db, tokens } = await fixture(PGlite);
  // Supabase preloads safeupdate for the API role. PGlite does not include it.
  const { rows: [save] } = await db.query(
    "select prosrc from pg_proc where oid = 'public.rpc_admin_badge_squads(text,jsonb,text)'::regprocedure");
  for (const [statement] of save.prosrc.matchAll(/\bdelete\s+from\s+public\.bb_badge_\w+[^;]*;/gi)) {
    assert.match(statement, /\bwhere\b/i, 'The hosted API rejects unfiltered deletes even on an empty roster');
  }
  const denied = { code: '42501' };
  const admin = async (token, squads, revision) => (await db.query(
    'select rpc_admin_badge_squads($1,$2,$3) as result', [token, JSON.stringify(squads) ?? null, revision ?? null])).rows[0].result;
  const tracker = async (id, target, progress, revision, actor = id) => (await db.query(
    'select rpc_badge_tracker($1,$2,$3,$4,$5) as result',
    [tokens[id], actor, target, JSON.stringify(progress) ?? null, revision ?? null])).rows[0].result;
  for (const role of ['anon', 'authenticated']) {
    await db.exec('set role ' + role);
    for (const table of ['bb_badge_squads', 'bb_badge_assignments', 'bb_badge_active_members', 'bb_member_badges']) {
      await assert.rejects(db.query('select * from ' + table), denied);
    }
    await assert.rejects(db.query("update bb_member_badges set badge_data = '{}'"), denied);
    await assert.rejects(db.query("insert into bb_member_badges(ic) values ('a')"), denied);
    await assert.rejects(admin('other'), denied);
    await assert.rejects(admin('invalid'), denied);
  }
  const before = await admin('admin');
  assert.equal(before.members.length, 5);
  assert.deepEqual(before.squads, []);
  const emptySquad = [{ name: 'A1', leader: null, members: [] }];
  const created = await admin('root', emptySquad, before.revision);
  assert.deepEqual(created.squads, emptySquad);
  assert.deepEqual((await admin('admin')).squads, emptySquad);
  await assert.rejects(admin('other', [], created.revision), denied);
  await assert.rejects(admin('admin', [...emptySquad, ...emptySquad], created.revision), { code: '23505' });
  const renamed = await admin('admin', [{ name: 'a1', leader: null, members: ['c'] }], created.revision);
  assert.equal(renamed.squads[0].name, 'a1');
  const cleared = await admin('admin', [], renamed.revision);
  assert.deepEqual(cleared.squads, []);
  assert.equal(cleared.revision, before.revision);
  const unassigned = await tracker('c', 'c');
  assert.equal(unassigned.editable, true);
  const own = await tracker('c', 'c', { ...unassigned.progress, bb1: true }, unassigned.revision);
  assert.equal(own.progress.bb1, true);
  const noLeader = await admin('admin', [{ name: 'North', leader: null, members: ['c'] }], before.revision);
  assert.equal((await tracker('c', 'c')).editable, true);
  const ownUpdated = await tracker('c', 'c', { ...own.progress, bb1: false }, own.revision);
  await assert.rejects(tracker('a', 'c'), denied);
  const squads = [{ name: 'North', leader: 'a', members: ['c','e'] }, { name: 'South', leader: 'b', members: ['d'] }];
  const first = await admin('root', squads, noLeader.revision);
  await assert.rejects(tracker('c', 'c', {}, ownUpdated.revision), denied);
  await assert.rejects(admin('admin', [], before.revision), { code: '40001' });
  await assert.rejects(admin('admin', [...squads, { name: 'West', leader: 'b', members: ['c'] }], first.revision), { code: '23505' });
  await assert.rejects(admin('admin', [{ name: 'East', leader: 'x', members: [] }], first.revision), { code: '22023' });
  await assert.rejects(admin('admin', [...squads, { name: 'north', leader: null, members: [] }], first.revision), { code: '23505' });
  assert.deepEqual((await admin('admin')).squads, squads);
  const reassigned = [{ ...squads[0], members: [] }, { ...squads[1], members: ['c','d'] }];
  const changed = await admin('admin', reassigned, first.revision);
  assert.deepEqual((await admin('admin')).squads, reassigned);
  assert.equal((await tracker('e', 'e')).editable, true);
  await assert.rejects(tracker('a', 'c'), denied);
  assert.equal((await tracker('b', 'c')).editable, true);
  assert.equal((await admin('admin', squads, changed.revision)).revision, first.revision);

  const self = await tracker('c', 'c');
  assert.equal(self.editable, false);
  assert.equal(self.progress.bb4, true);
  assert.deepEqual(self.members, []);
  await assert.rejects(tracker('c', 'c', {}, self.revision), denied);
  assert.equal((await tracker('a', 'a')).editable, true, 'A leader without a leader of their own can self-track');
  await assert.rejects(tracker('c', 'e'), denied);
  await assert.rejects(tracker('b', 'c'), denied);
  await assert.rejects(tracker('b', 'c', {}, self.revision), denied);
  await assert.rejects(tracker('a', 'd', null, null, 'b'), denied);
  const view = await tracker('a', 'c');
  assert.equal(view.editable, true);
  assert.deepEqual(view.members.map(m => m.ic), ['c','e']);
  await assert.rejects(tracker('a', 'c', [], view.revision), { code: '22023' });
  const progress = { ...view.progress, bb6: { advanced: true, advancedDate: '2026-12-12' } };
  const saved = await tracker('a', 'c', progress, view.revision);
  assert.deepEqual((await tracker('c', 'c')).progress, progress);
  await assert.rejects(tracker('a', 'c', {}, view.revision), { code: '40001' });
  const blank = await tracker('b', 'd');
  await tracker('b', 'd', { bb4: true }, blank.revision);
  assert.equal((await tracker('d', 'd')).progress.bb4, true);
  const moved = await admin('admin', [{ name: 'New squad', leader: 'b', members: ['c'] }], first.revision);
  await assert.rejects(tracker('a', 'c', {}, saved.revision), denied);
  await assert.rejects(tracker('a', 'c'), denied);
  assert.deepEqual((await tracker('b', 'c')).progress, progress);
  assert.equal((await tracker('e', 'e')).editable, true, 'Removing an assignment restores self-tracking');
  await db.exec("reset role; update bb_members set email='b@example.invalid' where ic='d'; set role anon");
  await assert.rejects(tracker('b', 'c'), denied);
  await db.exec("reset role; update bb_members set department='deleted' where ic='d'; set role anon");
  await assert.rejects(tracker('b', 'c'), denied);
  await db.exec("reset role; update bb_portal_push_sessions set member_ic='b' where email='b@example.invalid'; set role anon");
  assert.equal((await tracker('b', 'c')).editable, true);
  await assert.rejects(tracker('b', 'd', null, null, 'd'), denied);
  await db.exec("reset role; update bb_members set department='deleted' where ic='b'; set role anon");
  await assert.rejects(tracker('b', 'c'), denied);
  assert.equal((await admin('admin')).squads[0].leader, null);
  assert.equal((await tracker('c', 'c')).editable, true, 'A deactivated leader no longer prevents self-tracking');
  await assert.rejects(admin('admin', [], moved.revision), { code: '40001' });
  await db.exec("reset role; insert into bb_config values ('bb_blocked_emails', '[{\"email\":\"a@example.invalid\"}]'); update bb_portal_push_sessions set expires_at=now() where email='c@example.invalid'; set role anon");
  await assert.rejects(tracker('a', 'a'), denied);
  await assert.rejects(tracker('c', 'c'), denied);
  await db.exec('reset role');
  const selfAudits = await db.query("select actor_id, target_id from bb_audit_logs where action='badge.member_update' and actor_role='member'");
  assert.deepEqual(selfAudits.rows, Array(2).fill({ actor_id: 'c', target_id: 'c' }));
  const audits = await db.query("select actor_id, target_id from bb_audit_logs where action='badge.member_update' and actor_role='squad_leader' order by target_id");
  assert.deepEqual(audits.rows, [{ actor_id: 'a', target_id: 'c' }, { actor_id: 'b', target_id: 'd' }]);
  await db.close();
  console.log('Badge migration, direct access, roster changes, self, cross-squad, family, stale and revoked sessions passed.');
}

module.exports = { fixture };
if (require.main === module) main().catch(error => { console.error(error.message, error.where, error.stack); process.exitCode = 1; });
