const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');

const source = readFileSync(resolve(__dirname, '../js/api/supabase.js'), 'utf8');

for (const platform of ['mobile web', 'Android']) {
  test(platform + ' signals carry no private data and trigger an authorized reload', () => {
    const messages = [];
    const socketFrames = [];
    const refreshes = [];
    let socket;
    const window = {
      loadMemberOrders(hint) { refreshes.push(hint); },
      Capacitor: platform === 'Android' ? { isNativePlatform: () => true, getPlatform: () => 'android' } : undefined
    };
    const context = { window, URL, console, setTimeout: () => 0, clearTimeout,
      SUPA_URL: 'https://fixture.supabase.co', SUPA_KEY: 'synthetic-key',
      BroadcastChannel: class { postMessage(message) { messages.push(message); } },
      WebSocket: class {
        static OPEN = 1;
        static CONNECTING = 0;
        constructor() { this.readyState = 1; socket = this; }
        send(value) { socketFrames.push(JSON.parse(value)); }
        close() {}
      } };
    runInNewContext(source, context);
    window.PortalRealtime.connect();
    const privateRecord = { order_number: 'BB-PRIVATE', ic: 'member-a', status: 'ready',
      items: { answers: { question: 'private answer', signature: 'private signature' } },
      receipt: 'https://example.test/private', attachments: ['secret.pdf'] };
    window.PortalRealtime.trigger('orders', 'update', privateRecord);
    window.PortalRealtime.trigger('forms', 'response', privateRecord);
    assert.deepEqual(messages.map(event => [event.entity, event.action, event.data]), [
      ['orders', 'update', null], ['forms', 'response', null]
    ]);
    assert.deepEqual(refreshes, [true, true]);
    const broadcasts = socketFrames.filter(frame => frame.event === 'broadcast').map(frame => frame.payload.payload);
    assert.deepEqual(broadcasts.map(event => [event.entity, event.action, event.data]), [
      ['orders', 'update', null], ['forms', 'response', null]
    ]);
    socket.onmessage({ data: JSON.stringify({ event: 'broadcast', payload: {
      event: 'PORTAL_REALTIME_CHANGE', payload: { entity: 'forms', action: 'response', data: privateRecord }
    } }) });
    assert.equal(messages.at(-1).data, null, 'Receiving a legacy event cannot forward the record to local tabs');
    assert.deepEqual(refreshes, [true, true, true]);
    window.PortalRealtime.disconnect();
  });
}
