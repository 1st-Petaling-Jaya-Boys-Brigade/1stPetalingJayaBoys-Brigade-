const assert = require('node:assert/strict');
const { createHash, pbkdf2Sync, randomBytes, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const project = 'https://fixture.supabase.co';
const web = 'https://1st-petaling-jaya-boys-brigade.github.io';
const form = 'FORM-10000000-0000-0000-0000-000000000000';
const reference = 'form-signature:' + form + '/0.png';
const digest = token => createHash('sha256').update(token).digest('hex');

function memberFixture(ic, password) {
  return { ic, email: 'family@example.test', department: 'HQ', password };
}

for (const origin of [web, 'https://localhost']) {
  test('private files require the correct account and permission from ' + origin, async () => {
    let handler;
    const signed = [];
    const password = randomBytes(24).toString('hex');
    const salt = Buffer.alloc(16, 5);
    const verifier = 'pbkdf2:sha256:100000:' + salt.toString('hex') + ':' +
      pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');
    const issued = [];
    const src = readFileSync(resolve(__dirname, '../functions/portal-web-push/index.ts'), 'utf8')
      .replace(/^import .*;\r?\n/gm, '');
    runInNewContext(stripTypeScriptTypes(src), {
      URL, URLSearchParams, Request, Response, AbortSignal, TextEncoder, crypto: webcrypto, console,
      Deno: { env: { get: key => ({ SUPABASE_URL: project, SUPABASE_SERVICE_ROLE_KEY: 'fixture-service' })[key] },
        serve(fn) { handler = fn; } },
      createRemoteJWKSet: () => null, isTaskAction: () => false, isParentTaskWriteAction: () => false,
      fetch: async (url, opts) => {
        const path = new URL(url);
        assert.equal(opts.headers.apikey, 'fixture-service');
        if (path.pathname === '/rest/v1/bb_portal_push_sessions') {
          if (opts.method === 'POST') {
            issued.push(JSON.parse(opts.body));
            return new Response(null, { status: 201 });
          }
          const key = path.searchParams.get('token_hash');
          const memberIc = key === 'eq.' + digest('a'.repeat(64)) ? 'owner' :
            key === 'eq.' + digest('b'.repeat(64)) ? 'other' : null;
          return Response.json(memberIc ? [{ member_ic: memberIc, email: 'family@example.test',
            expires_at: new Date(Date.now() + 60000).toISOString() }] : []);
        }
        if (path.pathname === '/rest/v1/bb_members') {
          return Response.json([memberFixture(path.searchParams.get('ic').slice(3), verifier)]);
        }
        if (path.pathname === '/rest/v1/bb_config') return Response.json([]);
        if (path.pathname === '/rest/v1/rpc/rpc_claim_portal_push_limit') return Response.json(true);
        if (path.pathname === '/rest/v1/rpc/rpc_verify_admin_session') {
          const { p_token: token } = JSON.parse(opts.body);
          const permissions = token === 'c'.repeat(64) ? ['orders'] : token === 'd'.repeat(64) ? ['uniform'] : [];
          return Response.json({ valid: permissions.length > 0, permissions });
        }
        if (path.pathname === '/rest/v1/bb_orders') {
          return Response.json([{ ic: 'owner', items: { answers: { Signature: reference } } }]);
        }
        if (path.pathname.startsWith('/storage/v1/object/sign/')) {
          signed.push(path.pathname);
          assert.equal(JSON.parse(opts.body).expiresIn, 120);
          return Response.json({ signedURL: path.pathname.replace('/storage/v1', '') + '?token=synthetic' });
        }
        assert.fail('Unexpected fixture request ' + path.pathname);
      }
    });
    async function request(action, token, member, order = form, attachment = reference) {
      const result = await handler(new Request(project + '/functions/v1/portal-web-push', {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, token: token.repeat(64), member, order, reference: attachment })
      }));
      assert.equal(result.headers.get('Cache-Control'), 'no-store');
      const body = await result.json();
      if (!result.ok) assert.equal(body.url, undefined);
      return result.status;
    }
    assert.equal(await request('form_signature_view', 'a', 'owner'), 200);
    assert.equal(await request('form_signature_view', 'b', 'other'), 404);
    assert.equal(await request('form_signature_view', 'b', 'owner'), 403);
    assert.equal(await request('form_signature_view', 'a', 'owner', form, reference.replace('/0', '/1')), 404);
    assert.equal(await request('form_signature_view_admin', 'c', ''), 200);
    assert.equal(await request('form_signature_view_admin', 'd', ''), 403);
    assert.equal(await request('payment_proof_view', 'c', '', 'BB-AAAAAAAAAAAAAAAA'), 403);
    assert.equal(await request('payment_proof_view', 'd', '', 'BB-AAAAAAAAAAAAAAAA'), 200);
    assert.equal(signed.length, 3);
    const login = await handler(new Request(project + '/functions/v1/portal-web-push', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'session', email: 'family@example.test', password,
        member: 'owner', remember: false })
    }));
    assert.equal(login.status, 200);
    const session = await login.json();
    assert.equal(session.memberIc, 'owner');
    assert.equal(issued.length, 1);
    assert.equal(issued[0].member_ic, session.memberIc);
    assert.equal(issued[0].token_hash, digest(session.token));
  });
}
