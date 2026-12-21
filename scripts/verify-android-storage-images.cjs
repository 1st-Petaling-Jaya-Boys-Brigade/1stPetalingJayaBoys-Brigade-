const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const verifyStorageImages = require('./storage-image-browser-fixture.cjs');
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', timeout: 15000 }).trim();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const app = 'org.firstpjbb.portal';
  adb('shell', 'am', 'start', '-W', '-n', app + '/.MainActivity');
  const pid = adb('shell', 'pidof', app).split(/\s+/)[0];
  assert.match(pid, /^\d+$/);
  const port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid);
  let socket;
  try {
    let target;
    for (let attempt = 0; attempt < 60 && !target; attempt++) {
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(1000) });
        target = (await response.json()).find(page => page.type === 'page' && page.url.startsWith('https://localhost'));
      } catch (_) {}
      if (!target) await delay(500);
    }
    assert.ok(target, 'The installed portal must expose its Capacitor WebView');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const pending = new Map();
    let handleRequest;
    let id = 0;
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Fetch.requestPaused') {
        handleRequest?.(message.params);
        return;
      }
      const callback = pending.get(message.id);
      if (callback) callback(message);
    });
    function send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const requestId = ++id;
        const timer = setTimeout(() => {
          pending.delete(requestId);
          reject(new Error(method + ' timed out'));
        }, 20000);
        pending.set(requestId, response => {
          clearTimeout(timer);
          pending.delete(requestId);
          if (response.error) reject(new Error(response.error.message));
          else resolve(response.result);
        });
        socket.send(JSON.stringify({ id: requestId, method, params }));
      });
    }
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      const response = await send('Runtime.evaluate', {
        expression: "typeof filterGallery === 'function' && typeof loadAnnouncementImage === 'function' && !!document.getElementById('gallery-grid')",
        returnByValue: true
      });
      ready = response.result?.value === true;
      if (!ready) await delay(500);
    }
    assert.ok(ready, 'The portal scripts must be loaded inside Android WebView');
    await verifyStorageImages(send, handler => { handleRequest = handler; });
    console.log('Android app WebView passed the shared Storage image fixture.');
  } finally {
    socket?.close();
    adb('forward', '--remove', 'tcp:' + port);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
