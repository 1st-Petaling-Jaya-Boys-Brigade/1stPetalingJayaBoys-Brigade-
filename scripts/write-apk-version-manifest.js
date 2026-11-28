#!/usr/bin/env node
/**
 * Writes app-version.json alongside app-release.apk so installed Android APKs
 * can detect newer CI builds and verify SHA-256 integrity before updating.
 */
const fs = require('node:fs');
const path = require('node:path');

function buildApkVersionManifest(opts) {
  const versionCode = Number(opts.versionCode);
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    throw new Error('Invalid PORTAL_APK_VERSION_CODE: ' + opts.versionCode);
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
  const tagName = String(opts.tagName || 'v1.0.0').trim() || 'v1.0.0';
  const repoSlug =
    String(opts.repoSlug || '1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-').trim() ||
    '1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-';

  const apkUrl =
    opts.apkUrl && /^https:\/\//i.test(String(opts.apkUrl))
      ? String(opts.apkUrl).trim()
      : `https://github.com/${repoSlug}/releases/download/${encodeURIComponent(tagName)}/app-release.apk`;

  return {
    versionCode,
    minSupportedVersionCode: versionCode,
    versionName,
    portalVersion,
    commitSha,
    tagName,
    apkUrl,
    sha256,
    sizeBytes,
    mandatory: true,
    publishedAt: opts.publishedAt || new Date().toISOString()
  };
}

if (require.main === module) {
  const apkDir = path.resolve(process.argv[2] || 'mobile/android/app/build/outputs/apk/release');
  const apkPath = path.join(apkDir, 'app-release.apk');
  const shaPath = path.join(apkDir, 'app-release.apk.sha256');
  const outPath = path.join(apkDir, 'app-version.json');

  const shaRaw = fs.readFileSync(shaPath, 'utf8').trim();
  const shaMatch = shaRaw.match(/^([a-fA-F0-9]{64})\b/);
  if (!shaMatch) {
    throw new Error('Could not parse SHA-256 from ' + shaPath);
  }
  const stats = fs.statSync(apkPath);

  const manifest = buildApkVersionManifest({
    versionCode: process.env.PORTAL_APK_VERSION_CODE || '1',
    versionName: process.env.PORTAL_APK_VERSION_NAME || '1.0',
    portalVersion: process.env.PORTAL_WEB_VERSION || '',
    commitSha: process.env.GITHUB_SHA || '',
    tagName: process.env.PORTAL_RELEASE_TAG || 'v1.0.0',
    repoSlug: process.env.GITHUB_REPOSITORY || '',
    sha256: shaMatch[1],
    sizeBytes: stats.size
  });

  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log('Generated app-version.json:', JSON.stringify(manifest));
}

module.exports = { buildApkVersionManifest };
