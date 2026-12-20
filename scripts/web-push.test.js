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

test('browser notifications use the colour crest and a separate status badge', async () => {
  const scope = 'https://portal.example.test/company/';
  const icon = 'assets/portal-icon-192.png';
  const badge = 'assets/portal-notification-badge.png';
  const foreground = [];
  class TestNotification {
    static permission = 'granted';
    constructor(title, options) {
      foreground.push(options);
    }
  }
  const window = { location: { href: scope + '#home' }, Notification: TestNotification };
  runInNewContext(readFileSync(join(__dirname, '../js/core/ui.js'), 'utf8'), {
    window, Notification: TestNotification, URL, localStorage: storage()
  });
  window.triggerPortalSystemNotification('Test alert', 'Foreground', { force: true, silentSound: true });
  assert.equal(foreground[0].icon, scope + icon);
  assert.equal(foreground[0].badge, scope + badge);

  const listeners = new Map();
  const background = [];
  const cached = [];
  runInNewContext(readFileSync(join(__dirname, '../sw.js'), 'utf8'), {
    URL, URLSearchParams, Request,
    caches: { open: async () => ({ addAll: async requests => cached.push(...requests.map(request => request.url)) }) },
    self: {
      skipWaiting() {},
      addEventListener: (name, listener) => listeners.set(name, listener),
      registration: {
        scope,
        showNotification: async (title, options) => background.push(options)
      }
    }
  });
  let done;
  const waitUntil = promise => { done = promise; };
  listeners.get('push')({ waitUntil, data: { json: () => ({ title: 'Test push', body: 'Background' }) } });
  await done;
  assert.equal(background[0].icon, './' + icon);
  assert.equal(background[0].badge, './' + badge);

  listeners.get('install')({ waitUntil });
  await done;
  assert.ok(cached.includes(scope + badge));
});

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
      if (body.action === 'notify' && options.expireOnNotify) return Response.json({}, { status: 401 });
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

test('a saved comment can report missing or expired push sign-in without sending an unauthenticated request', async () => {
  const { push, requests, localStorage } = await browser({ expireOnNotify: true });
  let signInRequired = 0;
  const meta = { onSignInRequired: () => { signInRequired++; } };
  assert.equal(await push.notify('task_comment', ['user_recipient'], '1', meta), false);
  assert.equal(signInRequired, 1);
  assert.equal(requests.length, 0);
  await push.authorize('member@example.org', 'example-password', true);
  assert.equal(await push.notify('task_comment', ['user_recipient'], '1', meta), false);
  assert.equal(signInRequired, 2);
  assert.equal(requests.length, 2);
  assert.equal(localStorage.getItem('bb_web_push_signin'), null);
});

function mentionClient() {
  const messages = [];
  const context = {
    ...require('../js/core/utils.js'), module: { exports: {} },
    PortalWebPush: { notify: async (...args) => { messages.push(args); return true; } },
    _cachedDepartmentMembers: [{ name: 'Alex Lee', email: 'alex@example.test', ic: 'member-1' }]
  };
  runInNewContext(readFileSync(join(__dirname, '../js/api/fcm.js'), 'utf8'), context);
  Object.assign(context, context.module.exports);
  const announce = runInNewContext(readFileSync(join(__dirname, '../js/modules/announcements.js'), 'utf8')
    + '\n;dispatchAnnouncementNotification', context);
  return { announce, messages, context };
}

test('announcement delivery scopes the full title and rich body to one audience', async () => {
  const { announce, messages } = mentionClient();
  for (const [title, body, expected] of [
    ['Parade', 'Notice for <b>@Officers</b>', ['dept_officers']],
    ['@Officers', '@Officers @Media', ['dept_officers', 'dept_media']],
    ['Parade', '@P1 @Alpha @juniors @super admins', ['group_p1', 'group_alpha', 'group_juniors', 'group_super_admins']],
    ['Parade', 'Contact info@media.test', ['announcements']],
    ['Parade', '@Officers @all @Alex Lee', ['announcements']]
  ]) {
    await announce(42, title, body, 'Preview');
    assert.equal(messages.length, 1);
    const [category, topics, id] = messages.pop();
    assert.equal(category, 'announcement');
    assert.deepEqual([...topics], expected);
    assert.equal(id, '42');
  }
  await announce(43, 'Notice', '@Unknown Member', 'Preview');
  assert.equal(messages.length, 0);
  await announce(44, 'Notice', '@Alex Lee', 'Preview');
  assert.equal(messages.length, 1);
  assert.ok(!messages[0][1].includes('announcements'));
  assert.deepEqual([...messages[0][3].recipientKeys], ['member-1']);
});

test('live and restored announcements skip unrelated members before the inbox can chime', () => {
  const { context } = mentionClient();
  const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
  const alerts = [];
  const profile = { name: 'Taylor Lee', email: 'taylor@example.test', rank: 'Private', department: 'Media' };
  Object.assign(context, {
    sessionGet: key => profile[key], _allPortalNotifications: alerts, renderNotifications() {},
    getDismissedNotifIds: () => [], pushPortalNotification: alert => context._allPortalNotifications.push(alert),
    persistPortalInboxNotifications() {}
  });
  const sync = runInNewContext(html.slice(html.indexOf('function syncAnnouncementNotifications('),
    html.indexOf('function getPortalNotificationTimestamp(')) + '\n;syncAnnouncementNotifications', context);
  const notice = { id: 42, title: 'Briefing', body: 'Meeting for @Officers' };
  sync([notice], false, true);
  sync([notice, { ...notice, id: 43, body: '@Alex Lee' }], true);
  assert.equal(alerts.length, 0);
  profile.rank = 'Captain';
  sync([notice], false, true);
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].title, /mentioned/);
  profile.rank = 'Private';
  sync([notice], true);
  assert.equal(context._allPortalNotifications.length, 0);
  sync([{ ...notice, id: 45, body: 'All members welcome' }], false, true);
  assert.equal(context._allPortalNotifications.length, 1);
});

test('personal names use complete, unambiguous matches and roles stay distinct', () => {
  const { context } = mentionClient();
  const alex = { name: 'Alex', email: 'short@example.test' };
  const lee = { name: 'Alex Lee', email: 'alex@example.test' };
  const matches = (text, profile) => context.isPortalMentionRecipient(text, 'task', profile);
  assert.equal(matches('@Alex Lee', alex), false);
  assert.equal(matches('@Alex Lee', lee), true);
  context._cachedDepartmentMembers.push({ ...lee, email: 'another@example.test', ic: 'member-2' });
  assert.equal(matches('@Alex Lee', lee), false);
  assert.equal(matches('@alex@example.test', lee), true);
  assert.equal(matches('@another@example.test', lee), false);
  context.RBAC = { getUserRole: email => email === alex.email ? 'admin' : 'super_admin' };
  assert.equal(matches('@admins', alex), true);
  assert.equal(matches('@super admins', alex), false);
  assert.equal(matches('@super admins', lee), true);
  assert.equal(context.isPortalMentionRecipient('@Media', 'forum', { ...lee, department: 'Media' }), false);
});

test('explicit mentions replace implicit comment and reply recipients, while ordinary replies keep them', async () => {
  const { context, messages } = mentionClient();
  const author = { name: 'Post Author', email: 'author@example.test' };
  Object.assign(context, { crypto, sessionGet: key => author[key] || '' });
  const tasks = runInNewContext(readFileSync(join(__dirname, '../js/modules/tasks.js'), 'utf8')
    + '\n;({ dispatchTaskCommentNotification, dispatchTaskBriefMentions });', { ...context });
  const comment = { id: 'comment', assignee_notification: ['assignee@example.test'] };
  for (const [text, topics, keys] of [
    ['Ordinary comment', ['user_assignee_example_test'], ['assignee@example.test']],
    ['@Officers', ['dept_officers'], []],
    ['@Alex Lee', ['user_alex_example_test'], ['member-1']]
  ]) {
    await tasks.dispatchTaskCommentNotification({ id: 'task' }, { ...comment, text });
    const push = messages.pop();
    assert.deepEqual([...push[1]], topics);
    assert.deepEqual([...push[3].recipientKeys], keys);
  }
  tasks.dispatchTaskBriefMentions('task', 'Brief', '@Media and @Officers', '@Media');
  assert.deepEqual([...messages.pop()[1]], ['dept_officers']);

  const reply = runInNewContext(readFileSync(join(__dirname, '../js/modules/forum.js'), 'utf8')
    + '\n;forumPosts = [{id: "post", title: "Help", authorEmail: "owner@example.test"}];'
    + '\nsaveForumPosts = async () => true; submitForumReply;', { ...context });
  await reply(null, 'post', 'Ordinary reply');
  assert.deepEqual([...messages.pop()[3].recipientKeys], ['owner@example.test']);
  await reply(null, 'post', '@Alex Lee');
  assert.deepEqual([...messages.pop()[3].recipientKeys], ['member-1']);
  await reply(null, 'post', '@admins');
  assert.deepEqual([...messages.pop()[1]], ['group_admins']);
  await reply(null, 'post', '@Officers');
  assert.equal(messages.length, 0, 'Forum replies do not support department mentions');
});

test('legacy task assignee names do not need to produce an ASCII push topic', async () => {
  const { push, requests } = await browser();
  await push.authorize('member@example.org', 'example-password', true);
  const module = { exports: {} };
  const fcmSource = readFileSync(join(__dirname, '../js/api/fcm.js'), 'utf8');
  runInNewContext(fcmSource, { module, PortalWebPush: push });
  assert.equal(await module.exports.sendPortalPushNotification({
    type: 'task_comment', title: 'New task comment', targetUsers: ['王小明'], targetId: 'task-fixture'
  }), true);
  assert.deepEqual(requests.at(-1).topics, []);
  assert.deepEqual(requests.at(-1).recipientKeys, ['王小明']);
});

test('deleteUniformOrder asks the server to retire one order and its receipt', async () => {
  const { push, requests } = await browser();
  await push.deleteUniformOrder('BB-2026JanA01', 'fixture-member', 'a'.repeat(64));
  const deleteReq = requests.find(r => r.action === 'uniform_order_delete');
  assert.ok(deleteReq, 'Must send uniform_order_delete request');
  assert.equal(deleteReq.order, 'BB-2026JanA01');
  assert.equal(deleteReq.member, 'fixture-member');
  assert.equal(deleteReq.token, 'a'.repeat(64));
});

test('edge receipt cleanup requires verified authority and retains transient failures for retry', async () => {
  const edge = readFileSync(join(__dirname, '../supabase/functions/portal-web-push/index.ts'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '');
  const project = 'https://example.supabase.co';
  const jpeg = 'a'.repeat(64) + '/BB-2026JanA01.jpg';
  const pdf = 'a'.repeat(64) + '/BB-2026JanA01.pdf';
  const requests = [];
  let serve;
  let authorized = false;
  const context = {
    URL, Request, Response, TextEncoder, AbortSignal,
    isTaskAction: () => false,
    isParentTaskWriteAction: () => false,
    createRemoteJWKSet() {},
    jwtVerify: async () => ({ payload: {
      repository_id: '1188705089', ref: 'refs/heads/main',
      workflow_ref: '1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/.github/workflows/task-overdue-reminders.yml@refs/heads/main',
      event_name: 'schedule'
    } }),
    Deno: {
      env: { get: key => ({ SUPABASE_URL: project, SUPABASE_SERVICE_ROLE_KEY: 'fixture', PORTAL_PUSH_ORIGIN: 'https://localhost' }[key] || '') },
      serve: handler => { serve = handler; }
    },
    fetch: async (endpoint, options) => {
      const target = new URL(endpoint);
      const body = options.body && JSON.parse(options.body);
      requests.push({ target, method: options.method, body });
      if (target.pathname.endsWith('/rpc_delete_uniform_order')) {
        return Response.json(authorized ? { authorized: true, deleted: true, receiptPending: true } : { authorized: false });
      }
      if (target.pathname.endsWith('/bb_portal_storage_deletions') && options.method === 'GET') {
        return Response.json([jpeg, pdf].map(object_path => ({ bucket_id: 'uniform-payment-proofs', object_path })));
      }
      if (target.pathname.endsWith(jpeg)) return new Response(null, { status: 404 });
      if (target.pathname.endsWith(pdf)) return new Response(null, { status: 503 });
      return new Response(null, { status: 204 });
    }
  };
  runInNewContext(stripTypeScriptTypes(edge), context);
  const call = (body, headers) => serve(new Request(url, {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...headers }
  }));
  const order = { order: 'BB-2026JanA01', member: 'fixture-member', token };
  assert.equal((await call({ action: 'payment_proof_delete', ...order }, { Origin: 'https://localhost' })).status, 403);
  assert.equal((await call({ action: 'scheduled_storage_cleanup' })).status, 401);
  assert.equal(requests.length, 0);
  assert.equal((await call({ action: 'uniform_order_delete', ...order }, { Origin: 'https://localhost' })).status, 403);
  authorized = true;
  const deleted = await call({ action: 'uniform_order_delete', ...order }, { Origin: 'https://localhost' });
  assert.deepEqual(await deleted.json(), { deleted: true, receiptPending: true });
  assert.ok(requests.every(({ target, method, body }) =>
    target.pathname.endsWith('/rpc_delete_uniform_order') && method === 'POST' && body.p_member === order.member));

  const cleaned = await call({ action: 'scheduled_storage_cleanup' }, { 'X-Portal-Reminder-Identity': 'scheduler-fixture' });
  assert.equal(cleaned.status, 502);
  const cleanupStatus = await cleaned.json();
  assert.equal(cleanupStatus.removed, 1);
  assert.equal(cleanupStatus.deferred, 1);
  assert.equal(cleanupStatus.storageCleanupComplete, false);
  const attempts = requests.filter(request => request.method === 'PATCH');
  assert.ok(attempts.find(({ target, body }) => target.searchParams.get('object_path') === 'eq.' + jpeg && body.deleted_at));
  assert.ok(attempts.find(({ target, body }) => target.searchParams.get('object_path') === 'eq.' + pdf && body.next_attempt_at && !body.deleted_at));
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

test('a task comment edit compares against saved mentions and includes a newly mentioned assignee', async () => {
  const taskSource = readFileSync(join(__dirname, '../js/modules/tasks.js'), 'utf8');
  const fcmSource = readFileSync(join(__dirname, '../js/api/fcm.js'), 'utf8');
  const { getMentionDirectoryMembers, normalizeMentionName, createMentionMatcher } = require('../js/core/utils.js');
  const module = { exports: {} };
  runInNewContext(fcmSource, { module, getMentionDirectoryMembers, normalizeMentionName, createMentionMatcher });
  const author = { ic: 'author-id', email: 'author@example.test', name: 'Comment Author', department: 'HQ' };
  const directory = [
    author,
    { name: 'Existing Member', email: 'existing@example.test' },
    { name: 'Assignee Name', email: 'assignee@example.test' }
  ];
  const task = { id: 'task-comment-edit', department: 'HQ', assignee_email: 'assignee@example.test' };
  const comment = { id: 'cmt_fixture', text: 'Original prose', author_email: author.email, assignee_notification: [task.assignee_email] };
  let remote = [{ ...comment, text: 'Original @everyone and @Existing Member' }];
  const pushed = [];
  const editor = {
    dataset: { taskId: task.id, editCid: comment.id },
    isContentEditable: true,
    isConnected: true,
    closest: () => ({ querySelector: () => ({}), remove: () => { editor.isConnected = false; } }),
    focus() {}
  };
  const tasks = runInNewContext(taskSource + '\n;getSupaClient = commentClient; ({ saveEditTaskComment, _taskMap, _taskCommentsMap });', {
    window: {},
    document: {
      querySelector: selector => selector === '.tb-comment-edit-input' && editor.isConnected ? editor : null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    sessionGet: key => author[key],
    localStorage: storage(),
    commentClient: () => ({
      get: async () => [{ value: JSON.stringify(remote) }],
      upsert: async (_table, row) => { remote = JSON.parse(row.value); }
    }),
    showToast() {},
    withSmartButtonLock: (_button, save) => save(),
    resolveMentionTargets: (text, _, keys) => module.exports.resolveMentionTargets(text, directory, keys),
    sendPortalPushNotification: async data => { pushed.push(data); return true; }
  });
  tasks._taskMap[task.id] = task;
  tasks._taskCommentsMap[task.id] = [comment];
  const mentions = '@all and @Existing Member and @Assignee Name and @Media and @Comment Author';
  editor.innerText = 'Edited ' + mentions;
  await tasks.saveEditTaskComment(task.id, comment.id);
  assert.equal(remote[0].text, editor.innerText);
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].targetUsers.join(','), 'assignee@example.test');
  assert.equal(pushed[0].targetTopics.join(','), 'dept_media');
  assert.equal(pushed[0].eventId, 'notif-mention-cmt_fixture');
  assert.equal(pushed[0].commentVersion, remote[0].edited_at);

  editor.isConnected = true;
  editor.innerText = 'Updated prose ' + mentions;
  await tasks.saveEditTaskComment(task.id, comment.id);
  assert.equal(remote[0].text, editor.innerText);
  assert.equal(pushed.length, 1);
});

test('Web Push verifies saved comments, resolves unique audiences and blocks legacy announcement broadcasts', async () => {
  const edge = readFileSync(join(__dirname, '../supabase/functions/portal-web-push/index.ts'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '');
  const actor = { ic: 'author-id', name: 'Comment Author', email: 'actor@example.test', department: 'HQ', rank: 'Captain' };
  const members = [
    actor,
    { ic: '100-222-3333', name: 'IC Assignee', email: 'ic@example.test', department: 'Media', rank: 'Corporal' },
    { ic: 'email-id', name: 'Email Assignee', email: 'email@example.test', department: 'HQ', rank: 'Sergeant' },
    { ic: 'name-id', name: 'Name Assignee', email: 'name@example.test', department: 'Media team', rank: 'Corporal' },
    { ic: 'blocked-id', name: 'Blocked Account', email: 'blocked@example.test', department: 'HQ', rank: 'Member' },
    { ic: 'unrelated-id', name: 'Unrelated Account', email: 'other@example.test', department: 'Logistics', rank: 'Member' }
  ];
  const store = {
    id: 'cmt_fixture',
    author_email: actor.email,
    created_at: '2026-12-01T01:00:00.000Z',
    text: '<b>Delivery update</b> alice@example.test 010-555-0123 https://example.test/private\u202e'
  };
  const sent = [];
  let handle;
  runInNewContext(stripTypeScriptTypes(edge), {
    URL, URLSearchParams, Request, Response, TextEncoder, Uint8Array, AbortSignal, crypto, atob, btoa,
    isTaskAction: () => false,
    isParentTaskWriteAction: () => false,
    createRemoteJWKSet: () => {},
    Deno: {
      env: { get: key => ({ SUPABASE_URL: 'https://example.supabase.co', PORTAL_VAPID_PUBLIC_KEY: 'public',
        PORTAL_VAPID_PRIVATE_KEY: 'private' })[key] || '' },
      serve: handler => { handle = handler; }
    },
    webPush: {
      generateRequestDetails(subscription, payload) {
        sent.push({ endpoint: subscription.endpoint, ...JSON.parse(payload) });
        return { headers: {}, body: Buffer.from(subscription.endpoint) };
      }
    },
    fetch: async rawUrl => {
      const target = new URL(rawUrl);
      const table = target.pathname.split('/').at(-1);
      if (target.hostname === 'web.push.apple.com') return new Response(null, { status: 201 });
      if (table === 'bb_portal_push_sessions') {
        return Response.json([{ email: actor.email, expires_at: new Date(Date.now() + 60000).toISOString() }]);
      }
      if (table === 'rpc_claim_portal_push_limit') return Response.json(true);
      if (table === 'bb_members') return Response.json(target.searchParams.get('ic')?.startsWith('eq.') ? [actor] : members);
      if (table === 'bb_announcements') return Response.json([{ title: 'Briefing',
        body: target.searchParams.get('id') === 'eq.public' ? 'For @everyone' : 'For <b>@Officers</b>' }]);
      if (table === 'bb_config') {
        const key = target.searchParams.get('key');
        if (key === 'eq.bb_admin_roles') return Response.json([{ value: {
          admins: { 'ic@example.test': ['orders'] }, super_admins: ['email@example.test']
        } }]);
        return Response.json(key === 'eq.bb_blocked_emails'
          ? [{ value: ['blocked@example.test'] }]
          : key === 'eq.bb_task_comments_task-fixture' ? [{ value: JSON.stringify([store]) }] : []);
      }
      if (table === 'bb_portal_push_devices') {
        const filter = target.searchParams.get('member_ic');
        return Response.json(members.filter(member => !filter || filter.includes('"' + member.ic + '"')).map(member => ({
          member_ic: member.ic, endpoint: 'https://web.push.apple.com/' + member.ic
        })));
      }
      throw new Error('Unexpected mock request for ' + table);
    }
  });
  const request = body => new Request(url, {
    method: 'POST',
    headers: { Origin: 'https://localhost' },
    body: JSON.stringify({ token, member: actor.ic, action: 'notify', category: 'task_comment',
      target: 'task-fixture', eventId: 'notif-mention-cmt_fixture', commentVersion: store.created_at,
      title: 'Untrusted title', body: 'Untrusted body', ...body })
  });

  const response = await handle(request({
    topics: ['dept_hq'],
    recipientKeys: ['1002223333', 'EMAIL@example.test', 'name  assignee', actor.email]
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sent, 3);
  assert.deepEqual(sent.map(push => push.endpoint.split('/').at(-1)).sort(), ['100-222-3333', 'email-id', 'name-id']);
  for (const push of sent) {
    assert.equal(push.title, 'Comment Author commented on a task');
    assert.equal(push.body, 'Delivery update [email] [number] [link]');
    assert.equal(push.notifId, 'notif-mention-cmt_fixture');
    assert.match(push.url, /notif_target=task-fixture/);
  }
  assert.equal((await handle(request({ eventId: 'notif-mention-cmt_other', topics: ['announcements'] }))).status, 404);
  const stale = await handle(request({ commentVersion: '2026-11-30T01:00:00.000Z', topics: ['announcements'] }));
  assert.equal(stale.status, 200);
  assert.equal((await stale.json()).sent, 0);
  assert.equal(sent.length, 3);

  members.push(
    { ic: 'officer', name: 'First Officer', email: 'first@example.test', department: 'Media', rank: 'Lieutenant' },
    { ic: 'officer-dept', name: 'Another Officer', email: 'second@example.test', department: 'Officers', rank: 'Member' },
    { ic: 'section', name: 'Section Officer', email: 'third@example.test', section: 'Officer', rank: 'Member' },
    { ic: 'archived_retired', name: 'Former Officer', email: 'old@example.test', rank: 'Captain' }
  );
  members[1].squad = 'Papa 1';
  members[2].section = 'Junior';
  members[4].rank = 'Lieutenant';
  for (const [topics, recipientKeys, expected] of [
    [['dept_officers'], [], ['officer', 'officer-dept', 'section']],
    [['dept_officers', 'dept_media'], ['officer'], ['100-222-3333', 'name-id', 'officer', 'officer-dept', 'section']],
    [['group_p1', 'group_juniors'], [], ['100-222-3333', 'email-id']],
    [['dept_nco'], [], ['100-222-3333', 'email-id', 'name-id']],
    [['group_admins'], [], ['100-222-3333', 'email-id']],
    [['group_super_admins'], [], ['email-id']],
    [['announcements'], [], []],
    [['user_first'], ['other@example.test'], ['unrelated-id']],
    [[], ['missing@example.test'], []]
  ]) {
    sent.length = 0;
    const delivered = await handle(request({ category: 'announcement', topics, recipientKeys }));
    assert.equal(delivered.status, 200);
    assert.deepEqual(sent.map(push => push.endpoint.split('/').at(-1)).sort(), expected, topics.join(','));
  }
  const company = await handle(request({ category: 'announcement', target: 'public', topics: ['announcements'] }));
  assert.equal((await company.json()).sent, members.length - 2, 'Company notice reaches all active, unblocked members');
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

test('notify retries once on a transient 500 error and succeeds for task_assigned pushes', async () => {
  const requests = [];
  let notifyAttempts = 0;
  const account = { ic: 'jeshuakoh1601@gmail.com', email: 'jeshuakoh1601@gmail.com', remember: true };
  const window = { SUPA_URL: 'https://example.supabase.co', Notification: { permission: 'granted' }, PushManager: {} };
  const localStorage = storage();
  const sessionStorage = storage();
  runInNewContext(source, {
    window,
    navigator: { userAgent: 'Chrome', serviceWorker: { ready: new Promise(() => {}) } },
    localStorage, sessionStorage, AbortSignal, atob, crypto, setTimeout,
    sessionGet: key => account[key],
    fetch: async (_endpoint, request) => {
      if (!request || !request.method) return Response.json({ applicationServerKey });
      const body = JSON.parse(request.body);
      requests.push(body);
      if (body.action === 'session') return Response.json({ token, expiresAt: new Date(Date.now() + 60000).toISOString() });
      if (body.action === 'notify') {
        notifyAttempts++;
        if (notifyAttempts === 1) return Response.json({ error: 'Timeout' }, { status: 500 });
        return Response.json({ sent: 0, failed: 0, fcmSent: 1, fcmFailed: 0 });
      }
      return Response.json({ ok: true });
    }
  });
  await window.PortalWebPush.authorize('jeshuakoh1601@gmail.com', 'example-password', true);
  const delivered = await window.PortalWebPush.notify('task_assigned', ['user_jeshuakoh2008_gmail_com'], '141', {
    title: 'Task Assigned: Parade Briefing',
    body: 'Tester Account assigned a task: Parade Briefing',
    tab: 'tasks'
  });
  assert.equal(delivered, true);
  assert.equal(notifyAttempts, 2);
  const lastNotify = requests.filter(r => r.action === 'notify').at(-1);
  assert.deepEqual(lastNotify.topics, ['user_jeshuakoh2008_gmail_com']);
  assert.equal(lastNotify.category, 'task_assigned');
});

test('task_assigned via sendPortalPushNotification resolves exact member topic without partial-digit collisions and reports missing sign-in', async () => {
  const { push, requests } = await browser();
  const module = { exports: {} };
  const fcmSource = readFileSync(join(__dirname, '../js/api/fcm.js'), 'utf8');
  const directory = [
    { ic: 'other2008@gmail.com', email: 'other2008@gmail.com', name: 'Other Member', department: 'Media' },
    { ic: 'jeshuakoh2008@gmail.com', email: null, name: 'Jeshua Koh', department: 'HQ' }
  ];
  runInNewContext(fcmSource, { module, PortalWebPush: push, _cachedDepartmentMembers: directory });
  let signInWarnings = 0;
  assert.equal(await module.exports.sendPortalPushNotification({
    type: 'task_assigned',
    title: 'Task Assigned: Kit Inspection',
    body: 'Jeshua Koh assigned a task: Kit Inspection',
    targetUsers: ['jeshuakoh2008@gmail.com'],
    tab: 'tasks',
    targetId: '145',
    onSignInRequired: () => { signInWarnings++; }
  }), false);
  assert.equal(signInWarnings, 1);

  await push.authorize('member@example.org', 'example-password', true);
  assert.equal(await module.exports.sendPortalPushNotification({
    type: 'task_assigned',
    title: 'Task Assigned: Kit Inspection',
    body: 'Jeshua Koh assigned a task: Kit Inspection',
    targetUsers: ['jeshuakoh2008@gmail.com'],
    tab: 'tasks',
    targetId: '145',
    onSignInRequired: () => { signInWarnings++; }
  }), true);
  assert.equal(signInWarnings, 1);
  const last = requests.filter(r => r.action === 'notify').at(-1);
  assert.deepEqual(last.topics, ['user_jeshuakoh2008_gmail_com']);
  assert.equal(last.target, '145');
});
