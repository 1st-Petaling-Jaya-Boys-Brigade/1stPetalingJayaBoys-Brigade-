/**
 * Multi-Tab Concurrency & Network Stress Test Suite
 * Simulates:
 * 1. Concurrent tab instantiation (4+ simulated tabs)
 * 2. Rapid duplicate sessionSet operations across sibling tabs
 * 3. Prevention of cross-tab ping-pong message storms
 * 4. Dual-channel message deduplication (BroadcastChannel + storage event)
 * 5. Leader election lifecycle and failover
 * 6. Connection throttling and AbortController timeout boundaries
 */

const assert = require('assert');

console.log('Testing Multi-Tab Concurrency & Network Starvation Protections...\n');

// ── 1. Tab Identity & Self-Echo Dropping ──────────────────────────────────────
const sessionMod = require('../js/core/session.js');
const myTabId = sessionMod.getTabId();
assert.ok(typeof myTabId === 'string' && myTabId.length > 5, 'Current tab must possess a unique ID');

sessionMod.handleSyncMessage({
  action: 'set',
  senderId: myTabId, // Simulates self-echo
  msgId: 'test_self_01',
  key: 'echo_test',
  value: 'should_be_ignored',
  session: { echo_test: 'should_be_ignored' }
});

assert.strictEqual(sessionMod.sessionGet('echo_test'), null, 'Self-originating messages must be dropped immediately');
console.log('  ✔ Self-originating message echo suppression verified');

// ── 2. Message Deduplication (Dual Delivery via BroadcastChannel + storage) ──
const sharedMsgId = 'msg_dual_delivery_' + Date.now();
sessionMod.handleSyncMessage({
  action: 'set',
  senderId: 'tab_external_alpha',
  msgId: sharedMsgId,
  key: 'dedup_key',
  value: 'first_delivery_win',
  session: { dedup_key: 'first_delivery_win' }
});
assert.strictEqual(sessionMod.sessionGet('dedup_key'), 'first_delivery_win', 'First delivery of message is processed');

// Simulate secondary delivery of the EXACT same message (via storage event)
sessionMod.handleSyncMessage({
  action: 'set',
  senderId: 'tab_external_alpha',
  msgId: sharedMsgId,
  key: 'dedup_key',
  value: 'second_delivery_ignored',
  session: { dedup_key: 'second_delivery_ignored' }
});
assert.strictEqual(sessionMod.sessionGet('dedup_key'), 'first_delivery_win', 'Duplicate delivery of identical msgId is dropped without state corruption');
console.log('  ✔ Dual-channel message deduplication (BroadcastChannel + storage) verified');

// ── 3. Cascading Ping-Pong Storm Prevention ──────────────────────────────────
// Simulate 4 concurrent tabs communicating in a loop
const tabs = ['tab_1', 'tab_2', 'tab_3', 'tab_4'];
let messagesProcessed = 0;
let dashboardRenders = 0;

// Mock window.renderDashboard to monitor render storm counts
global.window = global.window || {};
global.window.renderDashboard = () => {
  dashboardRenders++;
};

// Simulate Tab 1 broadcasting identical session updates
sessionMod.sessionSet('rank', 'Captain', { localOnly: true });
const initialRenders = dashboardRenders;

// 100 simulated rapid sync messages with the SAME user id (e.g. rank/dept updates)
for (let i = 0; i < 100; i++) {
  const sender = tabs[i % tabs.length];
  sessionMod.handleSyncMessage({
    action: 'set',
    senderId: sender,
    msgId: 'msg_storm_' + i,
    key: 'rank',
    value: 'Captain',
    session: { ic: 'captain@bbpj1.org', rank: 'Captain' }
  });
  messagesProcessed++;
}

assert.strictEqual(messagesProcessed, 100, 'All 100 non-duplicate remote messages received');
// renderDashboard must NOT be invoked 100 times because the user ID did not change!
assert.strictEqual(dashboardRenders, initialRenders + 1, 'renderDashboard must only run ONCE on initial ID match, preventing 100x cascade');
console.log('  ✔ Cascading ping-pong loop eliminated: 100 remote syncs triggered exactly 1 dashboard render instead of 100');

// ── 4. Leader Election Model ─────────────────────────────────────────────────
assert.strictEqual(typeof sessionMod.isLeaderTab, 'function', 'isLeaderTab function must exist');
const leaderState = sessionMod.isLeaderTab();
assert.strictEqual(typeof leaderState, 'boolean', 'isLeaderTab must return boolean');

let leaderChangeNotified = false;
sessionMod.onLeaderChange((_isLeader) => {
  leaderChangeNotified = true;
});
assert.strictEqual(leaderChangeNotified, true, 'onLeaderChange callback receives initial leadership state');
console.log('  ✔ Leader election API contract and event listener verified');

// ── 5. Supabase ThrottledFetch Timeout & Abort Handling ──────────────────────
const supaApi = require('../js/api/supabase.js');

(async () => {
  // Test immediate abort
  const ac = new AbortController();
  ac.abort();

  let abortErrorThrown = false;
  try {
    await supaApi.throttledFetch('https://example.com/api', { signal: ac.signal });
  } catch (err) {
    if (err.name === 'AbortError') abortErrorThrown = true;
  }
  assert.strictEqual(abortErrorThrown, true, 'Pre-aborted signal throws AbortError immediately');

  // Test single-flight snapshot cache hit
  supaApi.supa.recordConfigSnapshot('bb_test_snapshot', { testKey: 'cachedValue' });
  const hit = await supaApi.supa.safeConfigGet('bb_test_snapshot');
  assert.strictEqual(hit.testKey, 'cachedValue', 'safeConfigGet returns in-memory snapshot immediately without network roundtrip');

  console.log('  ✔ ThrottledFetch AbortSignal queue cleanup and single-flight snapshot caching verified');

  // ── 6. Anti-Storm Broadcast Deduplication & Attendance Safe Caching ──────────
  const attendanceMod = require('../js/modules/attendance.js');
  let broadcastCount = 0;
  global.window = global.window || {};
  global.window.PortalRealtime = {
    broadcast: () => { broadcastCount++; }
  };

  // Caching attendance from remote read with noBroadcast=true must NOT broadcast
  attendanceMod.cacheMasterAttendance({ lastSynced: new Date().toISOString(), squads: [] }, false, true);
  assert.strictEqual(broadcastCount, 0, 'Reading/fetching attendance data from remote must NOT trigger Realtime broadcasts');

  // Explicit local update without noBroadcast DOES broadcast
  attendanceMod.cacheMasterAttendance({ lastSynced: new Date(Date.now() + 1000).toISOString(), squads: [] }, false, false);
  assert.strictEqual(broadcastCount, 1, 'Local mutation MUST broadcast to peers');
  console.log('  ✔ Attendance cache isolation verified: remote fetch/caching prevents infinite broadcast cascade');

  // ── 7. Database-Level Optimistic Locking (CAS) & Collision Retry Merge ───────
  let remoteCasRow = {
    key: 'bb_cas_test',
    value: JSON.stringify([{ id: 'item-1', title: 'Initial' }]),
    updated_at: '2026-11-25T10:00:00.000Z'
  };
  let casPatchAttempts = 0;
  const casMockSupa = {
    get: async () => [{ ...remoteCasRow }],
    req: async (method, path, body) => {
      if (method === 'PATCH') {
        casPatchAttempts++;
        // Simulate another user winning the race on attempt #1
        if (casPatchAttempts === 1) {
          remoteCasRow = {
            key: 'bb_cas_test',
            value: JSON.stringify([
              { id: 'item-1', title: 'Initial' },
              { id: 'item-from-user-b', title: 'Concurrent User B Write' }
            ]),
            updated_at: '2026-11-25T10:00:01.000Z'
          };
          return []; // 0 rows updated -> CAS conflict detected!
        }
        assert.ok(
          path.includes('updated_at=eq.' + encodeURIComponent(remoteCasRow.updated_at)),
          'Retry PATCH must target the latest remote updated_at version'
        );
        remoteCasRow = { key: 'bb_cas_test', value: body.value, updated_at: body.updated_at };
        return [{ ...remoteCasRow }];
      }
      return [];
    }
  };
  supaApi.supa.recordConfigSnapshot('bb_cas_test', [{ id: 'item-1', title: 'Initial' }]);
  const casMerged = await supaApi.supa.safeConfigUpdate.call(
    casMockSupa,
    'bb_cas_test',
    [
      { id: 'item-1', title: 'Initial' },
      { id: 'item-from-user-a', title: 'Concurrent User A Write' }
    ],
    { idProp: 'id' }
  );
  assert.strictEqual(casPatchAttempts, 2, 'CAS must detect collision on attempt 1 and retry on attempt 2');
  assert.strictEqual(casMerged.length, 3, 'Merged result must preserve Initial + User A + User B writes');
  assert.ok(casMerged.some(x => x.id === 'item-from-user-a'), 'User A write preserved');
  assert.ok(casMerged.some(x => x.id === 'item-from-user-b'), 'User B concurrent write preserved without data loss');
  console.log('  ✔ Database-level updated_at CAS collision detection, retry, and 3-way merge verified');

  // ── 8. Presence O(N^2) Amplification Elimination (0 HTTP Queries) ────────────
  let presenceHttpFetches = 0;
  global.window.fetchRemoteMemberPresence = async () => { presenceHttpFetches++; return {}; };
  global.window._globalPresenceMap = {};
  supaApi.PortalRealtime.triggerEntityUpdate(
    'presence',
    'update',
    {
      key: 'bb_member_presence',
      value: JSON.stringify({
        'member1@bb.org': { status: 'online', last_seen: Date.now(), name: 'Member 1' },
        'member2@bb.org': { status: 'online', last_seen: Date.now(), name: 'Member 2' }
      })
    },
    true
  );
  assert.strictEqual(presenceHttpFetches, 0, 'Inline postgres_changes presence payload must apply with 0 HTTP fetches');
  assert.strictEqual(global.window._globalPresenceMap['member1@bb.org'].status, 'online', 'Presence map hydrated inline');
  console.log('  ✔ Presence amplification eliminated: postgres_changes hydrates map inline with 0 HTTP queries');

  // ── 9. Form Submission & Other-User Order Thundering Herd Protection ─────────
  let customFormsRefetches = 0;
  let memberOrdersRefetches = 0;
  global.window.loadCustomForms = async () => { customFormsRefetches++; return []; };
  global.window.loadMemberOrders = async () => { memberOrdersRefetches++; return []; };
  global.window.sessionGet = (k) => (k === 'ic' ? 'member_viewer_01' : k === 'email' ? 'viewer@bb.org' : '');
  // Simulate 60 OTHER members submitting forms & orders simultaneously
  for (let i = 0; i < 60; i++) {
    supaApi.PortalRealtime.triggerEntityUpdate('forms', 'response', { ic: 'other_member_' + i, order_number: 'FORM-' + i }, true);
    supaApi.PortalRealtime.triggerEntityUpdate('orders', 'insert', { ic: 'other_member_' + i, order_number: 'BB-' + i }, true);
  }
  assert.strictEqual(customFormsRefetches, 0, '60 member form submissions must NOT trigger 60 loadCustomForms refetches');
  assert.strictEqual(memberOrdersRefetches, 0, 'Other members orders/forms must NOT trigger loadMemberOrders on bystanders');
  // Current user's own order DOES still refresh
  supaApi.PortalRealtime.triggerEntityUpdate('orders', 'insert', { ic: 'member_viewer_01', order_number: 'BB-SELF' }, true);
  assert.strictEqual(memberOrdersRefetches, 1, 'Own order event still refreshes member order history immediately');
  console.log('  ✔ 60-user Form & Order Thundering Herd eliminated: 120 bystander events triggered 0 wasted refetches');

  // ── 10. Concurrent Forum Posts & Replies Merge Without Data Loss ─────────────
  const forumMod = require('../js/modules/forum.js');
  const baseForum = [
    { id: 'p1', title: 'Camp Gear', content: 'Checklist', status: 'open', upvotedBy: ['a@bb.org'], replies: [{ id: 'r1', content: 'First', created_at: '2026-11-25T01:00:00Z' }] }
  ];
  const remoteForum = [
    { id: 'p2-user-b', title: 'User B New Thread', content: 'Hello', status: 'open', upvotedBy: [], replies: [] },
    { id: 'p1', title: 'Camp Gear', content: 'Checklist', status: 'open', upvotedBy: ['a@bb.org', 'b@bb.org'], replies: [
      { id: 'r1', content: 'First', created_at: '2026-11-25T01:00:00Z' },
      { id: 'r2-user-b', content: 'Reply from B', created_at: '2026-11-25T02:00:00Z' }
    ] }
  ];
  const clientForum = [
    { id: 'p3-user-a', title: 'User A New Thread', content: 'Hi', status: 'open', upvotedBy: [], replies: [] },
    { id: 'p1', title: 'Camp Gear', content: 'Checklist', status: 'open', upvotedBy: ['a@bb.org', 'c@bb.org'], replies: [
      { id: 'r1', content: 'First', created_at: '2026-11-25T01:00:00Z' },
      { id: 'r3-user-a', content: 'Reply from A', created_at: '2026-11-25T02:01:00Z' }
    ] }
  ];
  const mergedForum = forumMod.mergeForumPostLists(baseForum, remoteForum, clientForum);
  assert.strictEqual(mergedForum.length, 3, 'All 3 forum threads (existing + User A + User B) preserved');
  const mergedP1 = mergedForum.find(p => p.id === 'p1');
  assert.strictEqual(mergedP1.replies.length, 3, 'Simultaneous replies from User A and User B on same thread both preserved');
  assert.strictEqual(mergedP1.upvotes, 3, 'Concurrent upvotes merged accurately');
  console.log('  ✔ Concurrent Forum posts, nested thread replies, and upvotes merge with 0 data loss');

  // ── 11. Storage CDN Cache-Control Headers Verification ───────────────────────
  const origFetch = global.fetch;
  const capturedUploadHeaders = {};
  global.fetch = async (url, opts) => {
    const m = url.match(/\/storage\/v1\/object\/([^/]+)\//);
    if (m) capturedUploadHeaders[m[1]] = opts.headers['cache-control'];
    return { ok: true, json: async () => ({ Key: 'ok' }) };
  };
  await supaApi.supa.uploadFile('gallery', 'photo_test.jpg', new Blob(['x'], { type: 'image/jpeg' }));
  await supaApi.supa.uploadFile('avatars', 'user.jpg', new Blob(['x'], { type: 'image/jpeg' }));
  await supaApi.supa.uploadFile('receipts', 'rec.jpg', new Blob(['x'], { type: 'image/jpeg' }));
  global.fetch = origFetch;
  assert.strictEqual(capturedUploadHeaders.gallery, 'max-age=31536000, public', 'Gallery media uses 1-year public CDN cache');
  assert.strictEqual(capturedUploadHeaders.avatars, 'max-age=86400, public', 'Avatars use 24h public CDN cache');
  assert.strictEqual(capturedUploadHeaders.receipts, 'max-age=3600, private', 'Private receipts use private cache-control');
  console.log('  ✔ Storage CDN Cache-Control headers verified across public & private buckets');

  // ── 12. Phase 2: Native Realtime Presence (0 DB Writes) & Login-Only last_seen ──
  const fs = require('fs');
  const path = require('path');
  let dbPresenceWrites = 0;
  let trackedPresencePayload = null;
  const origTrack = supaApi.PortalRealtime.trackPresence;
  const origUntrack = supaApi.PortalRealtime.untrackPresence;
  const origSafeUpdate = supaApi.supa.safeConfigUpdate;

  global.window.PortalRealtime = supaApi.PortalRealtime;
  global.PortalRealtime = supaApi.PortalRealtime;
  global.window.supa = supaApi.supa;
  global.supa = supaApi.supa;
  global.getSupabaseClient = () => supaApi.supa;
  if (typeof sessionMod.initLeaderElection === 'function') sessionMod.initLeaderElection();
  sessionMod.sessionSet('email', 'member60@bb.org', { localOnly: true });
  sessionMod.sessionSet('ic', '080101-14-1234', { localOnly: true });
  sessionMod.sessionSet('name', 'Member 60', { localOnly: true });
  sessionMod.sessionSet('rank', 'Corporal', { localOnly: true });
  supaApi.supa.safeConfigUpdate = async (k, fn) => {
    if (k === 'bb_member_presence') dbPresenceWrites++;
    return typeof fn === 'function' ? fn({}) : fn;
  };
  supaApi.PortalRealtime.trackPresence = (key, payload) => {
    trackedPresencePayload = { key, payload };
    return true;
  };

  // Normal online/idle transitions must produce 0 DB writes
  await sessionMod.sendPresenceHeartbeat('online');
  await sessionMod.sendPresenceHeartbeat('idle');
  assert.strictEqual(dbPresenceWrites, 0, 'Periodic/status presence updates must perform 0 Postgres writes');
  assert.ok(trackedPresencePayload && trackedPresencePayload.key === 'member60@bb.org', 'Presence updates must track via Native Realtime Presence');

  // Login-only persistence writes once
  await sessionMod.sendPresenceHeartbeat('online', { persistLastSeen: true });
  assert.strictEqual(dbPresenceWrites, 1, 'Login-only persistLastSeen writes bb_member_presence exactly once');

  // Restore hooks and verify presence_state + presence_diff multi-device joins & leaves
  supaApi.PortalRealtime.trackPresence = origTrack;
  supaApi.PortalRealtime.untrackPresence = origUntrack;
  supaApi.supa.safeConfigUpdate = origSafeUpdate;

  supaApi.PortalRealtime.applyPresenceState({
    'alice@bb.org': {
      metas: [
        { phx_ref: 'ref_phone', key: 'alice@bb.org', email: 'alice@bb.org', name: 'Alice', status: 'idle' },
        { phx_ref: 'ref_laptop', key: 'alice@bb.org', email: 'alice@bb.org', name: 'Alice', status: 'online' }
      ]
    }
  });
  let aliceStatus = sessionMod.getMemberPresenceStatus({ email: 'alice@bb.org', name: 'Alice' });
  assert.strictEqual(aliceStatus.status, 'online', 'Online device takes precedence over idle device for same member');

  // Laptop closes -> phone still connected as idle
  supaApi.PortalRealtime.applyPresenceDiff({
    joins: {},
    leaves: { 'alice@bb.org': { metas: [{ phx_ref: 'ref_laptop', key: 'alice@bb.org' }] } }
  });
  aliceStatus = sessionMod.getMemberPresenceStatus({ email: 'alice@bb.org', name: 'Alice' });
  assert.strictEqual(aliceStatus.status, 'idle', 'Remaining idle device keeps member Away/Idle when laptop closes');

  // Last device disconnects -> instantly Offline with Last seen
  supaApi.PortalRealtime.applyPresenceDiff({
    joins: {},
    leaves: { 'alice@bb.org': { metas: [{ phx_ref: 'ref_phone', key: 'alice@bb.org' }] } }
  });
  aliceStatus = sessionMod.getMemberPresenceStatus({ email: 'alice@bb.org', name: 'Alice' });
  assert.strictEqual(aliceStatus.status, 'offline', 'Disconnecting last device instantly flips member to Offline');
  assert.ok(aliceStatus.label.includes('Last seen'), 'Offline member retains Last seen label');
  console.log('  ✔ Native Realtime Presence state/diff multi-device sync & 0-DB-write heartbeats verified');

  // ── 13. Phase 2: FCM Server-Side Edge Function Hardening ─────────────────────
  if (typeof global.document === 'undefined') {
    global.document = { readyState: 'complete', getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  }
  const fcmMod = require('../js/api/fcm.js');
  let edgePushCall = null;
  global.window.PortalWebPush = {
    notify: async (category, topics, targetId, meta) => {
      edgePushCall = { category, topics, targetId, meta };
      return true;
    }
  };
  assert.strictEqual(await fcmMod.getFcmCredentials(), null, 'Client browser must NEVER fetch bb_fcm_service_account');
  const pushSent = await fcmMod.sendPortalPushNotification({
    type: 'announcement',
    title: 'Parade Notice',
    body: 'Fall in at 9:30 AM',
    tab: 'home',
    targetId: 'ann-42'
  });
  assert.strictEqual(pushSent, true, 'sendPortalPushNotification must succeed via Edge Function');
  assert.ok(edgePushCall && edgePushCall.category === 'announcement' && edgePushCall.topics.includes('announcements'), 'Notification must dispatch through PortalWebPush.notify');
  assert.strictEqual(edgePushCall.meta.title, 'Parade Notice', 'Custom title forwarded to Edge Function for FCM');
  const edgeTs = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'functions', 'portal-web-push', 'index.ts'), 'utf8');
  assert.ok(edgeTs.includes("Deno.env.get('FCM_SERVICE_ACCOUNT_JSON')"), 'Edge Function must read server-only FCM_SERVICE_ACCOUNT_JSON secret');
  const mig033 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '033_lockdown_fcm_secret.sql'), 'utf8');
  assert.ok(mig033.includes("DELETE FROM bb_config WHERE key = 'bb_fcm_service_account'") && mig033.includes("key <> 'bb_fcm_service_account'"), 'Migration 033 must purge and block bb_fcm_service_account');
  console.log('  ✔ FCM Edge Function routing, zero client secret access, and Migration 033 lockdown verified');

  // ── 14. Phase 2: Gallery Google Drive Only, Public CDN Resources & Safe Migration ──
  const indexHtmlSrc = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(!indexHtmlSrc.includes('id="gallery-drop"') && !indexHtmlSrc.includes('id="gallery-file"'), 'Direct gallery upload dropzone removed from index.html');
  assert.ok(indexHtmlSrc.includes('Anyone with the link'), 'Admin Google Drive sharing guide rendered in Gallery');
  assert.ok(!indexHtmlSrc.includes('id="adm-res-vis"'), 'Resource Role Visibility dropdown removed from Admin Console');

  const resMod = require('../js/modules/resources.js');
  let uploadedResBucket = null;
  let uploadedResPath = null;
  global.supa = {
    uploadFile: async (bucket, filePath) => { uploadedResBucket = bucket; uploadedResPath = filePath; return { Key: filePath }; },
    fileUrl: (bucket, filePath, opts) => `https://test.supabase.co/storage/v1/object/${opts && opts.private === false ? 'public' : 'authenticated'}/${bucket}/${filePath}`
  };
  const uploadedDocUrl = await resMod.handleResourceFileUpload({
    files: [{ name: 'Drill_Manual.pdf', size: 2048, type: 'application/pdf', arrayBuffer: async () => new ArrayBuffer(8) }]
  });
  assert.strictEqual(uploadedResBucket, 'gallery', 'Resources upload to CDN-cached public gallery bucket under resources/ prefix');
  assert.ok(uploadedResPath && uploadedResPath.startsWith('resources/doc_'), 'Resource object stored under resources/ path');
  assert.ok(uploadedDocUrl.includes('/storage/v1/object/public/gallery/resources/'), 'Resource URL uses public Cloudflare CDN path');

  const migScript = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'migrate-catalog-base64-to-storage.js'), 'utf8');
  assert.ok(migScript.includes('bb_badge_defs') && migScript.includes('bb_uniform_items'), 'Migration script covers badges and uniforms catalog');
  assert.ok(!migScript.includes('/rest/v1/bb_members') && !migScript.includes('/object/avatars') && !migScript.includes('bb_member_pfps'), 'Migration script never touches user profile photos');
  console.log('  ✔ Gallery Drive-only guide, public CDN resources, and profile-photo-safe migration script verified');


  // Exercise the actual lifecycle listeners with one separate JS realm per member.
  const vm = require('node:vm');
  const apiSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'api', 'supabase.js'), 'utf8');
  const listenersStart = indexHtmlSrc.indexOf('// Session Verification Listeners:');
  const listenersEnd = indexHtmlSrc.indexOf("window.addEventListener('load', function()", listenersStart);
  assert.ok(listenersStart >= 0 && listenersEnd > listenersStart, 'Portal session lifecycle fixture must remain available');
  const shellListeners = indexHtmlSrc.slice(listenersStart, listenersEnd);
  const simulatedMembers = 64;
  let simulatedNow = 100000;
  let apiRequests = 0;

  class SimulationClock extends Date {
    static now() { return simulatedNow; }
  }

  const clients = Array.from({ length: simulatedMembers }, (_, index) => {
    const events = new Map();
    const addEvent = (type, listener) => {
      const listeners = events.get(type) || [];
      listeners.push(listener);
      events.set(type, listeners);
    };
    let signedIn = false;
    const realm = vm.createContext({
      window: { addEventListener: addEvent },
      document: { addEventListener: addEvent, visibilityState: 'visible' },
      navigator: { onLine: true },
      Date: SimulationClock,
      AbortController,
      setTimeout: () => 1,
      clearTimeout: () => {},
      sessionGet: key => signedIn && (key === 'ic' || key === 'email') ? 'fixture-' + index : null,
      fetch: async () => {
        apiRequests++;
        return { ok: true, status: 200, json: async () => [] };
      }
    });
    vm.runInContext(apiSource, realm);
    vm.runInContext(shellListeners, realm);
    return {
      signIn: () => { signedIn = true; },
      emit: type => { (events.get(type) || []).forEach(listener => listener()); }
    };
  });

  clients.forEach(client => { client.emit('focus'); client.emit('visibilitychange'); client.emit('online'); });
  await new Promise(setImmediate);
  assert.strictEqual(apiRequests, 0, 'Guests returning to the login screen must not start background database polling');

  clients.forEach(client => { client.signIn(); client.emit('focus'); });
  await new Promise(setImmediate);
  const readsPerRound = apiRequests;
  assert.strictEqual(readsPerRound, 384, '64 signed-in customers receive one six-read fallback refresh each');

  for (let repeat = 0; repeat < 8; repeat++) {
    simulatedNow += 1000;
    clients.forEach(client => { client.emit('focus'); client.emit('visibilitychange'); });
    await new Promise(setImmediate);
  }
  assert.strictEqual(apiRequests, readsPerRound, 'Focus and visibility churn must respect the fallback refresh cooldown');
  simulatedNow += 15000;
  clients.forEach(client => client.emit('focus'));
  await new Promise(setImmediate);
  assert.strictEqual(apiRequests, readsPerRound * 2, 'Member refresh still runs when the cooldown ends');
  console.log('  ✔ 64 isolated clients: 0 guest fallback reads and 384 reads across nine signed-in focus rounds');

  const gallerySource = fs.readFileSync(path.join(__dirname, '..', 'js', 'modules', 'gallery.js'), 'utf8');
  const galleryBase = 'https://fixture.supabase.invalid';
  const objectUrl = galleryBase + '/storage/v1/object/sign/gallery/fixture.jpg';
  const expiredUrl = objectUrl + '?token=header.' + Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url') + '.signature';
  const freshUrl = objectUrl + '?token=fresh';
  const requestedImages = [];
  const testImage = { isConnected: true, set src(value) { requestedImages.push(value); } };
  const galleryRealm = vm.createContext({
    URL, atob,
    SUPA_URL: galleryBase,
    Date: SimulationClock,
    escapeHtml: value => value,
    window: { supa: { createSignedUrl: async () => ({ signedUrl: freshUrl }) } }
  });
  vm.runInContext(gallerySource, galleryRealm);
  assert.ok(!galleryRealm.storyCoverSource(expiredUrl).includes('src="' + expiredUrl), 'Old storage credentials must stay out of rendered preview image sources');
  galleryRealm.loadStoryCover(testImage, expiredUrl);
  await new Promise(setImmediate);
  assert.deepStrictEqual(requestedImages, [freshUrl], 'A legacy story cover refreshes its signature before making a media request');
  console.log('  ✔ Story cover refreshes an expired signed URL before loading');

  // ── 13. Cascade Deletions, 1,000+/5,000+ Pagination & 2MB/DOCX Limits ───────
  const utilsMod = require('../js/core/utils.js');
  const { parseDataAttachmentUri } = require('./migrate-task49-attachments.js');

  function makeDomEl(tag) {
    const el = {
      tagName: (tag || 'div').toUpperCase(),
      id: '',
      className: '',
      _innerHTML: '',
      textContent: '',
      value: '',
      style: {},
      dataset: {},
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); }
      },
      _listeners: {},
      _attrs: {},
      _queryCache: new Map(),
      addEventListener(evt, fn) {
        if (!this._listeners[evt]) this._listeners[evt] = [];
        this._listeners[evt].push(fn);
      },
      async trigger(evt) {
        const list = this._listeners[evt] || [];
        for (const fn of list) await fn({ target: this, stopPropagation() {} });
      },
      setAttribute(k, v) { this._attrs[k] = String(v); },
      getAttribute(k) { return Object.hasOwn(this._attrs, k) ? this._attrs[k] : null; },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const res = [];
        const idM = sel.match(/^#([\w-]+)$/);
        const attrM = sel.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
        const getCachedBtn = (cacheKey, initAttr, initVal, idVal) => {
          if (this._queryCache.has(cacheKey)) return this._queryCache.get(cacheKey);
          const btn = makeDomEl('button');
          if (idVal) btn.id = idVal;
          if (initAttr) btn.setAttribute(initAttr, initVal);
          this._queryCache.set(cacheKey, btn);
          return btn;
        };
        if (idM) {
          const re = new RegExp(`id="${idM[1]}"`);
          if (re.test(this._innerHTML)) {
            res.push(getCachedBtn('id:' + idM[1], null, null, idM[1]));
          }
          return res;
        }
        if (attrM) {
          const attrName = attrM[1];
          const re = new RegExp(`${attrName}="([^"]*)"`, 'g');
          let match;
          while ((match = re.exec(this._innerHTML)) !== null) {
            if (attrM[2] === undefined || match[1] === attrM[2]) {
              res.push(getCachedBtn(attrName + ':' + match[1], attrName, match[1]));
            }
          }
          return res;
        }
        return res;
      }
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._innerHTML; },
      set(v) {
        this._innerHTML = String(v);
        this._queryCache.clear();
      }
    });
    return el;
  }

  // 13a. Forms cascade delete + 1,500-row pagination + 50/page table paging
  const formsSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'modules', 'forms.js'), 'utf8');
  const formStorageDeletes = [];
  const formOrderDeletes = [];
  let savedFormCatalog = null;
  const mockFormCatalog = [
    {
      id: 'form_cascade_1',
      name: 'Annual Camp Registration',
      type: 'builtin',
      status: 'active',
      active: true,
      items: [
        { id: 'img1', type: 'image', url: 'https://fixture.supabase.invalid/storage/v1/object/public/gallery/catalog/forms/unique_banner.jpg' },
        { id: 'img2', type: 'image', url: 'https://fixture.supabase.invalid/storage/v1/object/public/gallery/catalog/forms/shared_logo.jpg' },
        { id: 'q1', type: 'short', title: 'Full Name' }
      ]
    },
    {
      id: 'form_keep_2',
      name: 'Parent Consent',
      type: 'builtin',
      status: 'active',
      active: true,
      items: [
        { id: 'img_shared', type: 'image', url: 'https://fixture.supabase.invalid/storage/v1/object/public/gallery/catalog/forms/shared_logo.jpg' },
        { id: 'q2', type: 'short', title: 'Emergency Contact' }
      ]
    }
  ];
  const generated65Responses = Array.from({ length: 65 }, (_, idx) => ({
    order_number: 'FORM-RESP-' + String(idx + 1).padStart(4, '0'),
    notes: 'form_cascade_1',
    member_name: 'Member ' + (idx + 1),
    created_at: '2026-11-28T00:00:00Z',
    items: JSON.stringify({
      form_id: 'form_cascade_1',
      form_name: 'Annual Camp Registration',
      answers: {
        'Full Name': idx === 0
          ? 'https://fixture.supabase.invalid/storage/v1/object/public/gallery/catalog/forms/resp_slip.jpg'
          : 'Cadet ' + (idx + 1)
      }
    })
  }));
  const formDomNodes = {
    'admin-forms-list': makeDomEl('div'),
    'gf-tab-container': makeDomEl('div'),
    'form-responses-filter': Object.assign(makeDomEl('select'), { value: '' }),
    'admin-form-responses-list': makeDomEl('div')
  };
  const formBtnNodes = {};
  const formsSupa = {
    get: async queryPath => {
      if (queryPath.startsWith('bb_config?key=eq.bb_custom_forms')) {
        return [{ key: 'bb_custom_forms', value: JSON.stringify(savedFormCatalog || mockFormCatalog) }];
      }
      if (queryPath.startsWith('bb_orders?') && queryPath.includes('order_number=like.FORM-*')) {
        if (queryPath.includes('notes.eq.form_big_1500')) {
          const offM = queryPath.match(/offset=(\d+)/);
          const off = offM ? Number(offM[1]) : 0;
          const totalBig = 1500;
          const sliceLen = Math.max(0, Math.min(1000, totalBig - off));
          return Array.from({ length: sliceLen }, (_, idx) => ({
            order_number: 'FORM-BIG-' + (off + idx + 1),
            notes: 'form_big_1500',
            member_name: 'Respondent ' + (off + idx + 1),
            created_at: '2026-11-29T00:00:00Z',
            items: JSON.stringify({ form_id: 'form_big_1500', form_name: 'Big Survey', answers: { Q1: 'Ans ' + (off + idx + 1) } })
          }));
        }
        return generated65Responses;
      }
      return [];
    },
    delete: async delPath => { formOrderDeletes.push(delPath); return []; },
    deleteFile: async (bucket, filePath) => { formStorageDeletes.push({ bucket, path: filePath }); return true; },
    safeConfigUpdate: async (key, payload) => {
      if (key === 'bb_custom_forms') savedFormCatalog = payload;
      return payload;
    },
    recordConfigSnapshot: () => {}
  };
  const formsDoc = {
    getElementById(id) {
      if (formDomNodes[id]) return formDomNodes[id];
      if (id === 'gf-tbl-prev' || id === 'gf-tbl-next') {
        if (!formBtnNodes[id]) {
          formBtnNodes[id] = makeDomEl('button');
          formBtnNodes[id].id = id;
        }
        return formBtnNodes[id];
      }
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const formsRealm = vm.createContext({
    URL, encodeURIComponent, decodeURIComponent, crypto, Date, Math, JSON, Set, Map, Promise, console, setTimeout,
    window: { supa: formsSupa, _mockGfResponses: null },
    document: formsDoc,
    supa: formsSupa,
    getSupaClient: () => formsSupa,
    escapeHtml: utilsMod.escapeHtml,
    sanitizeText: utilsMod.sanitizeText,
    sanitizeHtml: utilsMod.sanitizeHtml,
    safeUrl: utilsMod.safeUrl,
    showConfirmModal: async () => true,
    showToast: () => {},
    renderSkeletonTable: () => ''
  });
  vm.runInContext(formsSource, formsRealm);
  await formsRealm.loadCustomForms(true);
  const delFormRes = await formsRealm.deleteForm('form_cascade_1');
  assert.strictEqual(delFormRes, true, 'deleteForm must complete cleanly');
  assert.strictEqual(savedFormCatalog.length, 1);
  assert.strictEqual(savedFormCatalog[0].id, 'form_keep_2', 'Remaining form definition must stay intact');
  assert.strictEqual(formOrderDeletes.filter(p => p.includes('order_number=in.(')).length, 2, '65 responses must delete in 2 chunked batches of <= 40');
  assert.ok(formOrderDeletes.some(p => p.includes('order_number=like.FORM-*&notes=eq.form_cascade_1')), 'Must sweep remaining responses matching form id');
  assert.ok(formStorageDeletes.some(d => d.path === 'catalog/forms/unique_banner.jpg'), 'Must delete deleted form banner from Storage');
  assert.ok(formStorageDeletes.some(d => d.path === 'catalog/forms/resp_slip.jpg'), 'Must delete uploaded file from deleted form response');
  assert.ok(!formStorageDeletes.some(d => d.path === 'catalog/forms/shared_logo.jpg'), 'Must NOT delete image still referenced by another active form');

  // Verify 1,500-row paginated load & 50-row Table View slicing in renderGfResponsesTab
  formsRealm.window._gfCurrentForm = null;
  vm.runInContext('_gfCurrentForm = { id: "form_big_1500", name: "Big Survey", status: "active", active: true, items: [{ id: "q1", type: "short", title: "Q1" }] }; _gfActiveTab = "responses"; _gfResponsesViewMode = "table";', formsRealm);
  await formsRealm.renderGfResponsesTab();
  const gfHtml = formDomNodes['gf-tab-container'].innerHTML;
  const page1RowCount = (gfHtml.match(/<tr/g) || []).length - 1; // minus thead row
  assert.strictEqual(formsRealm.window._gfResponsesList.length || vm.runInContext('_gfResponsesList.length', formsRealm), 1500, 'Must paginate across multiple 1,000-row batches for 1,500 responses');
  assert.strictEqual(page1RowCount, 50, 'Table View DOM must render 50 rows on page 1');
  assert.ok(gfHtml.includes('Page 1 of 30') && gfHtml.includes('gf-tbl-next'), 'Table View must render pagination bar for 1,500 responses');
  console.log('  ✔ Form cascade delete (responses + Storage images) and 1,500-row / 50-per-page pagination verified');

  // 13b. Uniform Orders 1,120-row pagination + 50/page + verified order retirement + 2MB PDF limit
  const ordersSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'modules', 'orders.js'), 'utf8');
  const orderOpSequence = [];
  const ordersListEl = makeDomEl('div');
  const ordersQueries = [];
  const ordersSupa = {
    get: async queryPath => {
      ordersQueries.push(queryPath);
      if (queryPath.startsWith('bb_orders?') && queryPath.includes('order_number=not.like.FORM-*')) {
        const offM = queryPath.match(/offset=(\d+)/);
        const off = offM ? Number(offM[1]) : 0;
        const total = 1120;
        const count = Math.max(0, Math.min(1000, total - off));
        return Array.from({ length: count }, (_, idx) => {
          const num = off + idx + 1;
          const orderNum = num === 1 ? 'BB-2026JanA01' : ('BB-2026JanB' + String(num).padStart(2, '0'));
          return {
            order_number: orderNum,
            member_name: 'Buyer ' + num,
            ic: 'ic_' + num,
            rank: 'Corporal',
            squad: 'Alpha',
            created_at: '2026-11-29T00:00:00Z',
            status: 'pending',
            items: JSON.stringify([{ key: 'shirt', name: 'BB Uniform Shirt', qty: 1, price: 45, size: 'M' }]),
            notes: '',
            total_amount: 45,
            has_payment_proof: num === 1
          };
        });
      }
      return [];
    },
    delete: async delPath => {
      orderOpSequence.push('delete:' + delPath);
      return [];
    }
  };
  const ordersDoc = {
    getElementById(id) {
      if (id === 'admin-orders-list') return ordersListEl;
      if (id === 'admin-order-search' || id === 'admin-order-form-filter') return { value: '' };
      if (id === 'confirm-btn') return { disabled: false };
      if (id === 'uniform-proof-status') return { textContent: '', dataset: {} };
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const ordersWin = {
    supa: ordersSupa,
    hasAdminModuleAccess: () => true,
    authorizeAdminMutation: async () => true,
    getAdminSessionToken: () => 'b'.repeat(64),
    PortalWebPush: {
      viewPaymentProof: async () => ({ url: 'https://fixture.supabase.invalid/signed.jpg', contentType: 'image/jpeg' }),
      deleteUniformOrder: async (orderNum, ownerId, adminToken) => {
        assert.strictEqual(adminToken, 'b'.repeat(64));
        orderOpSequence.push('deleteUniformOrder:' + orderNum + ':' + ownerId);
        return { deleted: true, receiptPending: true };
      }
    }
  };
  const ordersRealm = vm.createContext({
    URL, encodeURIComponent, crypto, Date, Math, JSON, Set, Map, Promise, console, Blob, File, Uint8Array,
    window: ordersWin,
    document: ordersDoc,
    supa: ordersSupa,
    getSupaClient: () => ordersSupa,
    sessionGet: k => k === 'ic' ? 'buyer1' : 'buyer1@example.org',
    escapeHtml: utilsMod.escapeHtml,
    sanitizeHtml: utilsMod.sanitizeHtml,
    showConfirmModal: async () => true,
    withSmartButtonLock: (_button, callback) => callback(),
    showToast: () => {},
    renderSkeletonTable: () => ''
  });
  vm.runInContext(ordersSource, ordersRealm);
  await ordersRealm.renderAdminOrders(true);
  assert.ok(ordersQueries.some(q => q.includes('order_number=not.like.FORM-*') && q.includes('offset=1000')), 'Uniform orders query must exclude FORM-* and fetch offset=1000');
  assert.strictEqual(vm.runInContext('_cachedAdminOrdersList.length', ordersRealm), 1120, 'Summary and CSV cache must retain all 1,120 orders');
  assert.strictEqual(ordersListEl.querySelectorAll('[data-del-sub]').length, 50, 'Table View must render 50 order rows per page');
  assert.ok(ordersListEl.innerHTML.includes('Page 1 of 23'), 'Orders pagination bar must reflect 1,120 orders across 23 pages');

  const delOrderBtn = ordersListEl.querySelector('[data-del-sub="BB-2026JanA01"]');
  assert.ok(delOrderBtn, 'First row delete button must exist');
  ordersWin.getAdminSessionToken = () => '';
  await delOrderBtn.trigger('click');
  assert.deepStrictEqual(orderOpSequence, [], 'A missing admin session must leave the order and receipt untouched');
  ordersWin.getAdminSessionToken = () => 'b'.repeat(64);
  await delOrderBtn.trigger('click');
  await new Promise(setImmediate);
  assert.deepStrictEqual(
    orderOpSequence,
    ['deleteUniformOrder:BB-2026JanA01:ic_1'],
    'The order list sends one verified deletion request without a second client-side order DELETE'
  );

  // Verify 2MB PDF receipt limit in stageUniformPaymentProof
  const pdfHeader = new TextEncoder().encode('%PDF-1.4\n');
  const pdfFooter = new TextEncoder().encode('\n%%EOF');
  const over2MbPdf = new File([pdfHeader, new Uint8Array(2.5 * 1024 * 1024), pdfFooter], 'over2mb.pdf', { type: 'application/pdf' });
  const under2MbPdf = new File([pdfHeader, new Uint8Array(1.5 * 1024 * 1024), pdfFooter], 'under2mb.pdf', { type: 'application/pdf' });
  assert.strictEqual(await ordersRealm.stageUniformPaymentProof(over2MbPdf), false, 'PDF receipts over 2 MB must be rejected');
  assert.strictEqual(await ordersRealm.stageUniformPaymentProof(under2MbPdf), true, 'Valid PDF receipts under 2 MB must be accepted');
  console.log('  ✔ Uniform orders 1,120-row pagination, verified receipt retirement, and 2 MB PDF limit verified');

  const fixtureOrigin = 'https://fixture.supabase.invalid';
  const ownProductPath = 'catalog/uniforms/item_owned_1760000000000.jpg';
  const sharedProductPath = 'catalog/uniforms/item_shared_1760000000001.jpg';
  const productImage = filePath => fixtureOrigin + '/storage/v1/object/public/gallery/' + filePath;
  let productList = [
    { key: 'owned', name: 'Own photo', image: productImage(ownProductPath) },
    { key: 'shared', name: 'Shared photo', image: productImage(sharedProductPath) },
    { key: 'keeper', name: 'Reference to shared photo', image: productImage(sharedProductPath) + '?cache=1' },
    { key: 'wrong-owner', name: 'Photo belongs to a different upload', image: productImage('catalog/uniforms/item_else_1760000000002.jpg') }
  ];
  const productOperations = [];
  ordersWin.SUPA_URL = fixtureOrigin;
  ordersSupa.safeConfigUpdate = async (_key, update) => {
    productList = update(productList);
    productOperations.push('save');
    return productList;
  };
  ordersSupa.deleteFile = async (_bucket, filePath) => { productOperations.push(filePath); return true; };
  await ordersRealm.deleteProduct('shared');
  await ordersRealm.deleteProduct('wrong-owner');
  await ordersRealm.deleteProduct('owned');
  assert.deepStrictEqual(productOperations, ['save', 'save', 'save', ownProductPath],
    'Only a matching, unreferenced product image may be reclaimed after its catalog write');

  // 13c. Announcements cascade infographic Storage deletion (after DB delete succeeds)
  const annSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'modules', 'announcements.js'), 'utf8');
  const annOps = [];
  let annImageMap = { 'ann-1': 'https://fixture.supabase.invalid/storage/v1/object/public/gallery/photo_1760000000000_ann.jpg' };
  const annSupa = {
    get: async queryPath => {
      if (queryPath.includes('bb_announcements_images')) {
        return [{ value: JSON.stringify(annImageMap) }];
      }
      return [];
    },
    upsert: async (table, row) => {
      if (row && row.key === 'bb_announcements_images') annImageMap = JSON.parse(row.value);
      annOps.push('upsert:' + (row && row.key));
      return [row];
    },
    delete: async delPath => { annOps.push('delete:' + delPath); return []; },
    deleteFile: async (bucket, filePath) => { annOps.push('deleteFile:' + bucket + ':' + filePath); return true; }
  };
  const annRealm = vm.createContext({
    URL, encodeURIComponent, decodeURIComponent, Date, JSON, Set, Promise, console,
    SUPA_URL: 'https://fixture.supabase.invalid',
    window: {
      galleryImages: [],
      verifyAdminSessionSync: () => true,
      RBAC: { hasModulePermission: () => true }
    },
    supa: annSupa,
    RBAC: { hasModulePermission: () => true },
    verifyAdminSessionSync: () => true,
    showConfirmModal: async () => true,
    showToast: () => {},
    renderAnnouncements: () => {},
    renderAdminAnnList: () => {}
  });
  vm.runInContext(annSource, annRealm);
  annRealm.announcements.push({
    id: 'ann-1',
    title: 'Parade Poster',
    body: '<p>See poster</p>',
    image_url: annImageMap['ann-1']
  });
  await annRealm.deleteAnnouncement(annRealm.announcements.length - 1);
  assert.ok(annOps.includes('delete:bb_announcements?id=eq.ann-1'), 'Must delete announcement row');
  assert.ok(!Object.hasOwn(annImageMap, 'ann-1'), 'Must remove announcement id from bb_announcements_images map');
  assert.ok(annOps.includes('deleteFile:gallery:photo_1760000000000_ann.jpg'), 'Must delete the locally uploaded announcement infographic');
  const storyCover = 'https://fixture.supabase.invalid/storage/v1/object/sign/gallery/photo_1760000000001_share.jpg?token=story';
  annRealm.window.storyHighlights = [{ cover: storyCover, items: [] }];
  annRealm.announcements.push({
    id: 'ann-2', title: 'Shared infographic',
    body: '<img src="https://another.supabase.invalid/storage/v1/object/public/gallery/photo_1760000000002_other.jpg">',
    image_url: storyCover
  });
  await annRealm.deleteAnnouncement(annRealm.announcements.length - 1);
  assert.ok(annOps.includes('delete:bb_announcements?id=eq.ann-2'));
  assert.strictEqual(annOps.filter(op => op.startsWith('deleteFile:')).length, 1,
    'Deleting an announcement must preserve media linked from a current story or another project');
  console.log('  ✔ Announcement cascade infographic cleanup verified');

  // Resource bulk cleanup preserves live aliases and ignores unrelated storage namespaces.
  const resourceSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'modules', 'resources.js'), 'utf8');
  const ownResourcePath = 'resources/doc_1760000000000_own.pdf';
  const sharedResourcePath = 'resources/doc_1760000000001_share.pdf';
  const resourceOperations = [];
  const resourceRealm = vm.createContext({
    URL, SUPA_URL: fixtureOrigin, console,
    showConfirmModal: async () => true,
    supa: {
      safeConfigUpdate: async (_key, next) => {
        resourceOperations.push('save');
        return [...next, { id: 'concurrent-reference', url: productImage(sharedResourcePath) + '?cache=1' }];
      },
      deleteFile: async (_bucket, filePath) => { resourceOperations.push(filePath); return true; }
    }
  });
  vm.runInContext(resourceSource, resourceRealm);
  resourceRealm.resources.push(
    { id: 'owned', url: productImage(ownResourcePath) },
    { id: 'shared', url: productImage(sharedResourcePath) },
    { id: 'else', url: productImage(ownProductPath) }
  );
  await resourceRealm.clearAllResources();
  assert.deepStrictEqual(resourceOperations, ['save', ownResourcePath],
    'Bulk resource cleanup protects paths still used in the confirmed resource catalog');
  console.log('  ✔ Catalog cleanup keeps shared and out-of-scope assets');

  // 13d. Tasks 1,000+ pagination, docx security allowlist on tasks/, & task 49 base64 parser
  global.validateFileSecurity = utilsMod.validateFileSecurity;
  global.fetch = async (uploadUrl, opts) => {
    if (opts && opts.method === 'DELETE') return { ok: true };
    return { ok: true, json: async () => ({ Key: uploadUrl }) };
  };
  const docxBlob = new File(
    [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])],
    'Target_Award_Workbook.docx',
    { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
  );
  await supaApi.supa.uploadFile('gallery', 'tasks/49/workbook.docx', docxBlob);
  global.fetch = origFetch;

  const parsedDocx = parseDataAttachmentUri(
    'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEsDBAoAAA==',
    'Workbook.docx'
  );
  assert.ok(parsedDocx && parsedDocx.mime.includes('wordprocessingml') && parsedDocx.buffer.length > 0, 'Task 49 migration helper must parse inline .docx data URIs');
  console.log('  ✔ Tasks docx Storage policy & migration parser verified');

  console.log('\n🎉 ALL MULTI-TAB CONCURRENCY & 60-USER SCALE STRESS TESTS PASSED 100%!\n');
  process.exit(0);
})();
