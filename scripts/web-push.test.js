const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { join } = require('node:path');
const { stripTypeScriptTypes } = require('node:module');

const source = readFileSync(join(__dirname, '../js/api/web-push.js'), 'utf8');
const url = 'https://example.supabase.co/functions/v1/portal-web-push';
const subscriptionUrl = 'https://web.push.apple.com/TEST';
const applicationServerKey = Buffer.alloc(65, 4).toString('base64url');
const token = 'f'.repeat(64);

function storage() {
  const records = new Map();
  return {
    getItem: key => records.get(key) || null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key)
  };
}

async function browser(options = {}) {
  const requests = [];
  const sequence = [];
  const account = { ic: 'member-1', email: 'member@example.org', remember: false };
  const window = { SUPA_URL: 'https://example.supabase.co', Notification: { permission: 'granted' }, PushManager: {} };
  const deviceUrl = options.subscriptionUrl || subscriptionUrl;
  const subscription = {
    endpoint: deviceUrl,
    unsubscribe: async () => { sequence.push('unsubscribe'); },
    toJSON: () => ({ endpoint: deviceUrl, keys: { p256dh: 'key', auth: 'auth' } })
  };
  const navigator = {
    userAgent: options.userAgent || 'iPhone',
    standalone: options.standalone ?? true,
    serviceWorker: {
      ready: Promise.resolve({
        pushManager: {
          subscribe: args => {
            sequence.push('subscribe');
            assert.equal(args.userVisibleOnly, true);
            assert.equal(args.applicationServerKey.length, 65);
            return Promise.resolve(subscription);
          },
          getSubscription: async () => subscription
        }
      })
    }
  };
  const localStorage = storage();
  const sessionStorage = storage();
  runInNewContext(source, {
    window, navigator, localStorage, sessionStorage, AbortSignal, atob, crypto,
    sessionGet: key => account[key],
    showPromptModal: async (title, placeholder, value, promptOptions) => {
      sequence.push('prompt');
      assert.equal(promptOptions.password, true);
      return 'example-password';
    },
    fetch: async (endpoint, request) => {
      assert.equal(endpoint, url);
      if (!request.method) return Response.json({ applicationServerKey });
      const body = JSON.parse(request.body);
      requests.push(body);
      sequence.push(body.action);
      if (body.action === 'session') return Response.json({ token, expiresAt: new Date(Date.now() + 10000).toISOString() });
      return Response.json({ sent: 1 });
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  return { push: window.PortalWebPush, account, requests, sequence, localStorage, sessionStorage };
}

test('iPhone registration starts with the click gesture, even when account verification is required', async () => {
  const { push, requests, sequence, localStorage, sessionStorage } = await browser();
  assert.equal(await push.readyForSetup(), true);
  const enabling = push.enable();
  assert.deepEqual(sequence, ['subscribe']);
  await enabling;
  assert.deepEqual(sequence, ['subscribe', 'prompt', 'session', 'register']);
  assert.equal(push.isEnabled(), true);
  assert.equal(requests[1].token, token);
  assert.equal(requests[1].member, 'member-1');
  assert.match(requests[1].deviceKey, /^[a-f\d]{64}$/);
  assert.equal(localStorage.getItem('bb_web_push_signin'), null);
  assert.doesNotMatch(sessionStorage.getItem('bb_web_push_signin'), /example-password/);
});

test('iPhone test sends a real backend request and logout removes the device and token', async () => {
  const { push, requests, sequence } = await browser();
  await push.authorize('member@example.org', 'example-password', true);
  await push.test();
  assert.deepEqual(sequence, ['session', 'subscribe', 'register', 'test']);
  assert.equal(requests[2].endpoint, subscriptionUrl);
  await push.signOut();
  assert.equal(push.isEnabled(), false);
  assert.equal(await push.notify('announcement', ['announcements'], '1'), false);
  assert.ok(sequence.includes('unsubscribe'));
  const revoked = requests.find(request => request.action === 'unregister');
  assert.equal(revoked.deviceKey, requests[1].deviceKey);
  assert.equal(requests.find(request => request.action === 'signout').token, token);
});

test('Safari tab instructs the user to open the Home Screen app without triggering a permission prompt', async () => {
  const { push, requests, sequence } = await browser({ standalone: false });
  assert.equal(push.readyForSetup(), false);
  await assert.rejects(push.enable(), /Home Screen icon/);
  assert.deepEqual(requests, []);
  assert.deepEqual(sequence, []);
});

test('an account change cannot send alerts with the previous account token', async () => {
  const { push, account, requests } = await browser();
  await push.authorize('member@example.org', 'example-password', true);
  assert.equal(await push.notify('task_assigned', ['user_another_member'], '7'), true);
  assert.deepEqual(requests[1].topics, ['user_another_member']);
  account.email = 'someone-else@example.org';
  assert.equal(await push.notify('announcement', ['announcements'], '8'), false);
  assert.equal(requests.length, 2);
});

test('deletePaymentProof dispatches payment_proof_delete action with order and admin token', async () => {
  const { push, requests } = await browser();
  await push.deletePaymentProof('BB-2026JanA01', 'a'.repeat(64));
  const deleteReq = requests.find(r => r.action === 'payment_proof_delete');
  assert.ok(deleteReq, 'Must send payment_proof_delete request');
  assert.equal(deleteReq.order, 'BB-2026JanA01');
  assert.equal(deleteReq.token, 'a'.repeat(64));
});


test('desktop browsers and Android PWAs can register and run a background test push', async () => {
  const browsers = [
    ['Chrome on Windows', 'https://fcm.googleapis.com/fcm/send/device'],
    ['Microsoft Edge on Windows', 'https://wns2.notify.windows.com/w/?token=device'],
    ['Firefox on macOS', 'https://updates.push.services.mozilla.com/wpush/v2/device'],
    ['Safari on macOS', 'https://web.push.apple.com/device'],
    ['Chrome on Android', 'https://fcm.googleapis.com/fcm/send/android']
  ];
  for (const [userAgent, subscriptionUrl] of browsers) {
    const { push, requests, sequence, localStorage } = await browser({ userAgent, subscriptionUrl, standalone: false });
    assert.equal(push.supportsBackgroundPush(), true);
    assert.equal(await push.readyForSetup(), true);
    await push.authorize('member@example.org', 'example-password', true);
    await push.test();
    assert.deepEqual(sequence, ['session', 'subscribe', 'register', 'test']);
    assert.equal(requests[1].subscription.endpoint, subscriptionUrl);
    assert.equal(requests[2].endpoint, subscriptionUrl);
    await push.signOut();
    assert.equal(push.isEnabled(), false);
    assert.equal(localStorage.getItem('bb_notif_system_enabled'), 'true', 'Logout retains the device preference');
  }
});

test('edge delivers supported notification categories and rejects non-provider endpoints', async () => {
  const edge = readFileSync(join(__dirname, '../supabase/functions/portal-web-push/index.ts'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '');
  const requests = [];
  const representations = [];
  const context = {
    URL, URLSearchParams, TextEncoder, Uint8Array, AbortSignal, crypto, atob, btoa,
    createRemoteJWKSet: () => {},
    Deno: { env: { get() { return ''; } }, serve() {} },
    webPush: {
      generateRequestDetails(subscription, json) {
        representations.push(JSON.parse(json));
        return { headers: {}, body: Buffer.from(subscription.endpoint) };
      }
    },
    fetch: async (endpoint, request) => {
      requests.push({ endpoint, request });
      return new Response(null, { status: 201 });
    }
  };
  const api = runInNewContext(stripTypeScriptTypes(edge) + '\n;({ deliver, sendFcmTopic, webPushEndpoint });', context);
  const endpoints = [
    'https://web.push.apple.com/device',
    'https://fcm.googleapis.com/fcm/send/device',
    'https://updates.push.services.mozilla.com/wpush/v2/device',
    'https://example.notify.windows.com/w/?token=device'
  ];
  const categories = {
    task_assigned: 'tasks', task_due_soon: 'tasks', task_overdue: 'tasks',
    task_comment: 'tasks', mention: 'tasks', form: 'order', announcement: 'home',
    order_status: 'member', resource: 'resources', forum_reply: 'forum'
  };
  for (const endpoint of endpoints) {
    for (const [category, expectedTab] of Object.entries(categories)) {
      const meta = category === 'task_comment' ? { eventId: 'notif-mention-cmt_example' } : undefined;
      const result = await api.deliver({ endpoint }, category, 'example-1', 'example-1', meta);
      assert.equal(result, true);
      const sent = representations.at(-1);
      assert.equal(requests.at(-1).endpoint, endpoint);
      assert.equal(sent.tab, expectedTab);
      assert.equal(sent.category, category);
      assert.equal(sent.targetId, 'example-1');
      assert.match(sent.url, /notif_target=example-1/);
      if (meta) assert.equal(sent.tag, meta.eventId);
    }
  }
  for (const [category, tab] of Object.entries(categories)) {
    const meta = category === 'task_comment' ? { eventId: 'notif-mention-cmt_example' } : undefined;
    assert.equal(await api.sendFcmTopic({ project_id: 'fixture' }, 'fixture-token', 'user_member', category, 'example-1', meta), true);
    const message = JSON.parse(requests.at(-1).request.body).message;
    assert.equal(message.data.category, category);
    assert.equal(message.data.tab, tab);
    assert.equal(message.data.targetId, 'example-1');
    assert.equal(message.topic, 'user_member');
    if (meta) assert.equal(message.data.notifId, meta.eventId);
  }
  for (const endpoint of ['https://example.org/push', 'https://web.push.apple.com.example.org/path',
    'http://fcm.googleapis.com/fcm/send/device', 'https://fcm.googleapis.com/admin',
    'https://user@web.push.apple.com/path', 'https://example.notify.windows.com:8443/path']) {
    assert.equal(api.webPushEndpoint(endpoint), '');
  }
});


test('publishing a custom form alerts once after the catalog write succeeds', async () => {
  const formSource = readFileSync(join(__dirname, '../js/modules/forms.js'), 'utf8');
  const dispatched = [];
  let rejectWrite = false;
  const window = {
    supa: { safeConfigUpdate: async (key, payload) => {
      assert.equal(key, 'bb_custom_forms');
      if (rejectWrite) throw new Error('Fixture write failure');
      return payload;
    } },
    sendPortalPushNotification: async notification => { dispatched.push(notification); return true; }
  };
  const forms = runInNewContext(formSource + '\n;({ saveCustomForms, catalog: _customForms });', { window });
  const draft = { id: 'form-fixture', name: 'Fixture signup', status: 'paused', active: false };
  assert.equal(await forms.saveCustomForms([draft]), true);
  assert.equal(dispatched.length, 0);
  const active = { ...draft, status: 'active', active: true };
  rejectWrite = true;
  assert.equal(await forms.saveCustomForms([active]), false);
  assert.equal(dispatched.length, 0);
  rejectWrite = false;
  assert.equal(await forms.saveCustomForms([active]), true);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, 'form');
  assert.equal(dispatched[0].title, 'New Form Available: Fixture signup');
  assert.equal(dispatched[0].targetTopic, 'announcements');
  assert.equal(dispatched[0].targetId, 'form-fixture');
  assert.ok(forms.catalog[0].published_at);
  assert.equal(await forms.saveCustomForms([draft]), true);
  assert.equal(await forms.saveCustomForms([active]), true);
  assert.equal(dispatched.length, 1);
});
