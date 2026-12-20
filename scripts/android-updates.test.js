const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { buildApkVersionManifest } = require('./write-apk-version-manifest.js');

const source = readFileSync(join(__dirname, '../js/core/install.js'), 'utf8');
const apkUrl = 'https://github.com/1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/releases/download/v1.0.0/app-release.apk';

function updater(nativeCode, bundleCode, records = new Map()) {
  const downloads = [];
  const localStorage = {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key)
  };
  const window = {
    PortalUpdate: {
      getInstalledAppInfo: () => JSON.stringify({
        nativeVersionCode: nativeCode, nativeVersionName: '1.0.' + (nativeCode - 1000),
        versionCode: bundleCode, versionName: '1.0.' + (bundleCode - 1000)
      }),
      checkForUpdate: () => {},
      openExternalDownloadUrl: url => downloads.push(url)
    }
  };
  runInNewContext(source, { window, localStorage, URL });
  return { window, downloads, records };
}

function apkRequirement(bundleCode) {
  return {
    ok: true,
    available: true,
    updateKind: 'native-store',
    nativeVersionCode: 1137,
    installedVersionCode: bundleCode,
    remoteVersionCode: 1139,
    remoteVersionName: '1.0.139',
    minNativeVersionCode: 1138,
    apkUrl
  };
}

test('the APK update still opens when the web bundle is at or ahead of the available APK', () => {
  for (const bundleCode of [1139, 1140]) {
    const { window, downloads } = updater(1137, bundleCode);
    const result = window.handleNativeAppUpdateCheckResult(apkRequirement(bundleCode));
    assert.equal(result.updateKind, 'native-store');
    assert.equal(result.installedVersionName, '1.0.137');
    assert.equal(result.installedVersionCode, 1137);
    assert.equal(window.isMandatoryUpdateBlocking(), true);
    window.triggerActivePortalUpdate();
    assert.deepEqual(downloads, [apkUrl]);
  }
});

test('a cached APK requirement survives offline until the installed binary meets the minimum', async () => {
  const original = updater(1137, 1139);
  original.window.handleNativeAppUpdateCheckResult(apkRequirement(1139));

  const offline = updater(1137, 1139, original.records).window;
  await offline.checkForPortalUpdates({ force: true });
  assert.equal(offline.isMandatoryUpdateBlocking(), true);
  assert.equal(offline.handleNativeAppUpdateCheckResult({ ok: false }).installedVersionCode, 1137);

  const upgraded = updater(1138, 1138, original.records).window;
  await upgraded.checkForPortalUpdates({ force: true });
  assert.equal(upgraded.isMandatoryUpdateBlocking(), false);
  assert.equal(original.records.size, 0);
});

test('an APK that already supports Back can still receive web-only updates', () => {
  const { window } = updater(1138, 1138);
  const result = window.handleNativeAppUpdateCheckResult({
    ...apkRequirement(1138),
    nativeVersionCode: 1138,
    updateKind: 'ota-bundle'
  });
  assert.equal(result.updateKind, 'ota-bundle');
});

test('the release manifest requires native Google sign-in support and never exceeds its own version', () => {
  const digest = 'a'.repeat(64);
  const inputs = { sha256: digest, bundleSha256: digest, sizeBytes: 100, bundleSizeBytes: 50 };
  const manifest = buildApkVersionManifest({ ...inputs, versionCode: 1158 });
  assert.equal(manifest.minNativeVersionCode, 1157);
  assert.equal(manifest.minSupportedVersionCode, 1157);
  assert.equal(buildApkVersionManifest({ ...inputs, versionCode: 1137 }).minNativeVersionCode, 1137);
  assert.throws(() => buildApkVersionManifest({ ...inputs, versionCode: 1139, minNativeVersionCode: 1140 }),
    /Invalid minNativeVersionCode/);
});
