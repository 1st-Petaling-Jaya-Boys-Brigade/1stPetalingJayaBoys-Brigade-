const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');

// Run directly with the local PGlite dist/index.cjs path as the first argument.
const { PGlite } = require(resolve(process.argv[2]));

test('database authorizes orders and responses by verified identity and file access by the server', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema storage;
      create table storage.buckets(id text primary key, public boolean);
      create table storage.objects(bucket_id text, name text);
      alter table storage.objects enable row level security;
      grant usage on schema storage to anon, authenticated;
      grant all on storage.objects to anon, authenticated;
      create policy legacy_storage on storage.objects using (true);
      create table public.bb_orders(id bigint generated always as identity, order_number text not null,
        ic text, email text, status text, items json, has_payment_proof boolean default false);
      create table public.bb_config (key text, value text);
      create table public.bb_members(ic text, email text, department text);
      create table public.bb_portal_push_sessions(token_hash text, member_ic text, email text, expires_at timestamptz);
      alter table public.bb_orders enable row level security;
      alter table public.bb_config enable row level security;
      grant all on public.bb_orders, public.bb_config to anon, authenticated;
      create policy legacy_orders on public.bb_orders using (true);
      create policy legacy_config on public.bb_config using (true);
      create function public.bb_account_email_is_unblocked(text) returns boolean language sql as 'select $1 <> ''blocked@example.test''';
      create function public.rpc_verify_admin_session(p_token text) returns json language sql as $$
        select case p_token when repeat('a',64) then '{"valid":true,"permissions":["uniform"]}'
          when repeat('b',64) then '{"valid":true,"permissions":["orders"]}'
          when repeat('c',64) then '{"valid":true,"scope":"super_admin"}'
          else '{"valid":false}' end::json
      $$;
      insert into public.bb_members values ('member-a','same@example.test','HQ'),
        ('member-b','same@example.test','HQ'), ('blocked','blocked@example.test','HQ');
      insert into public.bb_portal_push_sessions
        select encode(sha256(convert_to(repeat(initial,64),'UTF8')),'hex'), ic, email, expiry
        from (values ('d','member-a','same@example.test',now()+interval '1 day'),
          ('e','member-b','same@example.test',now()+interval '1 day'),
          ('f','member-a','same@example.test',now()-interval '1 day'),
          ('1','blocked','blocked@example.test',now()+interval '1 day')) x(initial,ic,email,expiry);
      insert into public.bb_orders(order_number,ic,email,status,items) values
        ('BB-FIXTURE','member-a','same@example.test','pending','[{"notes":"private-order"}]'),
        ('FORM-FIXTURE','member-a','same@example.test','submitted','{"answers":{"private":"synthetic-signature"}}'),
        ('BB-LEGACY','member-a','same@example.test','submitted',to_json('{"form_id":"fixture","answers":{"private":"legacy-attachment"}}'::text));
      insert into public.bb_config values ('bb_form_responses_old', 'legacy-private-data'), ('bb_custom_forms','[]');
      insert into storage.buckets values ('form-signatures',true), ('uniform-payment-proofs',true), ('receipts',true), ('gallery',true);
      insert into storage.objects values ('form-signatures','signature.png'), ('uniform-payment-proofs','proof.pdf'),
        ('receipts','legacy.jpg'), ('gallery','catalog.png');
    `);
    const records = async () => (await db.query('select order_number from bb_orders order by order_number')).rows.map(row => row.order_number);
    await db.exec('set role anon');
    if (process.env.TEST_WITHOUT_MIGRATION) assert.deepEqual(await records(), []);
    await db.exec('reset role');
    await db.exec(readFileSync(resolve(__dirname, '../migrations/061_private_realtime_records.sql'), 'utf8'));
    await db.exec('set role anon');
    async function headers(value) {
      await db.query("select set_config('request.headers',$1,false)", [JSON.stringify(value)]);
    }
    async function member(letter) {
      await headers({ 'x-portal-member-token': letter.repeat(64) });
    }
    assert.deepEqual(await records(), []);
    for (const letter of ['e', 'f', '1']) {
      await member(letter);
      assert.deepEqual(await records(), []);
    }
    await member('d');
    assert.deepEqual(await records(), ['BB-FIXTURE', 'BB-LEGACY', 'FORM-FIXTURE']);
    await assert.rejects(db.exec("insert into bb_orders(order_number,ic,status) values ('BB-FAKE','member-b','pending')"));
    await assert.rejects(db.exec("update bb_orders set status='paid' where order_number='BB-FIXTURE'"));
    await assert.rejects(db.exec("update bb_orders set items='[]' where order_number='FORM-FIXTURE'"));
    assert.equal((await db.query("update bb_orders set status='cancelled' where order_number='BB-FIXTURE' returning status")).rows[0].status, 'cancelled');
    for (const [letter, expected] of [['a',['BB-FIXTURE']], ['b',['BB-LEGACY','FORM-FIXTURE']], ['c',['BB-FIXTURE','BB-LEGACY','FORM-FIXTURE']]]) {
      await headers({ 'x-portal-admin-token': letter.repeat(64) });
      assert.deepEqual(await records(), expected);
      assert.deepEqual((await db.query('select name from storage.objects')).rows, [{ name: 'catalog.png' }]);
      assert.deepEqual((await db.query('select key from bb_config')).rows, [{ key: 'bb_custom_forms' }]);
    }
    await db.exec('reset role');
    assert.deepEqual((await db.query('select id from storage.buckets where public')).rows, [{ id: 'gallery' }]);
    await db.exec('set role authenticated');
    await headers({});
    assert.deepEqual(await records(), []);
    assert.deepEqual((await db.query('select name from storage.objects')).rows, [{ name: 'catalog.png' }]);
  } finally {
    await db.close();
  }
});
