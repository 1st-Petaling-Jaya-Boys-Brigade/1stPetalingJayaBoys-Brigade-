const assert = require('node:assert/strict');
const privateRecordFixture = require('./private-record-browser-fixture.cjs');

// Forward a debug emulator's portal WebView to loopback before running this script.
async function main() {
  const port = Number(process.argv[2]);
  assert.ok(Number.isInteger(port) && port > 1024 && port < 65536, 'Supply the local WebView debugging port');
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const target = targets.find(item => item.type === 'page' && new URL(item.url).origin === 'https://localhost');
  assert.ok(target, 'The local Android portal WebView must be open');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for the WebView fixture')), 12000);
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('WebView debugging connection failed')); });
      socket.addEventListener('open', () => socket.send(JSON.stringify({
        id: 1, method: 'Runtime.evaluate', params: {
          expression: 'Capacitor.getPlatform() === "android" ? (' + privateRecordFixture.toString() + ')() : null',
          awaitPromise: true, returnByValue: true
        }
      })));
      socket.addEventListener('message', event => {
        const message = JSON.parse(event.data);
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.error || message.result.exceptionDetails) reject(new Error(JSON.stringify(message.error || message.result.exceptionDetails)));
        else resolve(message.result.result.value);
      });
    });
    assert.deepEqual(result, {
      ownerSawForm: true, ownerSawOrder: true, ownerSawAnswer: true, ownerSawAttachment: true,
      otherSawNothing: true, adminReceivedRecords: true, scopesIsolated: true
    });
    console.log('Android WebView private record refresh passed for synthetic member and admin sessions.');
  } finally {
    socket.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
