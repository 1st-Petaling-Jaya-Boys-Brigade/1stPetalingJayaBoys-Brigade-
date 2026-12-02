const assert = require('node:assert/strict');
const { createHash, pbkdf2Sync } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

// node supabase/tests/verified-account-writes.test.cjs /path/to/pglite/dist/index.cjs
const packagePath = process.argv[2];
if (!packagePath) throw new Error('Supply the local PGlite package dist/index.cjs path.');
const { PGlite } = require(resolve(packagePath));

async function main() {
  const db = new PGlite();
  const current = 'current fixture password';
  const replacement = 'new fixture password';
  const legacy = Buffer.from(current).toString('base64');
  const originalDigest = (salt) => `pbkdf2:sha256:100000:${salt}:${pbkdf2Sync(current, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex')}`;
  const token = 'a'.repeat(64);
  const oldToken = 'b'.repeat(64);
  const hash = value => createHash('sha256').update(value).digest('hex');
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema extensions;
    create table public.bb_members(ic text primary key, email text, name text, department text,
      password text, media_consent boolean default false, photo_url text);
    create table public.bb_config(key text primary key, value text, updated_at timestamptz default now());
    create table public.audit_fixture(event jsonb);
    create table public.bb_audit_logs(actor_id text, actor_role text, action text, target_type text, target_id text, details jsonb);
    insert into public.bb_config(key,value) values ('bb_blocked_emails','["LEGACY@example.invalid"]'),
      ('bb_consent_first', '{"parental_consent_signed":true}');

    create function public.rpc_verify_admin_session(p_token text) returns json language sql stable as $$
      select case p_token when 'members-admin' then '{"valid":true,"scope":"admin","permissions":["members"],"officer_email":"admin@example.invalid"}'::json
        when 'gallery-admin' then '{"valid":true,"scope":"admin","permissions":["gallery"],"officer_email":"gallery@example.invalid"}'::json
        else '{"valid":false}'::json end
    $$;
    create function public.bb_require_admin_members(p_token text) returns void language plpgsql stable as $$
    begin
      if not coalesce((public.rpc_verify_admin_session(p_token)->'permissions')::jsonb ? 'members', false) then
        raise exception 'Member administration session required' using errcode = '42501';
      end if;
    end;
    $$;
    create function public.rpc_get_user_role(p_email text) returns jsonb language sql stable as $$
      select jsonb_build_object('is_super_admin', p_email = 'super@example.invalid');
    $$;
    create function public.rpc_append_admin_config_audit(p_token text, p_event jsonb) returns boolean language plpgsql as $$
    begin
      if p_event->>'target_id' = 'reject-audit@example.invalid' then return false; end if;
      insert into public.audit_fixture values(p_event || jsonb_build_object('actor_id',public.rpc_verify_admin_session(p_token)->>'officer_email'));
      return true;
    end;
    $$;

    -- PGlite has SHA-256 but no pgcrypto extension. Build standard HMAC from the
    -- pads for these two test passwords, then compare the output with Node crypto.
    create table extensions.hmac_test_pads(secret bytea primary key, outer_pad bytea, inner_pad bytea);
    create function extensions.hmac(data bytea, key bytea, algorithm text) returns bytea language sql immutable strict as $$
      select sha256(outer_pad || sha256(inner_pad || data)) from extensions.hmac_test_pads where secret = key and algorithm = 'sha256';
    $$;
    create function extensions.digest(data text, algorithm text) returns bytea language sql immutable strict as $$
      select case when algorithm = 'sha256' then sha256(convert_to(data, 'UTF8')) end;
    $$;
    create function extensions.gen_random_bytes(byte_count integer) returns bytea language sql volatile as $$
      select substring(decode(replace(gen_random_uuid()::text, '-', ''), 'hex') from 1 for byte_count);
    $$;
  `);
  for (const password of [current, replacement]) {
    const padded = Buffer.alloc(64);
    padded.write(password);
    const makePad = xor => Buffer.from(padded.map(byte => byte ^ xor));
    await db.query('insert into extensions.hmac_test_pads values ($1, $2, $3)', [Buffer.from(password), makePad(0x5c), makePad(0x36)]);
  }
  await db.exec(readFileSync('supabase/migrations/032_portal_web_push.sql', 'utf8'));
  await db.exec(readFileSync('supabase/migrations/055_verified_account_writes.sql', 'utf8'));
  await db.query(`insert into public.bb_members(ic,email,name,password) values
    ('first','family@example.invalid','First Member',$1),
    ('second','family@example.invalid','Second Member',$1),
    ('third','family@example.invalid','Third Member',$2),
    ('legacy','legacy@example.invalid','Legacy Member',$3),
    ('upgrade','upgrade@example.invalid','Upgrade Fixture',$3),
    ('locked','locked@example.invalid','Lockout Fixture',$3)`,
  [originalDigest('1'.repeat(32)), originalDigest('2'.repeat(32)), legacy]);
  await db.query(`insert into public.bb_portal_push_sessions(token_hash,email,expires_at,member_ic) values
    ($1,'family@example.invalid',now() + interval '1 hour','first'),
    ($2,'family@example.invalid',now() + interval '1 hour',null)`, [hash(token), hash(oldToken)]);

  const call = async (name, sqlArgs, params) => (await db.query(`select public.${name}(${sqlArgs}) as result`, params)).rows[0].result;
  const block = (adminToken, action, email, reason = null) => call('rpc_admin_update_block_list', '$1,$2,$3,$4', [adminToken, action, email, reason]);
  const profile = (memberToken, member, updates) => call('rpc_update_member_profile', '$1,$2,$3', [memberToken, member, JSON.stringify(updates)]);
  const changePassword = (member, old, next, upgrade = false) => call('rpc_change_member_password', '$1,$2,$3,$4', [member, old, next, upgrade]);
  await db.exec('set role anon');
  await assert.rejects(() => block('invalid-session', 'block', 'other@example.invalid'), { code: '42501' });
  await assert.rejects(() => block('gallery-admin', 'block', 'other@example.invalid'), { code: '42501' });
  assert.equal((await block('members-admin', 'block', 'super@example.invalid')).code, 'protected_account');
  assert.equal((await block('members-admin', 'block', 'admin@example.invalid')).code, 'protected_account');
  const blocked = await block('members-admin', 'block', ' New@Example.Invalid ', 'Fixture restriction');
  assert.equal(blocked.saved, true);
  assert.equal(blocked.entries[1].email, 'new@example.invalid');
  assert.equal(blocked.entries[1].blocked_by, 'admin@example.invalid');
  assert.equal((await block('members-admin', 'block', 'new@example.invalid')).code, 'already_blocked');
  assert.equal((await block('members-admin', 'update_reason', 'legacy@example.invalid', 'Updated legacy reason')).entries[0].reason, 'Updated legacy reason');
  await assert.rejects(() => block('members-admin', 'block', 'reject-audit@example.invalid'), /write block-list audit/);
  assert.equal((await block('members-admin', 'unblock', 'new@example.invalid')).entries.length, 1);

  await assert.rejects(() => profile(oldToken, 'first', { media_consent: true }), { code: '42501' });
  await assert.rejects(() => profile(token, 'second', { media_consent: true }), { code: '42501' });
  await assert.rejects(() => profile(token, 'first', { department: 'HQ' }), { code: '22023' });
  assert.equal(await profile(token, 'first', { media_consent: true }), true);
  assert.equal(await profile(token, 'first', { photo_url: 'https://example.invalid/storage/v1/object/public/avatars/family@example.invalid.jpg?t=123' }), true);
  await block('members-admin', 'block', 'family@example.invalid');
  await assert.rejects(() => profile(token, 'first', { media_consent: false }), { code: '42501' });
  assert.equal((await changePassword('first', current, replacement)).code, 'invalid_credentials');
  await block('members-admin', 'unblock', 'family@example.invalid');

  for (let count = 0; count < 5; count++) {
    assert.equal((await changePassword('locked', 'incorrect old password', replacement)).code, 'invalid_credentials');
  }
  assert.equal((await changePassword('locked', current, replacement)).code, 'rate_limited');
  assert.equal((await changePassword('upgrade', current, replacement, true)).code, 'invalid_input');
  assert.equal((await changePassword('upgrade', current, current, true)).saved, true);
  assert.equal((await changePassword('first', current, replacement)).saved, true);
  await db.exec('reset role');

  const rows = (await db.query(`select ic, media_consent, password, photo_url from public.bb_members order by ic`)).rows;
  assert.equal(rows[0].media_consent, true);
  assert.equal(rows.find(member => member.ic === 'second').media_consent, false);
  assert.match(rows[0].photo_url, /family@example.invalid\.jpg\?t=123$/);
  const stored = rows[0].password;
  assert.equal(stored, rows.find(member => member.ic === 'second').password);
  assert.equal(rows.find(member => member.ic === 'third').password, originalDigest('2'.repeat(32)));
  const [, , rounds, salt, digest] = stored.split(':');
  assert.equal(digest, pbkdf2Sync(replacement, Buffer.from(salt, 'hex'), Number(rounds), 32, 'sha256').toString('hex'));
  const prefs = (await db.query(`select value::jsonb as consent from public.bb_config where key = 'bb_consent_first'`)).rows[0].consent;
  assert.deepEqual(prefs, { parental_consent_signed: true });
  const memberAudits = (await db.query(`select actor_id, action, target_id, details from public.bb_audit_logs order by action`)).rows;
  assert.deepEqual(memberAudits, [
    { actor_id: 'upgrade@example.invalid', action: 'auth.credential_migrated', target_id: 'upgrade', details: null },
    { actor_id: 'family@example.invalid', action: 'auth.password_change', target_id: 'first', details: null },
    { actor_id: 'family@example.invalid', action: 'member.media_consent_update', target_id: 'first', details: { media_consent: true } },
  ]);
  const audits = (await db.query(`select event from public.audit_fixture`)).rows.map(row => row.event);
  assert.deepEqual(audits.map(event => event.action), [
    'admin.block_email', 'admin.update_block_reason', 'admin.unblock_email', 'admin.block_email', 'admin.unblock_email'
  ]);
  assert.equal(audits.every(event => event.actor_id === 'admin@example.invalid'), true);
  await db.close();
  console.log('Verified administrator block-list writes, exact member profile updates, and server-checked password updates passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
