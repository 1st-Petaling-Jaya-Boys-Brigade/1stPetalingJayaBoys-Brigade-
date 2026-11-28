(function() {
  'use strict';

  var UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
  var UPDATE_DEBOUNCE_MS = 20 * 1000;
  var WEB_RELOAD_GUARD_MS = 12 * 1000;
  var REQUIRED_NATIVE_UPDATE_KEY = 'bb_required_app_update_v1';
  var WEB_RELOAD_ATTEMPT_KEY = 'bb_pwa_update_attempt_v1';
  var RELEASE_DOWNLOAD_PREFIX =
    'https://github.com/1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/releases/download/';

  var _lastAutoCheckAt = 0;
  var _pendingUpdateCheckPromise = null;
  var _activeUpdateState = null;
  var _isReloadingWebUpdate = false;
  var _manualCheckPending = false;

  function httpsUrl(value) {
    try {
      var url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch (_) {
      return '';
    }
  }

  function isTrustedApkDownloadUrl(value) {
    var clean = httpsUrl(value);
    return Boolean(clean && clean.indexOf(RELEASE_DOWNLOAD_PREFIX) === 0);
  }

  function isNativeAndroidUpdater() {
    if (typeof window === 'undefined') return false;
    return Boolean(
      (window.PortalUpdate && typeof window.PortalUpdate.checkForUpdate === 'function') ||
        (window.Capacitor &&
          typeof window.Capacitor.isNativePlatform === 'function' &&
          window.Capacitor.isNativePlatform())
    );
  }

  function isStandalonePwa() {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    return Boolean(
      navigator.standalone === true ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    );
  }

  function getCurrentPortalAppVersion() {
    if (typeof window !== 'undefined' && window.PORTAL_APP_VERSION) {
      return String(window.PORTAL_APP_VERSION).trim();
    }
    if (typeof PORTAL_APP_VERSION !== 'undefined' && PORTAL_APP_VERSION) {
      return String(PORTAL_APP_VERSION).trim();
    }
    return '';
  }

  function getInstalledPortalVersionInfo() {
    var webVersion = getCurrentPortalAppVersion();
    if (
      typeof window !== 'undefined' &&
      window.PortalUpdate &&
      typeof window.PortalUpdate.getInstalledAppInfo === 'function'
    ) {
      try {
        var parsed = JSON.parse(window.PortalUpdate.getInstalledAppInfo() || '{}');
        return {
          platform: 'android-apk',
          versionCode: Number(parsed.versionCode) || 1,
          versionName: String(parsed.versionName || '1.0'),
          portalVersion: webVersion,
          canInstallPackages: Boolean(parsed.canInstallPackages)
        };
      } catch (_) {}
    }
    if (
      typeof window !== 'undefined' &&
      window.Capacitor &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform()
    ) {
      var envCode = Number(window.__ENV__ && window.__ENV__.VITE_PORTAL_APK_VERSION_CODE) || 1;
      var envName = String((window.__ENV__ && window.__ENV__.VITE_PORTAL_APK_VERSION_NAME) || '1.0');
      return {
        platform: 'android-apk',
        versionCode: envCode,
        versionName: envName,
        portalVersion: webVersion,
        canInstallPackages: false
      };
    }
    return {
      platform: isStandalonePwa() ? 'pwa' : 'web',
      versionCode: 0,
      versionName: webVersion || 'latest',
      portalVersion: webVersion,
      canInstallPackages: false
    };
  }

  function extractSwCacheVersion(swSource) {
    if (typeof swSource !== 'string' || !swSource) return '';
    var m = swSource.match(/const\s+CACHE_VERSION\s*=\s*['"]([a-zA-Z0-9._-]+)['"]/);
    return m ? String(m[1]).trim() : '';
  }

  function formatBytes(bytes) {
    var num = Number(bytes);
    if (!Number.isFinite(num) || num <= 0) return '';
    if (num < 1024 * 1024) return Math.max(1, Math.round(num / 1024)) + ' KB';
    return (num / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function readCachedNativeRequirement(installedCode) {
    if (typeof localStorage === 'undefined') return null;
    try {
      var raw = localStorage.getItem(REQUIRED_NATIVE_UPDATE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Number(parsed.remoteVersionCode)) {
        localStorage.removeItem(REQUIRED_NATIVE_UPDATE_KEY);
        return null;
      }
      if (Number(installedCode) >= Number(parsed.remoteVersionCode)) {
        localStorage.removeItem(REQUIRED_NATIVE_UPDATE_KEY);
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeCachedNativeRequirement(state) {
    if (typeof localStorage === 'undefined') return;
    try {
      if (!state || !state.available) {
        localStorage.removeItem(REQUIRED_NATIVE_UPDATE_KEY);
        return;
      }
      localStorage.setItem(
        REQUIRED_NATIVE_UPDATE_KEY,
        JSON.stringify({
          updateKind: String(state.updateKind || 'ota-bundle'),
          remoteVersionCode: Number(state.remoteVersionCode),
          remoteVersionName: String(state.remoteVersionName || ''),
          portalVersion: String(state.portalVersion || ''),
          commitSha: String(state.commitSha || ''),
          apkUrl: String(state.apkUrl || ''),
          bundleUrl: String(state.bundleUrl || ''),
          bundleSha256: String(state.bundleSha256 || ''),
          bundleSizeBytes: Number(state.bundleSizeBytes) || 0,
          sizeBytes: Number(state.sizeBytes) || 0,
          mandatory: state.mandatory !== false,
          publishedAt: String(state.publishedAt || '')
        })
      );
    } catch (_) {}
  }

  function wasRecentWebReloadAttempt(targetVersion) {
    if (typeof sessionStorage === 'undefined' || !targetVersion) return false;
    try {
      var raw = sessionStorage.getItem(WEB_RELOAD_ATTEMPT_KEY);
      if (!raw) return false;
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.ver !== targetVersion) return false;
      return Date.now() - Number(parsed.ts || 0) < WEB_RELOAD_GUARD_MS;
    } catch (_) {
      return false;
    }
  }

  function markWebReloadAttempt(targetVersion) {
    if (typeof sessionStorage === 'undefined' || !targetVersion) return;
    try {
      sessionStorage.setItem(
        WEB_RELOAD_ATTEMPT_KEY,
        JSON.stringify({ ver: targetVersion, ts: Date.now() })
      );
    } catch (_) {}
  }

  function isMandatoryUpdateBlocking() {
    return Boolean(_activeUpdateState && _activeUpdateState.available && _activeUpdateState.mandatory !== false);
  }

  function createUpdateDialogElement() {
    var dlg = document.createElement('dialog');
    dlg.className = 'portal-update-dialog';
    dlg.setAttribute('aria-labelledby', 'portal-update-dialog-title');

    var card = document.createElement('div');
    card.className = 'portal-update-card';

    var header = document.createElement('div');
    header.className = 'portal-update-header';

    var crest = document.createElement('img');
    crest.src = 'assets/logo.png';
    crest.alt = '';
    crest.width = 44;
    crest.height = 44;
    crest.className = 'portal-update-logo';

    var headingWrap = document.createElement('div');
    var title = document.createElement('h1');
    title.id = 'portal-update-dialog-title';
    title.className = 'portal-update-title';
    title.textContent = 'App Update Required';

    var subtitle = document.createElement('p');
    subtitle.className = 'portal-update-sub';
    subtitle.textContent = "1st Petaling Jaya Boys' Brigade Portal";

    headingWrap.appendChild(title);
    headingWrap.appendChild(subtitle);
    header.appendChild(crest);
    header.appendChild(headingWrap);

    var message = document.createElement('p');
    message.className = 'portal-update-desc';
    message.setAttribute('data-update-desc', '');

    var versionBox = document.createElement('div');
    versionBox.className = 'portal-update-versions';

    var curWrap = document.createElement('div');
    curWrap.className = 'portal-update-ver-col';
    var curLabel = document.createElement('span');
    curLabel.className = 'portal-update-ver-label';
    curLabel.textContent = 'Installed';
    var curVal = document.createElement('strong');
    curVal.className = 'portal-update-ver-value';
    curVal.setAttribute('data-update-installed', '');
    curWrap.appendChild(curLabel);
    curWrap.appendChild(curVal);

    var arrow = document.createElement('span');
    arrow.className = 'portal-update-ver-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '→';

    var newWrap = document.createElement('div');
    newWrap.className = 'portal-update-ver-col';
    var newLabel = document.createElement('span');
    newLabel.className = 'portal-update-ver-label';
    newLabel.textContent = 'Latest Required';
    var newVal = document.createElement('strong');
    newVal.className = 'portal-update-ver-value is-latest';
    newVal.setAttribute('data-update-latest', '');
    newWrap.appendChild(newLabel);
    newWrap.appendChild(newVal);

    versionBox.appendChild(curWrap);
    versionBox.appendChild(arrow);
    versionBox.appendChild(newWrap);

    var progressWrap = document.createElement('div');
    progressWrap.className = 'portal-update-progress-wrap';
    progressWrap.hidden = true;
    progressWrap.setAttribute('data-update-progress-wrap', '');

    var progressBar = document.createElement('progress');
    progressBar.className = 'portal-update-progress';
    progressBar.max = 100;
    progressBar.value = 0;
    progressBar.setAttribute('data-update-progress-bar', '');

    var statusText = document.createElement('div');
    statusText.className = 'portal-update-status';
    statusText.setAttribute('role', 'status');
    statusText.setAttribute('aria-live', 'polite');
    statusText.setAttribute('data-update-status', '');

    progressWrap.appendChild(progressBar);
    progressWrap.appendChild(statusText);

    var actions = document.createElement('div');
    actions.className = 'portal-update-actions';

    var primaryBtn = document.createElement('button');
    primaryBtn.type = 'button';
    primaryBtn.className = 'submit-btn gold portal-update-primary-btn';
    primaryBtn.setAttribute('data-update-primary', '');
    primaryBtn.setAttribute('data-no-debounce', '');
    primaryBtn.setAttribute('autofocus', '');
    primaryBtn.textContent = 'Update Now';

    var browserBtn = document.createElement('button');
    browserBtn.type = 'button';
    browserBtn.className = 'portal-btn portal-update-secondary-btn';
    browserBtn.setAttribute('data-update-browser-fallback', '');
    browserBtn.setAttribute('data-no-debounce', '');
    browserBtn.textContent = 'Download APK in Browser (Backup)';
    browserBtn.hidden = true;

    var retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'portal-btn portal-update-secondary-btn';
    retryBtn.setAttribute('data-update-retry', '');
    retryBtn.setAttribute('data-no-debounce', '');
    retryBtn.textContent = 'Re-check Version';

    actions.appendChild(primaryBtn);
    actions.appendChild(browserBtn);
    actions.appendChild(retryBtn);

    card.appendChild(header);
    card.appendChild(message);
    card.appendChild(versionBox);
    card.appendChild(progressWrap);
    card.appendChild(actions);
    dlg.appendChild(card);

    dlg.addEventListener('cancel', function(ev) {
      if (isMandatoryUpdateBlocking()) {
        ev.preventDefault();
        if (primaryBtn && !primaryBtn.disabled) {
          try { primaryBtn.focus(); } catch (_) {}
        }
      }
    });

    dlg.addEventListener('close', function() {
      var inBody =
        typeof document !== 'undefined' &&
        document.body &&
        (typeof document.body.contains === 'function' ? document.body.contains(dlg) : dlg.parentNode === document.body);
      if (isMandatoryUpdateBlocking() && inBody) {
        try {
          if (typeof dlg.showModal === 'function') dlg.showModal();
        } catch (_) {}
      }
    });

    primaryBtn.addEventListener('click', function() {
      triggerActivePortalUpdate();
    });

    browserBtn.addEventListener('click', function() {
      var apkUrl = (_activeUpdateState && _activeUpdateState.apkUrl) || (window.ANDROID_APK_URL || '');
      if (!isTrustedApkDownloadUrl(apkUrl)) return;
      if (
        typeof window !== 'undefined' &&
        window.PortalUpdate &&
        typeof window.PortalUpdate.openExternalDownloadUrl === 'function'
      ) {
        window.PortalUpdate.openExternalDownloadUrl(apkUrl);
      } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(apkUrl, '_blank', 'noopener,noreferrer');
      }
    });

    retryBtn.addEventListener('click', function() {
      checkForPortalUpdates({ manual: true, force: true });
    });

    document.body.appendChild(dlg);
    return dlg;
  }

  function renderUpdateDialogContents(dlg, state) {
    if (!dlg || !state) return;
    var descEl = dlg.querySelector('[data-update-desc]');
    var instEl = dlg.querySelector('[data-update-installed]');
    var latestEl = dlg.querySelector('[data-update-latest]');
    var primaryBtn = dlg.querySelector('[data-update-primary]');
    var browserBtn = dlg.querySelector('[data-update-browser-fallback]');
    var progressWrap = dlg.querySelector('[data-update-progress-wrap]');
    var statusEl = dlg.querySelector('[data-update-status]');

    var isNative = state.mode === 'native';
    var isNativeStoreFallback = isNative && state.updateKind === 'native-store';
    dlg.setAttribute('closedby', state.mandatory !== false ? 'none' : 'closerequest');

    if (descEl) {
      if (isNativeStoreFallback) {
        descEl.textContent =
          'A newer Android app build is required to continue. Tap below to open the download page.';
      } else if (isNative) {
        descEl.textContent =
          'A newer version of the 1st PJ Boys\' Brigade Portal is required to continue. Tap below to update directly inside the app.';
      } else {
        descEl.textContent =
          'A newer version of the 1st PJ Boys\' Brigade Portal is live. Tap below to update to the latest version and continue.';
      }
    }

    if (instEl) {
      if (isNative) {
        instEl.textContent =
          'v' + (state.installedVersionName || '1.0') + ' (#' + (Number(state.installedVersionCode) || 1) + ')';
      } else {
        instEl.textContent = state.currentPortalVersion || 'Current';
      }
    }

    if (latestEl) {
      if (isNative) {
        var sizeStr = formatBytes(state.bundleSizeBytes || state.sizeBytes);
        latestEl.textContent =
          'v' +
          (state.remoteVersionName || '1.0') +
          ' (#' +
          (Number(state.remoteVersionCode) || 1) +
          ')' +
          (sizeStr ? ' · ' + sizeStr : '');
      } else {
        latestEl.textContent = state.remotePortalVersion || 'Latest';
      }
    }

    if (primaryBtn) {
      primaryBtn.disabled = false;
      primaryBtn.textContent = isNativeStoreFallback
        ? 'Download Latest App'
        : isNative
          ? 'Update App Now'
          : 'Update & Reload Now';
    }
    if (browserBtn) browserBtn.hidden = true;
    if (progressWrap && !_isReloadingWebUpdate) {
      if (isNative && state.reloadedNotice) {
        progressWrap.hidden = false;
      } else if (!isNative && wasRecentWebReloadAttempt(state.remotePortalVersion)) {
        progressWrap.hidden = false;
        if (statusEl) {
          statusEl.textContent =
            'If this screen repeats on iPhone/Web, close and reopen the app so Safari loads the newest bundle.';
        }
      } else {
        progressWrap.hidden = true;
      }
    }
  }

  function showPortalUpdateModal(state) {
    if (!state || !state.available) return null;
    _activeUpdateState = Object.assign({ mandatory: true }, state);
    if (typeof document === 'undefined' || !document.body) return null;

    var dlg = document.querySelector('.portal-update-dialog');
    if (!dlg) {
      dlg = createUpdateDialogElement();
    }
    renderUpdateDialogContents(dlg, _activeUpdateState);

    if (!dlg.open) {
      if (typeof dlg.showModal === 'function') {
        try {
          dlg.showModal();
        } catch (_) {
          dlg.setAttribute('open', '');
        }
      } else {
        dlg.setAttribute('open', '');
      }
    }
    return dlg;
  }

  function closePortalUpdateModal() {
    _activeUpdateState = null;
    _isReloadingWebUpdate = false;
    if (typeof document === 'undefined') return;
    var dlg = document.querySelector('.portal-update-dialog');
    if (dlg && dlg.open && typeof dlg.close === 'function') {
      dlg.close('updated');
    }
    if (dlg) {
      dlg.removeAttribute('open');
      if ('open' in dlg && dlg.open) {
        try { dlg.open = false; } catch (_) {}
      }
    }
  }

  async function applyWebOrPwaUpdate(targetVersion) {
    if (_isReloadingWebUpdate) return;
    _isReloadingWebUpdate = true;

    var dlg = typeof document !== 'undefined' ? document.querySelector('.portal-update-dialog') : null;
    var primaryBtn = dlg ? dlg.querySelector('[data-update-primary]') : null;
    var progressWrap = dlg ? dlg.querySelector('[data-update-progress-wrap]') : null;
    var progressBar = dlg ? dlg.querySelector('[data-update-progress-bar]') : null;
    var statusEl = dlg ? dlg.querySelector('[data-update-status]') : null;

    if (primaryBtn) {
      primaryBtn.disabled = true;
      primaryBtn.textContent = 'Updating App...';
    }
    if (progressWrap) progressWrap.hidden = false;
    if (progressBar) progressBar.removeAttribute('value');
    if (statusEl) statusEl.textContent = 'Downloading latest portal files...';

    if (targetVersion) markWebReloadAttempt(targetVersion);

    try {
      if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
        var reg = await navigator.serviceWorker.getRegistration().catch(function() { return null; });
        if (reg) {
          await reg.update().catch(function() {});
          if (reg.waiting && typeof reg.waiting.postMessage === 'function') {
            reg.waiting.postMessage({ action: 'SKIP_WAITING' });
          }
          if (reg.installing && typeof reg.installing.postMessage === 'function') {
            reg.installing.postMessage({ action: 'SKIP_WAITING' });
          }
        }
        if (navigator.serviceWorker.controller && typeof navigator.serviceWorker.controller.postMessage === 'function') {
          navigator.serviceWorker.controller.postMessage({ action: 'CLEAR_CACHES' });
        }
      }
    } catch (_) {}

    try {
      if (typeof clearPortalCache === 'function') {
        await clearPortalCache({ reload: false });
      } else if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
        var keys = await caches.keys();
        await Promise.all(
          keys
            .filter(function(k) {
              return String(k).indexOf('bb-portal-') === 0;
            })
            .map(function(k) {
              return caches.delete(k);
            })
        );
      }
    } catch (_) {}

    if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
      window.location.reload();
    }
  }

  function triggerActivePortalUpdate() {
    if (!_activeUpdateState || !_activeUpdateState.available) return;
    if (_activeUpdateState.mode === 'native') {
      var apkUrl =
        isTrustedApkDownloadUrl(_activeUpdateState.apkUrl)
          ? _activeUpdateState.apkUrl
          : isTrustedApkDownloadUrl(typeof window !== 'undefined' ? window.ANDROID_APK_URL : '')
            ? window.ANDROID_APK_URL
            : RELEASE_DOWNLOAD_PREFIX + 'v1.0.0/app-release.apk';

      if (_activeUpdateState.updateKind === 'native-store') {
        if (
          typeof window !== 'undefined' &&
          window.PortalUpdate &&
          typeof window.PortalUpdate.openExternalDownloadUrl === 'function'
        ) {
          window.PortalUpdate.openExternalDownloadUrl(apkUrl);
        } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(apkUrl, '_blank', 'noopener,noreferrer');
        }
        return;
      }

      var bundleUrl =
        isTrustedApkDownloadUrl(_activeUpdateState.bundleUrl)
          ? _activeUpdateState.bundleUrl
          : RELEASE_DOWNLOAD_PREFIX + 'v1.0.0/portal-web-bundle.zip';

      if (
        typeof window !== 'undefined' &&
        window.PortalUpdate &&
        typeof window.PortalUpdate.downloadAndApplyBundleUpdate === 'function'
      ) {
        var dlg = document.querySelector('.portal-update-dialog');
        var primaryBtn = dlg ? dlg.querySelector('[data-update-primary]') : null;
        var progressWrap = dlg ? dlg.querySelector('[data-update-progress-wrap]') : null;
        var progressBar = dlg ? dlg.querySelector('[data-update-progress-bar]') : null;
        var statusEl = dlg ? dlg.querySelector('[data-update-status]') : null;

        if (primaryBtn) {
          primaryBtn.disabled = true;
          primaryBtn.textContent = 'Updating App...';
        }
        if (progressWrap) progressWrap.hidden = false;
        if (progressBar) progressBar.value = 0;
        if (statusEl) statusEl.textContent = 'Starting download...';

        window.PortalUpdate.downloadAndApplyBundleUpdate(
          bundleUrl,
          String(_activeUpdateState.bundleSha256 || ''),
          Number(_activeUpdateState.remoteVersionCode) || 0,
          String(_activeUpdateState.remoteVersionName || '')
        );
      } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(apkUrl, '_blank', 'noopener,noreferrer');
      }
      return;
    }

    applyWebOrPwaUpdate(_activeUpdateState.remotePortalVersion || '');
  }

  function refreshSettingsVersionCardStatus(info) {
    if (typeof document === 'undefined') return;
    var badge = document.getElementById('settings-app-version-status');
    if (!badge) return;
    if (info && info.available) {
      badge.textContent =
        info.mode === 'native'
          ? 'Update available: v' + (info.remoteVersionName || 'latest')
          : 'Update available: ' + (info.remotePortalVersion || 'latest');
      badge.style.color = 'var(--red, #ef4444)';
      return;
    }
    var installed = getInstalledPortalVersionInfo();
    badge.textContent =
      installed.platform === 'android-apk'
        ? 'v' + installed.versionName + ' (Build #' + installed.versionCode + ')'
        : 'Portal ' + (installed.portalVersion || 'latest');
    badge.style.color = '';
  }

  function handleNativeAppUpdateProgress(progress) {
    if (!progress || typeof progress !== 'object') return;
    var st = String(progress.status || '');
    if (st === 'applied') {
      writeCachedNativeRequirement(null);
      refreshSettingsVersionCardStatus({ available: false });
      closePortalUpdateModal();
      return;
    }
    if (typeof document === 'undefined') return;
    var dlg = document.querySelector('.portal-update-dialog');
    if (!dlg) return;

    var progressWrap = dlg.querySelector('[data-update-progress-wrap]');
    var progressBar = dlg.querySelector('[data-update-progress-bar]');
    var statusEl = dlg.querySelector('[data-update-status]');
    var primaryBtn = dlg.querySelector('[data-update-primary]');
    var browserBtn = dlg.querySelector('[data-update-browser-fallback]');

    if (progressWrap) progressWrap.hidden = false;

    var pct = Number(progress.percent);
    if (progressBar) {
      if (pct >= 0 && pct <= 100) progressBar.value = pct;
      else progressBar.removeAttribute('value');
    }

    if (statusEl) {
      if (st === 'downloading') {
        var dlTxt = formatBytes(progress.downloadedBytes);
        var totTxt = formatBytes(progress.totalBytes);
        var pctLabel = pct >= 0 ? pct + '%' : '';
        statusEl.textContent =
          'Downloading update' +
          (pctLabel ? ' (' + pctLabel + ')' : '...') +
          (dlTxt && totTxt ? ' · ' + dlTxt + ' / ' + totTxt : dlTxt ? ' · ' + dlTxt : '');
      } else {
        statusEl.textContent = String(progress.message || 'Updating...');
      }
    }

    if (st === 'downloading' || st === 'applying') {
      if (primaryBtn) {
        primaryBtn.disabled = true;
        primaryBtn.textContent = st === 'applying' ? 'Applying Update...' : 'Downloading Update...';
      }
    } else if (st === 'error') {
      if (primaryBtn) {
        primaryBtn.disabled = false;
        primaryBtn.textContent = 'Retry Update';
      }
      if (browserBtn) browserBtn.hidden = false;
    }
  }

  function handleNativeAppUpdateCheckResult(res) {
    var wasManual = _manualCheckPending;
    _manualCheckPending = false;
    var installed = getInstalledPortalVersionInfo();
    var installedCode = Number((res && res.installedVersionCode) || installed.versionCode) || 1;
    var installedName = String((res && res.installedVersionName) || installed.versionName || '1.0');

    if (res && res.ok && res.available && Number(res.remoteVersionCode) > installedCode) {
      var updateState = {
        mode: 'native',
        updateKind: String(res.updateKind || 'ota-bundle'),
        available: true,
        mandatory: res.mandatory !== false,
        installedVersionCode: installedCode,
        installedVersionName: installedName,
        remoteVersionCode: Number(res.remoteVersionCode),
        remoteVersionName: String(res.remoteVersionName || installedName),
        portalVersion: String(res.portalVersion || ''),
        commitSha: String(res.commitSha || ''),
        apkUrl: isTrustedApkDownloadUrl(res.apkUrl)
          ? res.apkUrl
          : RELEASE_DOWNLOAD_PREFIX + 'v1.0.0/app-release.apk',
        bundleUrl: isTrustedApkDownloadUrl(res.bundleUrl)
          ? res.bundleUrl
          : RELEASE_DOWNLOAD_PREFIX + 'v1.0.0/portal-web-bundle.zip',
        bundleSha256: String(res.bundleSha256 || ''),
        bundleSizeBytes: Number(res.bundleSizeBytes) || 0,
        sizeBytes: Number(res.sizeBytes) || 0,
        publishedAt: String(res.publishedAt || '')
      };
      writeCachedNativeRequirement(updateState);
      refreshSettingsVersionCardStatus(updateState);
      showPortalUpdateModal(updateState);
      return updateState;
    }

    if (res && res.ok && !res.available) {
      writeCachedNativeRequirement(null);
      if (_activeUpdateState && _activeUpdateState.mode === 'native') {
        closePortalUpdateModal();
      }
      refreshSettingsVersionCardStatus({ available: false });
      if (wasManual && typeof showToast === 'function') {
        showToast('You are using the latest Android app (v' + installedName + ').', 'success', 4000);
      }
      return { ok: true, available: false, mode: 'native' };
    }

    // Offline / transient network error: preserve cached mandatory update if already known
    var cachedReq = readCachedNativeRequirement(installedCode);
    if (cachedReq) {
      var cachedState = Object.assign(
        {
          mode: 'native',
          available: true,
          mandatory: cachedReq.mandatory !== false,
          installedVersionCode: installedCode,
          installedVersionName: installedName
        },
        cachedReq
      );
      showPortalUpdateModal(cachedState);
      return cachedState;
    }

    if (wasManual && typeof showToast === 'function') {
      showToast('Could not check for app updates right now. Please try again later.', 'warning', 4500);
    }
    return { ok: false, available: false, mode: 'native' };
  }

  async function checkWebOrPwaUpdate(options) {
    var opts = options && typeof options === 'object' ? options : {};
    var currentVer = getCurrentPortalAppVersion();
    var fetchFn = opts.fetchFn || (typeof fetch === 'function' ? fetch : null);
    var locationProto =
      typeof window !== 'undefined' && window.location ? String(window.location.protocol || '') : '';
    var isLocalHost =
      typeof window !== 'undefined' &&
      window.location &&
      ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

    if (!opts.fetchFn && (!/^https?:$/i.test(locationProto) || (typeof navigator !== 'undefined' && navigator.onLine === false))) {
      return { ok: false, available: false, offline: true, mode: isStandalonePwa() ? 'pwa' : 'web' };
    }

    try {
      if (typeof navigator !== 'undefined' && navigator.serviceWorker && typeof navigator.serviceWorker.getRegistration === 'function') {
        navigator.serviceWorker.getRegistration().then(function(reg) {
          if (reg && typeof reg.update === 'function') reg.update().catch(function() {});
        }).catch(function() {});
      }
    } catch (_) {}

    if (!fetchFn) {
      return { ok: false, available: false, mode: isStandalonePwa() ? 'pwa' : 'web' };
    }

    try {
      var swUrl = './sw.js?_ts=' + Date.now();
      var res = await fetchFn(swUrl, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        signal:
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(8000)
            : undefined
      });
      if (!res || !res.ok) {
        if (opts.manual && typeof showToast === 'function') {
          showToast('Could not verify the latest version right now.', 'warning', 4000);
        }
        return { ok: false, available: false, status: res ? res.status : 0 };
      }

      var swText = await res.text();
      var remoteVer = extractSwCacheVersion(swText);
      if (remoteVer && currentVer && remoteVer !== currentVer) {
        var state = {
          mode: isStandalonePwa() ? 'pwa' : 'web',
          available: true,
          mandatory: true,
          currentPortalVersion: currentVer,
          remotePortalVersion: remoteVer
        };
        refreshSettingsVersionCardStatus(state);
        showPortalUpdateModal(state);
        return state;
      }

      if (_activeUpdateState && _activeUpdateState.mode !== 'native') {
        closePortalUpdateModal();
      }
      refreshSettingsVersionCardStatus({ available: false });
      if (opts.manual && typeof showToast === 'function') {
        showToast(
          isLocalHost
            ? 'Running latest local build (' + (currentVer || 'dev') + ').'
            : 'You are on the latest portal version (' + (currentVer || 'latest') + ').',
          'success',
          3500
        );
      }
      return { ok: true, available: false, mode: isStandalonePwa() ? 'pwa' : 'web', version: currentVer };
    } catch (_) {
      if (opts.manual && typeof showToast === 'function') {
        showToast('Offline or unreachable. Reconnect to check for updates.', 'warning', 4000);
      }
      return { ok: false, available: false, offline: true };
    }
  }

  async function checkForPortalUpdates(options) {
    var opts = options && typeof options === 'object' ? options : {};
    var now = Date.now();
    if (!opts.force && !opts.manual && now - _lastAutoCheckAt < UPDATE_DEBOUNCE_MS) {
      return { ok: true, skipped: true };
    }
    _lastAutoCheckAt = now;

    if (
      typeof window !== 'undefined' &&
      window.PortalUpdate &&
      typeof window.PortalUpdate.checkForUpdate === 'function'
    ) {
      _manualCheckPending = Boolean(opts.manual);
      var installed = getInstalledPortalVersionInfo();
      var cached = readCachedNativeRequirement(installed.versionCode);
      if (cached) {
        showPortalUpdateModal(
          Object.assign(
            {
              mode: 'native',
              available: true,
              mandatory: cached.mandatory !== false,
              installedVersionCode: installed.versionCode,
              installedVersionName: installed.versionName
            },
            cached
          )
        );
      }
      var manifestUrl =
        (typeof window.PORTAL_APK_MANIFEST_URL === 'string' && window.PORTAL_APK_MANIFEST_URL) ||
        RELEASE_DOWNLOAD_PREFIX + 'v1.0.0/app-version.json';
      window.PortalUpdate.checkForUpdate(manifestUrl);
      return { ok: true, mode: 'native', pending: true };
    }

    if (isNativeAndroidUpdater()) {
      return { ok: true, available: false, mode: 'native' };
    }

    if (_pendingUpdateCheckPromise && !opts.force) {
      return _pendingUpdateCheckPromise;
    }
    _pendingUpdateCheckPromise = checkWebOrPwaUpdate(opts).finally(function() {
      _pendingUpdateCheckPromise = null;
    });
    return _pendingUpdateCheckPromise;
  }

  function initPortalUpdateWatcher() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__IS_TEST__) return;

    if (isNativeAndroidUpdater()) {
      var installed = getInstalledPortalVersionInfo();
      var cachedReq = readCachedNativeRequirement(installed.versionCode);
      if (cachedReq) {
        showPortalUpdateModal(
          Object.assign(
            {
              mode: 'native',
              available: true,
              mandatory: cachedReq.mandatory !== false,
              installedVersionCode: installed.versionCode,
              installedVersionName: installed.versionName
            },
            cachedReq
          )
        );
      }
    }

    setTimeout(function() {
      checkForPortalUpdates();
    }, 900);

    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'visible') {
          checkForPortalUpdates();
        }
      });
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('focus', function() {
        checkForPortalUpdates();
      });
      window.addEventListener('online', function() {
        checkForPortalUpdates({ force: true });
      });
    }
    setInterval(function() {
      checkForPortalUpdates();
    }, UPDATE_CHECK_INTERVAL_MS);
  }

  // ── Install App Dialog (QR + Direct Links) ─────────────────────────────────
  var dialog = typeof document !== 'undefined' ? document.querySelector('.install-app-dialog') : null;
  if (dialog) {
    var tabs = [].slice.call(dialog.querySelectorAll('[data-install-platform]'));
    var panels = [].slice.call(dialog.querySelectorAll('[data-install-panel]'));
    var apkLink = dialog.querySelector('[data-install-apk]');
    var portalLink = dialog.querySelector('[data-install-portal]');
    var deployedPortal = 'https://1st-petaling-jaya-boys-brigade.github.io/1stPetalingJayaBoys-Brigade-/';

    var renderQr = function(panel, url) {
      var figure = panel.querySelector('.install-app-qr');
      figure.hidden = true;
      if (!url || typeof window.qrcode !== 'function') return;

      try {
        var qr = window.qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        var canvas = figure.querySelector('canvas');
        var count = qr.getModuleCount();
        var scale = 5;
        var quietZone = 4;
        canvas.width = canvas.height = (count + quietZone * 2) * scale;
        var context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#000';
        for (var row = 0; row < count; row++) {
          for (var column = 0; column < count; column++) {
            if (qr.isDark(row, column)) {
              context.fillRect((column + quietZone) * scale, (row + quietZone) * scale, scale, scale);
            }
          }
        }
        figure.hidden = false;
      } catch (_) {}
    };

    var selectPlatform = function(platform) {
      tabs.forEach(function(tab) {
        tab.setAttribute('aria-pressed', String(tab.dataset.installPlatform === platform));
      });
      panels.forEach(function(panel) {
        panel.hidden = panel.dataset.installPanel !== platform;
      });
    };

    tabs.forEach(function(tab) {
      tab.addEventListener('click', function() { selectPlatform(tab.dataset.installPlatform); });
    });

    window.openInstallApp = function() {
      if (!window.AuthGuard?.isUserAuthenticated() || window.Capacitor?.isNativePlatform?.() || dialog.open) return;

      var apk = httpsUrl(window.ANDROID_APK_URL || '');
      var localHost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
      var portal = (!localHost && httpsUrl(new URL('./', location.href).href)) || deployedPortal;
      apkLink.removeAttribute('href');
      if (apk) apkLink.href = apk;
      portalLink.href = portal;
      dialog.querySelector('[data-install-unavailable]').hidden = Boolean(apk);
      dialog.querySelector('[data-install-download]').hidden = !apk;
      renderQr(panels[0], apk);
      renderQr(panels[1], portal);
      selectPlatform(
        /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
          (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
          ? 'ios'
          : 'android'
      );
      if (typeof window.closeSidebar === 'function') window.closeSidebar();
      dialog.showModal();
    };
  }

  if (typeof window !== 'undefined') {
    window.checkForPortalUpdates = checkForPortalUpdates;
    window.getInstalledPortalVersionInfo = getInstalledPortalVersionInfo;
    window.handleNativeAppUpdateCheckResult = handleNativeAppUpdateCheckResult;
    window.handleNativeAppUpdateProgress = handleNativeAppUpdateProgress;
    window.showPortalUpdateModal = showPortalUpdateModal;
    window.closePortalUpdateModal = closePortalUpdateModal;
    window.isMandatoryUpdateBlocking = isMandatoryUpdateBlocking;
    window.triggerActivePortalUpdate = triggerActivePortalUpdate;
    window.extractSwCacheVersion = extractSwCacheVersion;

    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initPortalUpdateWatcher, { once: true });
      } else {
        initPortalUpdateWatcher();
      }
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      checkForPortalUpdates: checkForPortalUpdates,
      getInstalledPortalVersionInfo: getInstalledPortalVersionInfo,
      handleNativeAppUpdateCheckResult: handleNativeAppUpdateCheckResult,
      handleNativeAppUpdateProgress: handleNativeAppUpdateProgress,
      showPortalUpdateModal: showPortalUpdateModal,
      closePortalUpdateModal: closePortalUpdateModal,
      isMandatoryUpdateBlocking: isMandatoryUpdateBlocking,
      triggerActivePortalUpdate: triggerActivePortalUpdate,
      extractSwCacheVersion: extractSwCacheVersion,
      formatBytes: formatBytes,
      isTrustedApkDownloadUrl: isTrustedApkDownloadUrl
    };
  }
})();
