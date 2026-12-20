const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { webcrypto } = require('node:crypto');

const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const startup = html.slice(html.indexOf('function processGoogleSignInReturn('), html.indexOf('function handleHashNavigation('));
const member = readFileSync(join(__dirname, '../js/modules/member.js'), 'utf8');
const pendingKey = 'bb_google_oidc_pending';

function storage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  };
}

function portal(native = false) {
  const requests = [];
  const logins = [];
  const assigned = [];
  const sessionStorage = storage();
  const localStorage = storage();
  const location = { hash: '#member', assign: url => assigned.push(url) };
  const state = (native ? 'app_' : '') + '1'.repeat(32);
  const pending = { state, nonce: '2'.repeat(32), remember: false, createdAt: Date.now() };
  const fragment = '#state=' + state + '&id_token=synthetic.response';
  const history = { replaceState: (_, __, hash) => { location.hash = hash; } };
  const window = {
    location, sessionStorage, localStorage, SUPA_URL: 'https://example.invalid',
    addEventListener(event, handler) { if (event === 'load') this.boot = handler; }
  };
  if (native) window.PortalAuth = { consumePendingAuthCallback: () => fragment };
  const ctx = {
    window, history, URLSearchParams, sessionStorage, localStorage,
    fetch: async (_, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, status: 200, json: async () => ({ accounts: [{ ic: 'sample' }], email: 'sample@example.invalid' }) };
    },
    switchTab(tab) { assert.equal(tab, 'member'); },
    updateOfflineIndicator() {},
    updateNavUserHeader() {},
    sessionGet() { assert.fail('The signed-out route guard ran before Google sign-in'); }
  };
  runInNewContext(member, ctx);
  ctx.completeLoginWithAccount = (account, remember) => logins.push([account.ic, remember]);
  const verify = ctx.handleGoogleOidcCallback;
  let done;
  ctx.handleGoogleOidcCallback = hash => {
    assert.equal(location.hash, '#member', 'Clear Google response before processing');
    return (done = verify(hash, { skipReload: true }));
  };
  runInNewContext(startup, ctx);
  return { window, requests, logins, assigned, pending, fragment, verify, ctx,
    async boot(hash) {
      location.hash = hash;
      window.boot();
      return done;
    }
  };
}

function android(signIn) {
  const app = portal(true);
  const { window, ctx, assigned } = app;
  window.GOOGLE_OAUTH_CLIENT_ID = 'portal.apps.googleusercontent.com';
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android',
    Plugins: signIn ? { PortalGoogle: { signIn } } : {} };
  window.PortalAuth.openExternalAuthUrl = window.open = url => assigned.push(url);
  window.location.reload = () => { app.reloaded = true; };
  ctx.crypto = webcrypto;
  ctx.document = { querySelector: () => null, getElementById: () => ({ checked: false }) };
  return app;
}

test('Android sign-in verifies the native token once, preserves remember-me and never leaves the app', async () => {
  const calls = [];
  const app = android(options => {
    calls.push(options);
    return { idToken: 'native.token' };
  });
  const login = app.window.loginWithGoogle();
  assert.equal(await app.window.loginWithGoogle(), null);
  assert.equal((await login).ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].clientId, app.window.GOOGLE_OAUTH_CLIENT_ID);
  assert.match(calls[0].nonce, /^[a-f0-9]{64}$/);
  assert.deepEqual(app.requests, [{ idToken: 'native.token', nonce: calls[0].nonce, remember: false }]);
  assert.deepEqual(app.logins, [['sample', false]]);
  assert.equal(app.reloaded, true);
  assert.equal(app.window.location.hash, '#home');
  assert.deepEqual(app.assigned, []);
  assert.equal(app.window.sessionStorage.getItem(pendingKey), null);
  assert.equal(app.window.localStorage.getItem(pendingKey), null);
});

test('Android cancellation and unavailable credentials allow a fresh attempt without opening Chrome', async () => {
  const nonces = new Set();
  const app = android(({ nonce }) => {
    nonces.add(nonce);
    if (nonces.size === 1) throw Object.assign(new Error(), { code: 'CANCELLED' });
    if (nonces.size === 2) throw Object.assign(new Error(), { code: 'UNAVAILABLE' });
    if (nonces.size === 3) return { idToken: '' };
    return { idToken: 'retry.token' };
  });
  const messages = [];
  app.ctx.showToast = message => messages.push(message);
  assert.equal((await app.window.loginWithGoogle()).code, 'CANCELLED');
  assert.equal(messages.length, 0);
  assert.equal((await app.window.loginWithGoogle()).code, 'NATIVE_SIGN_IN_FAILED');
  assert.equal((await app.window.loginWithGoogle()).code, 'NATIVE_SIGN_IN_FAILED');
  assert.equal(app.requests.length, 0);
  assert.equal((await app.window.loginWithGoogle()).ok, true);
  assert.equal(nonces.size, 4);
  assert.equal(app.requests.length, 1);
  assert.deepEqual(app.assigned, []);
});

test('Android requires server approval and uses the selected family account and session', async () => {
  const app = android(() => ({ idToken: 'family.token' }));
  const accounts = [{ ic: 'first' }, { ic: 'second' }];
  const pushSessions = accounts.map(a => ({ memberIc: a.ic, token: 'push-' + a.ic }));
  app.ctx.fetch = async () => ({ ok: false, status: 403, json: async () => ({ code: 'ACCOUNT_BLOCKED' }) });
  assert.equal((await app.window.loginWithGoogle()).code, 'ACCOUNT_BLOCKED');
  assert.deepEqual(app.logins, []);
  app.ctx.fetch = async () => ({ ok: true, status: 200, json: async () => ({
    accounts, pushSessions, email: 'family@example.invalid'
  }) });
  const saved = [];
  app.window.PortalWebPush = { saveSession: (...args) => saved.push(args) };
  app.ctx.showAccountPickerModal = async choices => choices[1];
  assert.equal((await app.window.loginWithGoogle()).ok, true);
  assert.deepEqual(app.logins, [['second', false]]);
  assert.deepEqual(saved, [['family@example.invalid', pushSessions[1], false]]);
});

test('Android logout clears provider state and finishes even if the provider is unavailable', async () => {
  const app = android(() => {});
  const calls = [];
  app.window.Capacitor.Plugins.PortalGoogle.signOut = async () => {
    calls.push('provider');
    throw new Error('Offline');
  };
  app.ctx.sessionGet = () => '';
  app.ctx.sessionClear = () => calls.push('portal');
  app.ctx.document.getElementById = () => null;
  app.ctx.document.querySelectorAll = () => [];
  app.ctx.showAuthMode = () => {};
  app.ctx.logoutMember();
  assert.deepEqual(calls.sort(), ['portal', 'provider']);
});

test('mobile web still uses the registered OIDC redirect', async () => {
  const app = portal();
  app.ctx.navigator = { userAgent: 'Android Mobile' };
  app.window.GOOGLE_OAUTH_CLIENT_ID = 'portal.apps.googleusercontent.com';
  app.window.location.origin = 'https://portal.example.invalid';
  assert.equal((await app.window.loginWithGoogle()).redirecting, true);
  const url = new URL(app.assigned[0]);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://portal.example.invalid/');
  assert.equal(url.searchParams.get('state').startsWith('app_'), false);
});

test('signed-out mobile return reaches verification once and keeps the intended tab', async () => {
  const app = portal();
  const store = app.window.sessionStorage;
  store.setItem(pendingKey, JSON.stringify(app.pending));
  store.setItem('bb_redirect_target', 'badges');
  assert.equal((await app.boot(app.fragment)).ok, true);
  assert.deepEqual(app.requests, [{ idToken: 'synthetic.response', nonce: app.pending.nonce, remember: false }]);
  assert.deepEqual(app.logins, [['sample', false]]);
  assert.equal(store.getItem('bb_redirect_target'), 'badges');
  assert.equal(store.getItem(pendingKey), null);
});

test('Android browser handoff leaves verification to the originating app', async () => {
  const app = portal();
  const result = await app.boot('#id_token=synthetic.response&state=app_123');
  assert.equal(result.handedOffToApp, true);
  assert.ok(app.assigned[0].startsWith('firstpjbb://auth/google#'));
  assert.equal(app.requests.length, 0);
});

test('Android cold start restores local state and ignores duplicate resume callbacks', async () => {
  const app = portal(true);
  app.window.localStorage.setItem(pendingKey, JSON.stringify(app.pending));
  const cold = app.boot('#member');
  const resumed = await app.window.handleNativeGoogleAuthCallback(app.fragment);
  assert.equal((await cold).ok, true);
  assert.equal(resumed.code, 'DUPLICATE_CALLBACK');
  assert.equal(app.requests.length, 1);
  assert.deepEqual(app.logins, [['sample', false]]);
});

test('wrong, cancelled and stale returns cannot sign in or consume another attempt', async () => {
  const app = portal();
  const store = app.window.sessionStorage;
  store.setItem(pendingKey, JSON.stringify(app.pending));
  assert.equal((await app.verify('#state=wrong&id_token=synthetic.response')).code, 'STATE_MISMATCH');
  assert.ok(store.getItem(pendingKey));
  assert.equal((await app.verify('#error=access_denied&state=' + app.pending.state)).code, 'access_denied');
  assert.equal(store.getItem(pendingKey), null);
  store.setItem(pendingKey, JSON.stringify({ ...app.pending, state: 'expired', createdAt: Date.now() - 660000 }));
  assert.equal((await app.verify('#state=expired&id_token=synthetic.response')).code, 'STATE_MISMATCH');
  assert.equal(app.requests.length, 0);
});
