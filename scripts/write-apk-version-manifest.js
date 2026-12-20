#!/usr/bin/env node
/**
 * Writes app-version.json alongside app-release.apk and portal-web-bundle.zip
 * so installed Android apps can update portal bundles in-app without Play Protect flags.
 */
const fs = require('node:fs');
const path = require('node:path');

// 1.0.138 is the first signed APK with the native Back and exit confirmation fix.
// 1.0.156 was the last published APK without the Android Google credential picker.
const DEFAULT_MIN_NATIVE_VERSION_CODE = 1157;

function buildApkVersionManifest(opts) {
  const versionCode = Number(opts.versionCode);
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    throw new Error('Invalid PORTAL_APK_VERSION_CODE: ' + opts.versionCode);
  }
  const minNativeVersionCode = Number(
    opts.minNativeVersionCode !== undefined
      ? opts.minNativeVersionCode
      : Math.min(DEFAULT_MIN_NATIVE_VERSION_CODE, versionCode)
  );
  if (!Number.isInteger(minNativeVersionCode) || minNativeVersionCode < 1 || minNativeVersionCode > versionCode) {
    throw new Error('Invalid minNativeVersionCode: ' + opts.minNativeVersionCode);
  }
  const versionName = String(opts.versionName || '1.0').trim() || '1.0';
  const portalVersion = String(opts.portalVersion || '').trim();
  const commitSha = String(opts.commitSha || '').trim().slice(0, 12);
  const sha256 = String(opts.sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('Invalid APK SHA-256 digest: ' + opts.sha256);
  }
  const sizeBytes = Number(opts.sizeBytes);
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new Error('Invalid APK byte size: ' + opts.sizeBytes);
  }
  const bundleSha256 = String(opts.bundleSha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(bundleSha256)) {
    throw new Error('Invalid web bundle SHA-256 digest: ' + opts.bundleSha256);
  }
  const bundleSizeBytes = Number(opts.bundleSizeBytes);
  if (!Number.isFinite(bundleSizeBytes) || bundleSizeBytes <= 0) {
    throw new Error('Invalid web bundle byte size: ' + opts.bundleSizeBytes);
  }
  const tagName = String(opts.tagName || 'v1.0.0').trim() || 'v1.0.0';
  const repoSlug =
    String(opts.repoSlug || '1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-').trim() ||
    '1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-';

  const baseReleaseUrl = `https://github.com/${repoSlug}/releases/download/${encodeURIComponent(tagName)}`;
  const apkUrl =
    opts.apkUrl && /^https:\/\//i.test(String(opts.apkUrl))
      ? String(opts.apkUrl).trim()
      : `${baseReleaseUrl}/app-release.apk`;
  const bundleUrl =
    opts.bundleUrl && /^https:\/\//i.test(String(opts.bundleUrl))
      ? String(opts.bundleUrl).trim()
      : `${baseReleaseUrl}/portal-web-bundle.zip`;

  return {
    versionCode,
    minNativeVersionCode,
    minSupportedVersionCode: minNativeVersionCode,
    versionName,
    portalVersion,
    commitSha,
    tagName,
    apkUrl,
    sha256,
    sizeBytes,
    bundleUrl,
    bundleSha256,
    bundleSizeBytes,
    mandatory: true,
    publishedAt: opts.publishedAt || new Date().toISOString()
  };
}

if (require.main === module) {
  const apkDir = path.resolve(process.argv[2] || 'mobile/android/app/build/outputs/apk/release');
  const apkPath = path.join(apkDir, 'app-release.apk');
  const shaPath = path.join(apkDir, 'app-release.apk.sha256');
  const bundlePath = path.join(apkDir, 'portal-web-bundle.zip');
  const bundleShaPath = path.join(apkDir, 'portal-web-bundle.zip.sha256');
  const outPath = path.join(apkDir, 'app-version.json');

  const shaRaw = fs.readFileSync(shaPath, 'utf8').trim();
  const shaMatch = shaRaw.match(/^([a-fA-F0-9]{64})\b/);
  if (!shaMatch) {
    throw new Error('Could not parse APK SHA-256 from ' + shaPath);
  }
  const bundleShaRaw = fs.readFileSync(bundleShaPath, 'utf8').trim();
  const bundleShaMatch = bundleShaRaw.match(/^([a-fA-F0-9]{64})\b/);
  if (!bundleShaMatch) {
    throw new Error('Could not parse web bundle SHA-256 from ' + bundleShaPath);
  }

  const apkStats = fs.statSync(apkPath);
  const bundleStats = fs.statSync(bundlePath);

  const manifest = buildApkVersionManifest({
    versionCode: process.env.PORTAL_APK_VERSION_CODE || '1',
    minNativeVersionCode: process.env.PORTAL_MIN_NATIVE_VERSION_CODE || undefined,
    versionName: process.env.PORTAL_APK_VERSION_NAME || '1.0',
    portalVersion: process.env.PORTAL_WEB_VERSION || '',
    commitSha: process.env.GITHUB_SHA || '',
    tagName: process.env.PORTAL_RELEASE_TAG || 'v1.0.0',
    repoSlug: process.env.GITHUB_REPOSITORY || '',
    sha256: shaMatch[1],
    sizeBytes: apkStats.size,
    bundleSha256: bundleShaMatch[1],
    bundleSizeBytes: bundleStats.size
  });

  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log('Generated app-version.json:', JSON.stringify(manifest));
}

module.exports = { buildApkVersionManifest, DEFAULT_MIN_NATIVE_VERSION_CODE };
