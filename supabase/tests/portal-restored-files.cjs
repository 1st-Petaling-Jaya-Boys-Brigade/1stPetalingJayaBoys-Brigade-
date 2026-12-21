const assert = require('node:assert/strict');
const { createHash, randomUUID, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { runInNewContext } = require('node:vm');

const project = 'https://restore.example.test';
const formOrder = 'FORM-10000000-0000-0000-0000-000000000000';
const reference = 'form-signature:' + formOrder + '/0.png';
const receipt = 'BB-AAAAAAAAAAAAAAAA';
const restored = JSON.parse(readFileSync('/restored/records.json', 'utf8'));
const hash = value => createHash('sha256').update(value).digest('hex');
const files = new Map(restored.storage.objects.map((file, index) => [file.bucket + '/' + file.key, { ...file, index }]));
const urls = new Map();
let handler;

function openFile(url) {
  const uri = new URL(url);
  assert.equal(uri.origin, project);
  const key = uri.pathname.replace(/^\/storage\/v1\/object\/(sign|public)\//, '');
  const file = files.get(key);
  const bucket = restored.storage.buckets.find(value => value.id === file?.bucket);
  const publicRead = uri.pathname.startsWith('/storage/v1/object/public/') && bucket?.public;
  const permit = urls.get(uri.searchParams.get('token'));
  const signedRead = uri.pathname.startsWith('/storage/v1/object/sign/') &&
    permit?.key === key && permit.expires > Date.now();
  if (!file || !(publicRead || signedRead)) return new Response(null, { status: 404 });
  return new Response(readFileSync('/restored/' + file.index), { headers: { 'Content-Type': file.metadata.ContentType } });
}

const source = readFileSync('/portal/supabase/functions/portal-web-push/index.ts', 'utf8')
  .replace(/^import .*;\r?\n/gm, '');
runInNewContext(stripTypeScriptTypes(source), {
  URL, URLSearchParams, Request, Response, AbortSignal, TextEncoder, crypto: webcrypto, console,
  Deno: { env: { get: key => ({ SUPABASE_URL: project, SUPABASE_SERVICE_ROLE_KEY: 'fixture-service' })[key] },
    serve(callback) { handler = callback; } },
  createRemoteJWKSet: () => null, isTaskAction: () => false, isParentTaskWriteAction: () => false,
  fetch: async (url, options) => {
    const uri = new URL(url);
    assert.equal(uri.origin, project);
    assert.equal(options.headers.apikey, 'fixture-service');
    const eq = key => uri.searchParams.get(key)?.slice(3);
    switch (uri.pathname) {
      case '/rest/v1/bb_portal_push_sessions':
        return Response.json(restored.sessions.filter(session => session.token_hash === eq('token_hash')));
      case '/rest/v1/bb_members':
        return Response.json(restored.members.filter(member => member.ic === eq('ic')));
      case '/rest/v1/bb_config':
        return Response.json([]);
      case '/rest/v1/rpc/rpc_verify_admin_session': {
        const { p_token: token } = JSON.parse(options.body);
        return Response.json(token === 'c'.repeat(64) ? restored.admins.forms :
          token === 'd'.repeat(64) ? restored.admins.uniform : { valid: false });
      }
      case '/rest/v1/bb_orders':
        return Response.json(restored.orders.filter(order => order.order_number === eq('order_number') &&
          (eq('has_payment_proof') !== 'true' || order.has_payment_proof)));
      default: {
        const prefix = '/storage/v1/object/sign/';
        assert(uri.pathname.startsWith(prefix) && options.method === 'POST');
        const key = uri.pathname.slice(prefix.length);
        if (!files.has(key)) return new Response(null, { status: 404 });
        const { expiresIn } = JSON.parse(options.body);
        assert.equal(expiresIn, 120);
        const token = randomUUID();
        urls.set(token, { key, expires: Date.now() + expiresIn * 1000 });
        return Response.json({ signedURL: '/object/sign/' + key + '?token=' + token });
      }
    }
  }
});

async function access(action, account, member, status, filename) {
  const response = await handler(new Request(project + '/functions/v1/portal-web-push', {
    method: 'POST',
    headers: { Origin: 'https://localhost', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action, token: account.repeat(64), member, reference,
      order: action === 'payment_proof_view' ? receipt : formOrder,
    }),
  }));
  assert.equal(response.status, status);
  const { url } = await response.json();
  if (!filename) {
    assert.equal(url, undefined);
    return;
  }
  const download = openFile(url);
  assert.equal(download.status, 200);
  const entry = files.get(filename);
  assert.equal(download.headers.get('Content-Type'), entry.metadata.ContentType);
  assert.equal(hash(Buffer.from(await download.arrayBuffer())), entry.sha256);
}

async function main() {
  const signature = 'form-signatures/' + formOrder + '/0.png';
  const proof = 'uniform-payment-proofs/' + hash('demo-owner') + '/' + receipt + '.pdf';
  await access('form_signature_view', 'a', 'demo-owner', 200, signature);
  await access('form_signature_view', 'b', 'demo-other', 404);
  await access('form_signature_view', 'b', 'demo-owner', 403);
  await access('form_signature_view_admin', 'c', '', 200, signature);
  await access('form_signature_view_admin', 'd', '', 403);
  await access('payment_proof_view', 'd', '', 200, proof);
  await access('payment_proof_view', 'c', '', 403);
  await access('payment_proof_view', 'a', 'demo-owner', 403);
  for (const path of [signature, proof]) {
    assert.equal(openFile(project + '/storage/v1/object/public/' + path).status, 404);
    assert.equal(openFile(project + '/storage/v1/object/sign/' + path).status, 404);
  }
  assert.equal(openFile(project + '/storage/v1/object/public/gallery/demo.png').status, 200);
  assert.equal(urls.size, 3);
  console.log('Restored file access verified for owner, unrelated member, scoped admins, and public readers.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
