/* global sessionGet, showPromptModal */

(function () {
  'use strict';

  if (typeof window === 'undefined') return;
  const signInKey = 'bb_web_push_signin';
  const deviceRecordKey = 'bb_web_push_device';
  const endpoint = window.SUPA_URL ? window.SUPA_URL + '/functions/v1/portal-web-push' : '';
  let registration;
  let applicationKey;
  let pendingKey;
  let portalSettings;
  let changeInProgress;
  let sessionVersion = 0;

  function isIOS() {
    return !window.Capacitor?.isNativePlatform?.() && (/iPhone|iPad|iPod/i.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
  }

  function isInstalled() {
    return isIOS() && (navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches);
  }

  function supportsBackgroundPush() {
    return !window.Capacitor?.isNativePlatform?.() && !window.AndroidFCM &&
      window.isSecureContext !== false && window.location?.protocol !== 'file:' &&
      'PushManager' in window && 'serviceWorker' in navigator && (!isIOS() || isInstalled());
  }

  function read(storage, key) {
    try { return JSON.parse(storage.getItem(key)); } catch (_) { return null; }
  }

  function member() {
    return typeof sessionGet === 'function' ? String(sessionGet('ic') || '') : '';
  }

  function email() {
    return typeof sessionGet === 'function' ? String(sessionGet('email') || '').trim().toLowerCase() : '';
  }

  function savedSignIn() {
    return read(sessionStorage, signInKey) || read(localStorage, signInKey);
  }

  function activeToken() {
    const signedIn = savedSignIn();
    return signedIn?.email === email() && (!signedIn.memberIc || signedIn.memberIc === member()) &&
      Date.parse(signedIn.expiresAt) > Date.now() ? signedIn.token : '';
  }

  function getVerifiedMemberToken() {
    return member() && savedSignIn()?.memberIc === member() ? activeToken() : '';
  }

  async function request(action, values = {}, timeout = 8000) {
    if (!endpoint) throw new Error('Push service is unavailable.');
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...values, action }),
      credentials: 'omit',
      keepalive: action !== 'session' && !action.startsWith('task_'),
      signal: AbortSignal.timeout(timeout)
    });
    if (!response.ok) {
      const error = new Error('The push service could not complete this request.');
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  function saveSession(memberEmail, session, remember) {
    var cleanEmail = String(memberEmail || '').trim().toLowerCase();
    if (!cleanEmail || !session || typeof session.token !== 'string' || !session.token) return '';
    sessionStorage.removeItem(signInKey);
    localStorage.removeItem(signInKey);
    try {
      (remember !== false ? localStorage : sessionStorage).setItem(signInKey, JSON.stringify({
        token: session.token,
        expiresAt: session.expiresAt,
        email: cleanEmail,
        memberIc: session.memberIc
      }));
    } catch (_) {}
    return session.token;
  }

  async function authorize(memberEmail, password, remember, timeout = 3500, memberId) {
    if (!memberEmail || !password) return '';
    const version = sessionVersion;
    const result = await request('session', { email: memberEmail, password, remember, member: memberId }, timeout);
    if (version !== sessionVersion) return '';
    return saveSession(memberEmail, result, remember);
  }

  async function badgeTracker(target, progress, revision) {
    const token = activeToken();
    const actor = member();
    if (!token || !actor) {
      const error = new Error('Sign in again to view badges.');
      error.status = 401;
      throw error;
    }
    const client = window.getSupaClient?.() || window.supa;
    return client.rpc('rpc_badge_tracker', {
      p_token: token, p_actor: actor, p_target: target, p_progress: progress, p_revision: revision
    }, { maxRetries: 0 });
  }

  async function updateMemberProfile(memberId, updates) {
    const token = activeToken();
    if (!token || !memberId || memberId !== member()) {
      const error = new Error('Sign in again to update your profile.');
      error.status = 401;
      throw error;
    }
    const client = window.getSupaClient?.() || window.supa;
    if (typeof client?.rpc !== 'function') throw new Error('Member service unavailable.');
    const saved = await client.rpc('rpc_update_member_profile', {
      p_token: token, p_member_id: memberId, p_updates: updates
    });
    if (saved !== true) throw new Error('Profile update was not confirmed.');
  }

  function readPortalSettings() {
    if (!portalSettings) {
      portalSettings = fetch(endpoint, { credentials: 'omit', signal: AbortSignal.timeout(8000) })
        .then(response => {
          if (!response.ok) throw new Error('Portal service is unavailable.');
          return response.json();
        }).catch(error => {
          portalSettings = null;
          throw error;
        });
    }
    return portalSettings;
  }

  function prepare() {
    if (!pendingKey && endpoint && supportsBackgroundPush()) {
      pendingKey = Promise.all([
        navigator.serviceWorker.ready,
        readPortalSettings()
      ]).then(([ready, settings]) => {
        const key = settings.applicationServerKey;
        if (typeof key !== 'string' || !/^[\w-]{87}$/.test(key)) throw new Error('Invalid application server key.');
        applicationKey = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='), char => char.charCodeAt(0));
        registration = ready;
        return true;
      }).catch(() => {
        pendingKey = null;
        portalSettings = null;
        return false;
      });
    }
    return pendingKey;
  }

  function readyForSetup() {
    if (!supportsBackgroundPush() || !window.Notification || window.Notification.permission === 'denied') return false;
    return prepare() || false;
  }

  function isEnabled() {
    const device = read(localStorage, deviceRecordKey);
    return Boolean(supportsBackgroundPush() && member() && device?.member === member() && window.Notification?.permission === 'granted');
  }

  async function subscribe() {
    if (isIOS() && !isInstalled()) throw new Error('Open the portal from its Home Screen icon to enable notifications.');
    if (!supportsBackgroundPush() || !window.Notification) {
      throw new Error(isIOS() ? 'Home Screen notifications require iOS or iPadOS 16.4 or newer.' : 'Background notifications are unavailable in this browser.');
    }
    if (!member() || !email()) throw new Error('Sign in to the portal to enable notifications.');
    if (window.Notification.permission === 'denied') throw new Error('Allow portal notifications in your device or browser settings.');
    if (!registration || !applicationKey) {
      prepare();
      throw new Error('Notifications are getting ready. Try again in a moment.');
    }

    const currentMember = member();
    const currentEmail = email();
    const version = sessionVersion;
    // Call subscribe during the actual button gesture, before waiting for sign-in or any network response.
    let subscription;
    try {
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationKey });
    } catch (error) {
      if (error.name === 'NotAllowedError') throw new Error('Allow portal notifications in your device or browser settings, then try again.');
      throw new Error('This device could not subscribe to background notifications. Try again from Settings.');
    }
    if (version !== sessionVersion || currentMember !== member()) {
      await subscription.unsubscribe();
      throw new Error('Sign in again to enable notifications.');
    }

    const previous = read(localStorage, deviceRecordKey);
    const deviceKey = previous?.endpoint === subscription.endpoint ? previous.deviceKey :
      Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
    let token = activeToken();
    try {
      if (!token && typeof showPromptModal === 'function') {
        const password = await showPromptModal('Confirm your portal password', 'Password', '', {
          password: true,
          subtitle: 'Verify your member account to receive notifications on this device.',
          confirmText: 'Enable notifications'
        });
        if (!password) throw new Error('Notification setup cancelled.');
        if (version !== sessionVersion || currentMember !== member()) throw new Error('Sign in again to enable notifications.');
        token = await authorize(currentEmail, password, sessionGet('remember') !== false, 8000, currentMember);
      }
      if (!token || version !== sessionVersion || currentMember !== member()) throw new Error('Sign in again to enable notifications.');
      await request('register', { token, member: currentMember, deviceKey, subscription: subscription.toJSON() });
      if (version !== sessionVersion || currentMember !== member()) {
        await request('unregister', { endpoint: subscription.endpoint, deviceKey });
        throw new Error('Sign in again to enable notifications.');
      }
      localStorage.setItem(deviceRecordKey, JSON.stringify({ endpoint: subscription.endpoint, deviceKey, member: currentMember }));
      localStorage.setItem('bb_notif_system_enabled', 'true');
    } catch (error) {
      if (previous?.endpoint !== subscription.endpoint) await subscription.unsubscribe().catch(() => {});
      if (error.status === 401 || error.status === 403) throw new Error('Your notification sign-in could not be verified. Check your password and try again.');
      throw error;
    }
  }

  function enable() {
    if (!changeInProgress) changeInProgress = subscribe().finally(() => { changeInProgress = null; });
    return changeInProgress;
  }

  async function disable(keepPreference) {
    const version = ++sessionVersion;
    const device = read(localStorage, deviceRecordKey);
    localStorage.removeItem(deviceRecordKey);
    if (!keepPreference && (device || supportsBackgroundPush())) localStorage.setItem('bb_notif_system_enabled', 'false');
    if (!device) return;
    const remove = request('unregister', { endpoint: device.endpoint, deviceKey: device.deviceKey });
    const unsubscribe = (async () => {
      const worker = registration || await navigator.serviceWorker.getRegistration();
      if (!worker) throw new Error('No portal service worker registration.');
      const subscription = await worker.pushManager.getSubscription();
      if (subscription) await subscription.unsubscribe();
    })();
    const results = await Promise.allSettled([remove, unsubscribe]);
    if (results.every(result => result.status === 'rejected')) {
      if (version === sessionVersion && device.member === member() && !read(localStorage, deviceRecordKey)) {
        localStorage.setItem(deviceRecordKey, JSON.stringify(device));
        localStorage.setItem('bb_notif_system_enabled', 'true');
      }
      throw new Error('Could not disable device notifications. Try again when connected.');
    }
  }

  async function signOut() {
    const token = savedSignIn()?.token;
    sessionStorage.removeItem(signInKey);
    localStorage.removeItem(signInKey);
    return Promise.allSettled([disable(true), token && request('signout', { token })]);
  }

  async function test() {
    if (!isEnabled() || !activeToken()) await enable();
    const device = read(localStorage, deviceRecordKey);
    await request('test', { endpoint: device?.endpoint, deviceKey: device?.deviceKey, member: member(), token: activeToken() });
  }

  async function notify(category, topics, target, meta) {
    const memberId = member();
    const memberEmail = email();
    if (!memberId || !memberEmail || (!topics.length && !meta?.recipientKeys?.length)) return false;
    const token = activeToken();
    if (!token) {
      meta?.onSignInRequired?.();
      return false;
    }
    const payload = { token, member: memberId, category, topics, target };
    if (meta && typeof meta === 'object') {
      if (typeof meta.title === 'string' && meta.title) payload.title = meta.title.slice(0, 80);
      if (typeof meta.body === 'string' && meta.body) payload.body = meta.body.slice(0, 160);
      if (typeof meta.tab === 'string' && meta.tab) payload.tab = meta.tab.slice(0, 32);
      if (typeof meta.eventId === 'string') payload.eventId = meta.eventId.slice(0, 100);
      if (['task_comment', 'mention', 'announcement', 'forum_reply'].includes(category) && Array.isArray(meta.recipientKeys)) {
        payload.recipientKeys = meta.recipientKeys.slice(0, 100).filter(value => typeof value === 'string' && value.length <= 254);
      }
      if (category === 'task_comment' && typeof meta.commentVersion === 'string') {
        payload.commentVersion = meta.commentVersion.slice(0, 30);
      }
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await request('notify', payload, 25000);
        return Boolean(result && ((result.sent || 0) > 0 || (result.fcmSent || 0) > 0));
      } catch (error) {
        if (error.status === 401 && memberId === member() && memberEmail === email() &&
            savedSignIn()?.token === token) {
          for (const storage of [sessionStorage, localStorage]) {
            if (read(storage, signInKey)?.token === token) storage.removeItem(signInKey);
          }
          meta?.onSignInRequired?.();
          return false;
        }
        const retryable = !error.status || error.status >= 500;
        if (!retryable || attempt === 1) return false;
        await new Promise(resolve => setTimeout(resolve, 600));
      }
    }
    return false;
  }

  async function uploadPaymentProof(order, memberId, proof) {
    const checkoutMember = () => member() || email();
    let token = activeToken();
    if (!token && typeof showPromptModal === 'function') {
      const password = await showPromptModal('Confirm your portal password', 'Password', '', {
        password: true,
        subtitle: 'Verify your account to submit your proof of payment.',
        confirmText: 'Continue'
      });
      if (password && checkoutMember() === memberId) {
        token = await authorize(email(), password, false, 8000, member());
      }
    }
    if (!token || checkoutMember() !== memberId) throw new Error('Portal verification is required.');
    const pdf = proof.type === 'application/pdf';
    const form = new FormData();
    form.set('token', token);
    form.set('member', memberId);
    form.set('order', order);
    form.set('proof', proof, pdf ? 'payment.pdf' : 'payment.jpg');
    const response = await fetch(endpoint, {
      method: 'POST',
      body: form,
      credentials: 'omit',
      signal: AbortSignal.timeout(pdf ? 120000 : 20000)
    });
    if (!response.ok) {
      if (response.status === 401) {
        sessionStorage.removeItem(signInKey);
        localStorage.removeItem(signInKey);
      }
      const error = new Error('Proof of payment could not be uploaded.');
      error.status = response.status;
      throw error;
    }
  }


  async function formSignatureToken() {
    const existing = activeToken();
    if (existing) return existing;
    const account = email();
    if (!account || typeof showPromptModal !== 'function') return '';
    const password = await showPromptModal('Confirm your portal password', 'Password', '', {
      password: true,
      subtitle: 'Verify your account to access this form signature.',
      confirmText: 'Continue'
    });
    return password && email() === account ? authorize(account, password, false, 8000, member()) : '';
  }

  async function uploadFormSignature(order, formId, index, pngDataUrl) {
    const memberId = member() || email();
    const token = await formSignatureToken();
    if (!token || (member() || email()) !== memberId) throw new Error('Portal verification is required.');
    const encoded = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(pngDataUrl);
    if (!encoded || pngDataUrl.length > 500000) throw new Error('Invalid form signature.');
    const png = new Blob([Uint8Array.from(atob(encoded[1]), character => character.charCodeAt(0))], { type: 'image/png' });
    const form = new FormData();
    form.set('action', 'form_signature_upload');
    form.set('token', token);
    form.set('member', memberId);
    form.set('order', order);
    form.set('formId', formId);
    form.set('index', String(index));
    form.set('proof', png, 'signature.png');
    const result = await fetch(endpoint, {
      method: 'POST', body: form, credentials: 'omit', signal: AbortSignal.timeout(20000)
    });
    if (!result.ok) {
      if (result.status === 401 && savedSignIn()?.token === token) {
        for (const storage of [sessionStorage, localStorage]) {
          if (read(storage, signInKey)?.token === token) storage.removeItem(signInKey);
        }
      }
      throw new Error('The signature could not be stored.');
    }
    const data = await result.json();
    if (data.reference !== 'form-signature:' + order + '/' + index + '.png') throw new Error('Signature upload was not confirmed.');
    return data.reference;
  }

  async function viewFormSignature(order, reference, adminToken) {
    if (adminToken) return request('form_signature_view_admin', { order, reference, token: adminToken });
    const memberId = member() || email();
    const token = await formSignatureToken();
    if (!token || (member() || email()) !== memberId) throw new Error('Portal verification is required.');
    return request('form_signature_view', { order, reference, member: memberId, token });
  }

  function viewPaymentProof(order, adminToken) {
    return request('payment_proof_view', { order, token: adminToken });
  }

  function deleteUniformOrder(order, memberId, adminToken) {
    return request('uniform_order_delete', { order, member: memberId, token: adminToken });
  }

  async function taskRequest(action, values) {
    const token = activeToken();
    const memberId = member();
    if (!token || !memberId) {
      const error = new Error('Sign in again to access Tasks.');
      error.status = 401;
      throw error;
    }
    return request(action, { ...values, member: memberId, token });
  }

  async function taskBriefsAvailable() {
    if (!endpoint) return false;
    return readPortalSettings().then(settings => settings.taskBriefsEnabled === true).catch(() => null);
  }

  async function parentTaskWritesAvailable() {
    if (!endpoint) return false;
    return readPortalSettings().then(settings => settings.taskParentWritesEnabled === true).catch(() => null);
  }

  window.PortalWebPush = { isIOS, supportsBackgroundPush, isEnabled, readyForSetup, authorize, saveSession, getVerifiedMemberToken, enable, disable, signOut, test, notify, uploadPaymentProof, viewPaymentProof, deleteUniformOrder, uploadFormSignature, viewFormSignature, taskRequest, taskBriefsAvailable, parentTaskWritesAvailable, updateMemberProfile, badgeTracker };
  prepare();
})();
