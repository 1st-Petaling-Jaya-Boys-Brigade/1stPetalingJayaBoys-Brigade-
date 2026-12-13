const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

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
  return { window, requests, logins, assigned, pending, fragment, verify,
    async boot(hash) {
      location.hash = hash;
      window.boot();
      return done;
    }
  };
}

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
