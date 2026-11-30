const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const source = readFileSync(resolve(__dirname, '../js/core/ui.js'), 'utf8');

function launch(options = {}) {
  const preferences = options.preferences || new Map();
  const elements = [];
  const gestures = [];
  const audioStarts = [];
  let clicked = false;
  function element() {
    const handlers = {};
    const buttons = new Map();
    return {
      classList: { add() {} },
      style: {},
      focus() {},
      setAttribute() {},
      children: [],
      appendChild(child) { this.child = child; this.children.push(child); child.parentNode = this; },
      addEventListener(type, fn) { handlers[type] = fn; },
      click() {
        clicked = true;
        try { handlers.click?.({ target: this }); } finally { clicked = false; }
      },
      querySelector(selector) {
        if (!buttons.has(selector)) buttons.set(selector, element());
        return buttons.get(selector);
      }
    };
  }
  const document = {
    body: {
      appendChild(node) { elements.push(node); node.parentNode = this; },
      removeChild(node) { elements.splice(elements.indexOf(node), 1); }
    },
    getElementById(id) { return elements.find(node => node.id === id); },
    querySelector: selector => options.onboarding && selector === '.portal-onboarding-overlay' ? {} : null,
    querySelectorAll() { return []; },
    createElement: element,
    addEventListener() {},
    removeEventListener() {}
  };
  function Notification() {}
  Notification.permission = options.permission || 'default';
  Notification.requestPermission = () => {
    gestures.push(['browser', clicked]);
    return Promise.resolve(Notification.permission = 'granted');
  };
  class Audio {
    play() {
      audioStarts.push(clicked);
      return Promise.resolve();
    }
    pause() {}
  }
  const window = {
    Notification,
    isSecureContext: true,
    location: { protocol: 'https:' },
    matchMedia: () => ({ matches: Boolean(options.installed) }),
    Capacitor: options.native ? { isNativePlatform: () => true, getPlatform: () => 'android' } : undefined,
    PortalWebPush: options.ios || options.backgroundPush ? {
      isIOS: () => Boolean(options.ios),
      supportsBackgroundPush: () => Boolean(options.backgroundPush),
      isEnabled: () => Boolean(options.enabled),
      readyForSetup: () => Promise.resolve((options.backgroundPush || Boolean(options.installed)) && options.ready !== false),
      enable: () => {
        gestures.push([options.ios ? 'ios' : 'web-push', clicked]);
        return options.enable ? options.enable() : Promise.resolve();
      }
    } : undefined
  };
  runInNewContext(source, {
    window, document, Notification, Audio, navigator: {}, module: { exports: {} },
    localStorage: {
      getItem: key => preferences.get(key) ?? null,
      setItem: (key, value) => preferences.set(key, value)
    },
    sessionGet: key => key === 'ic' && !options.guest ? 'member' : null,
    setTimeout: (fn, delay) => { if (delay === 200) queueMicrotask(fn); }
  });
  const dialog = () => elements.find(node => node.className === 'portal-modal-overlay');
  const click = selector => {
    assert.ok(dialog(), 'Expected the first-launch permission dialog');
    dialog().child.querySelector(selector).click();
  };
  return { window, dialog, click, gestures, preferences, audioStarts };
}

test('iOS Home Screen setup requests permission synchronously from Enable and only once', async () => {
  const portal = launch({ ios: true, installed: true, permission: 'granted' });
  const offered = portal.window.maybeOfferNotificationSetup();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(portal.gestures, []);
  portal.click('#portal-modal-ok');
  assert.deepEqual(portal.gestures, [['ios', true]]);
  assert.deepEqual(portal.audioStarts, [true]);
  await offered;
  await portal.window.maybeOfferNotificationSetup();
  assert.equal(portal.dialog(), undefined);
});

test('desktop consent opens the OS/browser permission request on click and preserves mute', async () => {
  const portal = launch({
    installed: true,
    permission: 'granted',
    preferences: new Map([['bb_notif_sound_enabled', 'false'], ['bb_notif_system_enabled', 'true']])
  });
  const offered = portal.window.maybeOfferNotificationSetup();
  assert.deepEqual(portal.gestures, []);
  portal.click('#portal-modal-ok');
  assert.deepEqual(portal.gestures, [['browser', true]]);
  await offered;
  assert.equal(portal.preferences.get('bb_notif_system_enabled'), 'true');
  assert.equal(portal.preferences.get('bb_notif_sound_enabled'), 'false');
  assert.deepEqual(portal.audioStarts, []);
});

test('Not now persists on relaunch, and guests, installed Android, and Safari tabs skip the offer', async () => {
  const portal = launch();
  const offered = portal.window.maybeOfferNotificationSetup();
  portal.click('#portal-modal-cancel');
  await offered;
  assert.deepEqual(portal.gestures, []);

  for (const options of [
    { preferences: portal.preferences }, { guest: true }, { ios: true }, { native: true },
    { onboarding: true }, { ios: true, installed: true, enabled: true },
    { ios: true, installed: true, ready: false }, { permission: 'denied' },
    { preferences: new Map([['bb_notif_system_enabled', 'false']]) }
  ]) {
    const next = launch(options);
    await next.window.maybeOfferNotificationSetup();
    assert.equal(next.dialog(), undefined);
    assert.deepEqual(next.gestures, []);
  }
});

test('an answer in the browser also suppresses the installed prompt when storage is shared', async () => {
  const portal = launch();
  const firstOffer = portal.window.maybeOfferNotificationSetup();
  portal.click('#portal-modal-cancel');

  const app = launch({ installed: true, preferences: portal.preferences });
  const reopen = app.window.maybeOfferNotificationSetup();
  assert.equal(app.dialog(), undefined, 'Not now is remembered before the close animation finishes');
  await firstOffer;
  await reopen;
  assert.deepEqual(app.gestures, []);
});

test('answers from earlier browser and installed versions suppress the background prompt', async () => {
  for (const key of ['bb_notif_setup_offered_browser', 'bb_notif_setup_offered_installed',
    'bb_notif_setup_offered_browser_background', 'bb_notif_setup_offered_installed_background']) {
    const portal = launch({ backgroundPush: true, permission: 'granted', preferences: new Map([[key, 'true']]) });
    const offer = portal.window.maybeOfferNotificationSetup();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(portal.dialog(), undefined, key + ' must suppress the prompt');
    await offer;
    assert.deepEqual(portal.gestures, []);
  }
});

test('Enable alerts is remembered before background setup completes, even if setup fails', async () => {
  let failSetup;
  const options = { backgroundPush: true, permission: 'granted' };
  const portal = launch({
    ...options,
    enable: () => new Promise((resolve, reject) => { failSetup = reject; })
  });
  const offer = portal.window.maybeOfferNotificationSetup();
  await new Promise(resolve => setImmediate(resolve));
  portal.click('#portal-modal-ok');
  assert.deepEqual(portal.gestures, [['web-push', true]]);
  const reloaded = launch({ ...options, preferences: portal.preferences });
  const pendingOffer = reloaded.window.maybeOfferNotificationSetup();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reloaded.dialog(), undefined);
  await pendingOffer;

  failSetup(new Error('Subscription unavailable'));
  await offer;
  const reopened = launch({ ...options, preferences: portal.preferences });
  await reopened.window.maybeOfferNotificationSetup();
  assert.equal(reopened.dialog(), undefined);
  assert.equal(await reopened.window.requestNotificationPermission({ userGesture: true }), 'granted');
  assert.deepEqual(reopened.gestures, [['web-push', false]], 'The Settings action can still enable alerts');
});
