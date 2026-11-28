package org.firstpjbb.portal;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Window;
import android.webkit.JavascriptInterface;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import com.getcapacitor.BridgeActivity;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int PERMISSION_REQUEST_POST_NOTIFICATIONS = 101;
    private static final String RELEASE_DOWNLOAD_PREFIX = "https://github.com/1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/releases/download/";
    private static final String DEFAULT_APK_MANIFEST_URL = RELEASE_DOWNLOAD_PREFIX + "v1.0.0/app-version.json";
    private static final String UPDATE_APK_FILENAME = "portal-update.apk";
    private static final long MAX_UPDATE_APK_BYTES = 120L * 1024L * 1024L;
    private volatile String pendingNotificationRouteJson = null;
    private volatile String pendingAuthCallbackHash = null;
    private volatile File pendingUpdateApkFile = null;
    private volatile boolean pendingInstallAfterPermission = false;
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean updateDownloadInProgress = new AtomicBoolean(false);

    private String readIntentStringExtra(Intent intent, String key) {
        if (intent == null || key == null) return "";
        try {
            Bundle extras = intent.getExtras();
            if (extras == null || !extras.containsKey(key)) return "";
            Object val = extras.get(key);
            return val != null ? String.valueOf(val).trim() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private void captureNotificationIntent(Intent intent) {
        if (intent == null) return;
        try {
            String tab = readIntentStringExtra(intent, "tab");
            String targetId = readIntentStringExtra(intent, "targetId");
            String category = readIntentStringExtra(intent, "category");
            String notifId = readIntentStringExtra(intent, "notifId");
            String url = readIntentStringExtra(intent, "url");

            if (tab.isEmpty() && targetId.isEmpty() && category.isEmpty() && url.isEmpty()) {
                return;
            }

            JSONObject payload = new JSONObject();
            if (!tab.isEmpty()) payload.put("tab", tab);
            if (!targetId.isEmpty()) payload.put("targetId", targetId);
            if (!category.isEmpty()) payload.put("category", category);
            if (!notifId.isEmpty()) payload.put("notifId", notifId);
            if (!url.isEmpty()) payload.put("url", url);
            pendingNotificationRouteJson = payload.toString();

            // Clear extras so subsequent activity resumes do not re-trigger the same deep link
            intent.removeExtra("tab");
            intent.removeExtra("targetId");
            intent.removeExtra("category");
            intent.removeExtra("notifId");
            intent.removeExtra("url");
        } catch (Exception ignored) {}
    }

    private void dispatchPendingNotificationToWebView() {
        final String routeJson = pendingNotificationRouteJson;
        if (routeJson == null || routeJson.isEmpty()) return;
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().post(() -> {
                    try {
                        String quoted = JSONObject.quote(routeJson);
                        String js = "(function(){if(typeof window.handlePortalNotificationDeepLink==='function'){try{window.handlePortalNotificationDeepLink(JSON.parse(" + quoted + "));return 'handled';}catch(e){return 'error';}}return 'pending';})();";
                        getBridge().getWebView().evaluateJavascript(js, result -> {
                            if (result != null && result.contains("handled") && routeJson.equals(pendingNotificationRouteJson)) {
                                pendingNotificationRouteJson = null;
                            }
                        });
                    } catch (Exception ignored) {}
                });
            }
        } catch (Exception ignored) {}
    }

    private void captureAuthCallbackIntent(Intent intent) {
        if (intent == null) return;
        try {
            Uri data = intent.getData();
            if (data == null) return;
            if (!"firstpjbb".equalsIgnoreCase(data.getScheme()) || !"auth".equalsIgnoreCase(data.getHost())) {
                return;
            }
            String fragment = intent.getStringExtra("auth_hash");
            if (fragment == null || fragment.trim().isEmpty()) {
                fragment = data.getEncodedFragment();
            }
            if (fragment == null || fragment.trim().isEmpty()) {
                fragment = data.getEncodedQuery();
            }
            if (fragment != null) {
                String clean = fragment.trim();
                if (clean.startsWith("#")) clean = clean.substring(1);
                if (!clean.isEmpty() && clean.length() <= 16384
                    && (clean.contains("id_token=") || clean.contains("error="))
                    && clean.contains("state=")) {
                    pendingAuthCallbackHash = "#" + clean;
                }
            }
            intent.setData(null);
            intent.removeExtra("auth_hash");
        } catch (Exception ignored) {}
    }

    private void dispatchPendingAuthCallbackToWebView() {
        final String authHash = pendingAuthCallbackHash;
        if (authHash == null || authHash.isEmpty()) return;
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().post(() -> {
                    try {
                        String quoted = JSONObject.quote(authHash);
                        String js = "(function(){if(typeof window.handleNativeGoogleAuthCallback==='function'){try{window.handleNativeGoogleAuthCallback(" + quoted + ");return 'handled';}catch(e){return 'error';}}return 'pending';})();";
                        getBridge().getWebView().evaluateJavascript(js, result -> {
                            if (result != null && result.contains("handled") && authHash.equals(pendingAuthCallbackHash)) {
                                pendingAuthCallbackHash = null;
                            }
                        });
                    } catch (Exception ignored) {}
                });
            }
        } catch (Exception ignored) {}
    }

    public class AndroidFcmBridge {
        @JavascriptInterface
        public String consumePendingNotificationRoute() {
            String route = pendingNotificationRouteJson;
            pendingNotificationRouteJson = null;
            return route != null ? route : "";
        }

        @JavascriptInterface
        public void subscribeTopic(String topic) {
            if (topic != null) {
                String clean = topic.trim();
                if (!clean.isEmpty()) {
                    try {
                        FirebaseMessaging.getInstance().subscribeToTopic(clean);
                        getSharedPreferences("bb_portal_topics", Context.MODE_PRIVATE)
                            .edit().putBoolean(clean, true).apply();
                    } catch (Exception ignored) {}
                }
            }
        }

        @JavascriptInterface
        public void unsubscribeTopic(String topic) {
            if (topic != null) {
                String clean = topic.trim();
                if (!clean.isEmpty()) {
                    try {
                        FirebaseMessaging.getInstance().unsubscribeFromTopic(clean);
                        getSharedPreferences("bb_portal_topics", Context.MODE_PRIVATE)
                            .edit().remove(clean).apply();
                    } catch (Exception ignored) {}
                }
            }
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            try {
                Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                startActivity(intent);
            } catch (Exception e) {
                try {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception ignored) {}
            }
        }

        @JavascriptInterface
        public boolean isIgnoringBatteryOptimizations() {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                    if (pm != null) {
                        return pm.isIgnoringBatteryOptimizations(getPackageName());
                    }
                }
            } catch (Exception ignored) {}
            return false;
        }

        @JavascriptInterface
        public void requestIgnoreBatteryOptimizations() {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                }
            } catch (Exception e) {
                try {
                    Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    startActivity(intent);
                } catch (Exception ignored) {}
            }
        }

        @JavascriptInterface
        public boolean isXiaomiDevice() {
            try {
                String manufacturer = Build.MANUFACTURER;
                if (manufacturer != null) {
                    String m = manufacturer.toLowerCase();
                    return m.contains("xiaomi") || m.contains("redmi") || m.contains("poco");
                }
            } catch (Exception ignored) {}
            return false;
        }

        @JavascriptInterface
        public void openAutostartSettings() {
            Intent intent = new Intent();
            try {
                intent.setComponent(new ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"));
                startActivity(intent);
                return;
            } catch (Exception ignored) {}

            try {
                intent.setComponent(new ComponentName("com.miui.securitycenter", "com.miui.powercenter.PowerSettings"));
                startActivity(intent);
                return;
            } catch (Exception ignored) {}

            try {
                intent.setComponent(new ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));
                startActivity(intent);
                return;
            } catch (Exception ignored) {}

            try {
                intent.setComponent(new ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"));
                startActivity(intent);
                return;
            } catch (Exception ignored) {}

            try {
                intent.setComponent(new ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"));
                startActivity(intent);
                return;
            } catch (Exception ignored) {}

            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                fallback.setData(Uri.parse("package:" + getPackageName()));
                startActivity(fallback);
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void openAppDetails() {
            try {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + getPackageName()));
                startActivity(intent);
            } catch (Exception ignored) {}
        }
    }

    @SuppressWarnings("deprecation")
    private void applyNavigationTheme(boolean dark) {
        Window window = getWindow();
        int background = dark ? Color.rgb(27, 30, 37) : Color.WHITE;
        // Older WebViews draw inside Capacitor's inset padding. Color the surface behind that padding too.
        window.getDecorView().setBackgroundColor(background);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            // Android 7 only supports light navigation icons.
            window.setNavigationBarColor(Build.VERSION.SDK_INT < Build.VERSION_CODES.O ? Color.BLACK : background);
        }
        WindowCompat.getInsetsController(window, window.getDecorView()).setAppearanceLightNavigationBars(!dark);
    }

    public final class PortalNavigationBridge {
        @JavascriptInterface
        public void setDarkMode(boolean dark) {
            runOnUiThread(() -> applyNavigationTheme(dark));
        }
    }

    public final class PortalAuthBridge {
        @JavascriptInterface
        public String consumePendingAuthCallback() {
            String hash = pendingAuthCallbackHash;
            pendingAuthCallbackHash = null;
            return hash != null ? hash : "";
        }

        @JavascriptInterface
        public boolean openExternalAuthUrl(String url) {
            if (url == null) return false;
            String trimmed = url.trim();
            if (!trimmed.startsWith("https://accounts.google.com/o/oauth2/v2/auth?")) {
                return false;
            }
            try {
                Uri parsed = Uri.parse(trimmed);
                if (!"https".equalsIgnoreCase(parsed.getScheme())
                    || !"accounts.google.com".equalsIgnoreCase(parsed.getHost())) {
                    return false;
                }
                Intent browserIntent = new Intent(Intent.ACTION_VIEW, parsed);
                browserIntent.addCategory(Intent.CATEGORY_BROWSABLE);
                runOnUiThread(() -> {
                    try {
                        startActivity(browserIntent);
                    } catch (Exception ignored) {}
                });
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    @SuppressWarnings("deprecation")
    private long extractVersionCode(PackageInfo info) {
        if (info == null) return 1L;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return info.getLongVersionCode();
        }
        return (long) info.versionCode;
    }

    private PackageInfo getInstalledPackageInfo() throws PackageManager.NameNotFoundException {
        return getPackageManager().getPackageInfo(getPackageName(), 0);
    }

    private boolean canInstallUnknownPackages() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        try {
            return getPackageManager().canRequestPackageInstalls();
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean isAllowedReleaseHost(String host) {
        if (host == null) return false;
        String lower = host.trim().toLowerCase(Locale.ROOT);
        return "github.com".equals(lower)
            || "release-assets.githubusercontent.com".equals(lower)
            || "objects.githubusercontent.com".equals(lower)
            || "github-releases.githubusercontent.com".equals(lower)
            || "1st-petaling-jaya-boys-brigade.github.io".equals(lower);
    }

    private String appendCacheBuster(String rawUrl) {
        String sep = rawUrl.contains("?") ? "&" : "?";
        return rawUrl + sep + "_ts=" + System.currentTimeMillis();
    }

    private HttpURLConnection openReleaseConnection(String initialUrl, int connectTimeoutMs, int readTimeoutMs) throws Exception {
        String current = initialUrl;
        for (int hop = 0; hop < 6; hop++) {
            Uri parsed = Uri.parse(current);
            if (!"https".equalsIgnoreCase(parsed.getScheme()) || !isAllowedReleaseHost(parsed.getHost())) {
                throw new SecurityException("Untrusted update host");
            }
            if (hop == 0 && !current.startsWith(RELEASE_DOWNLOAD_PREFIX)) {
                throw new SecurityException("Untrusted release prefix");
            }
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setUseCaches(false);
            conn.setRequestProperty("Cache-Control", "no-cache");
            conn.setRequestProperty("User-Agent", "1stPJBBPortal-Android");
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new java.io.IOException("Redirect missing Location");
                }
                current = new URL(new URL(current), location.trim()).toString();
                continue;
            }
            return conn;
        }
        throw new java.io.IOException("Too many redirects while fetching update");
    }

    private String computeFileSha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) {
                digest.update(buf, 0, n);
            }
        }
        byte[] hash = digest.digest();
        StringBuilder sb = new StringBuilder(hash.length * 2);
        for (byte b : hash) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

    private boolean verifyDownloadedApkArchive(File apkFile, long minVersionCode) {
        if (apkFile == null || !apkFile.isFile() || apkFile.length() <= 0) return false;
        PackageInfo archiveInfo = getPackageManager().getPackageArchiveInfo(apkFile.getAbsolutePath(), 0);
        if (archiveInfo == null || !getPackageName().equals(archiveInfo.packageName)) {
            return false;
        }
        return extractVersionCode(archiveInfo) >= minVersionCode;
    }

    private void dispatchUpdateCallback(String fnName, JSONObject payload) {
        final String serialized = payload.toString();
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().post(() -> {
                    try {
                        String quoted = JSONObject.quote(serialized);
                        String js = "(function(){if(typeof window." + fnName + "==='function'){try{window." + fnName + "(JSON.parse(" + quoted + "));}catch(_){}}})();";
                        getBridge().getWebView().evaluateJavascript(js, null);
                    } catch (Exception ignored) {}
                });
            }
        } catch (Exception ignored) {}
    }

    private void emitUpdateProgress(String status, int percent, long downloadedBytes, long totalBytes, String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("status", status);
            obj.put("percent", percent);
            obj.put("downloadedBytes", downloadedBytes);
            obj.put("totalBytes", totalBytes);
            obj.put("canInstallPackages", canInstallUnknownPackages());
            if (message != null && !message.isEmpty()) obj.put("message", message);
            dispatchUpdateCallback("handleNativeAppUpdateProgress", obj);
        } catch (Exception ignored) {}
    }

    private void launchPendingApkInstall(File apkFile) {
        if (apkFile == null || !apkFile.exists()) {
            emitUpdateProgress("error", 0, 0L, 0L, "Update package missing. Please tap Update App to download again.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !canInstallUnknownPackages()) {
            pendingUpdateApkFile = apkFile;
            pendingInstallAfterPermission = true;
            emitUpdateProgress(
                "permission_required",
                100,
                apkFile.length(),
                apkFile.length(),
                "Enable \"Allow from this source\" on the next screen, then press Back to finish updating."
            );
            runOnUiThread(() -> {
                try {
                    Intent permIntent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())
                    );
                    startActivity(permIntent);
                } catch (Exception e) {
                    openAppInstallFallbackSettings();
                }
            });
            return;
        }

        try {
            Uri contentUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", apkFile);
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            emitUpdateProgress("installer_launched", 100, apkFile.length(), apkFile.length(), "Installer opened. Tap Update to finish.");
            runOnUiThread(() -> {
                try {
                    startActivity(installIntent);
                } catch (Exception e) {
                    emitUpdateProgress("error", 100, apkFile.length(), apkFile.length(), "Could not open Android installer. Use Browser Download below.");
                }
            });
        } catch (Exception e) {
            emitUpdateProgress("error", 0, 0L, 0L, "Could not prepare update installer. Use Browser Download below.");
        }
    }

    private void openAppInstallFallbackSettings() {
        runOnUiThread(() -> {
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                fallback.setData(Uri.parse("package:" + getPackageName()));
                startActivity(fallback);
            } catch (Exception ignored) {}
        });
    }

    private void cleanupObsoleteCachedApk(long installedCode) {
        try {
            File cachedApk = new File(getCacheDir(), UPDATE_APK_FILENAME);
            if (cachedApk.exists() && !verifyDownloadedApkArchive(cachedApk, installedCode + 1L)) {
                //noinspection ResultOfMethodCallIgnored
                cachedApk.delete();
            }
            File partApk = new File(getCacheDir(), UPDATE_APK_FILENAME + ".part");
            if (partApk.exists() && !updateDownloadInProgress.get()) {
                //noinspection ResultOfMethodCallIgnored
                partApk.delete();
            }
        } catch (Exception ignored) {}
    }

    public final class PortalUpdateBridge {
        @JavascriptInterface
        public String getInstalledAppInfo() {
            try {
                PackageInfo info = getInstalledPackageInfo();
                long code = extractVersionCode(info);
                JSONObject obj = new JSONObject();
                obj.put("versionCode", code);
                obj.put("versionName", info.versionName != null ? info.versionName : "1.0");
                obj.put("packageName", getPackageName());
                obj.put("canInstallPackages", canInstallUnknownPackages());
                return obj.toString();
            } catch (Exception e) {
                return "{\"versionCode\":1,\"versionName\":\"1.0\",\"packageName\":\"org.firstpjbb.portal\",\"canInstallPackages\":false}";
            }
        }

        @JavascriptInterface
        public void checkForUpdate(String manifestUrl) {
            final String targetUrl = (manifestUrl != null && !manifestUrl.trim().isEmpty())
                ? manifestUrl.trim()
                : DEFAULT_APK_MANIFEST_URL;
            updateExecutor.execute(() -> {
                JSONObject resObj = new JSONObject();
                try {
                    PackageInfo info = getInstalledPackageInfo();
                    long installedCode = extractVersionCode(info);
                    String installedName = info.versionName != null ? info.versionName : "1.0";
                    resObj.put("installedVersionCode", installedCode);
                    resObj.put("installedVersionName", installedName);
                    resObj.put("canInstallPackages", canInstallUnknownPackages());

                    HttpURLConnection conn = openReleaseConnection(appendCacheBuster(targetUrl), 10000, 12000);
                    try {
                        int status = conn.getResponseCode();
                        if (status == HttpURLConnection.HTTP_NOT_FOUND) {
                            resObj.put("ok", true);
                            resObj.put("available", false);
                            resObj.put("reason", "manifest_not_published_yet");
                            dispatchUpdateCallback("handleNativeAppUpdateCheckResult", resObj);
                            return;
                        }
                        if (status < 200 || status >= 300) {
                            resObj.put("ok", false);
                            resObj.put("available", false);
                            resObj.put("status", status);
                            dispatchUpdateCallback("handleNativeAppUpdateCheckResult", resObj);
                            return;
                        }

                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        try (InputStream in = conn.getInputStream()) {
                            byte[] buf = new byte[4096];
                            int total = 0;
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                total += n;
                                if (total > 65536) throw new java.io.IOException("Update manifest too large");
                                baos.write(buf, 0, n);
                            }
                        }
                        JSONObject manifest = new JSONObject(baos.toString(StandardCharsets.UTF_8.name()));
                        long remoteCode = manifest.optLong("versionCode", 0L);
                        long minSupported = manifest.optLong("minSupportedVersionCode", remoteCode);
                        String remoteName = manifest.optString("versionName", "");
                        String apkUrl = manifest.optString("apkUrl", RELEASE_DOWNLOAD_PREFIX + "v1.0.0/app-release.apk");
                        String sha256 = manifest.optString("sha256", "");
                        long sizeBytes = manifest.optLong("sizeBytes", 0L);
                        boolean updateAvailable = remoteCode > installedCode;

                        if (!updateAvailable) {
                            cleanupObsoleteCachedApk(installedCode);
                        }

                        resObj.put("ok", true);
                        resObj.put("available", updateAvailable);
                        resObj.put("mandatory", updateAvailable && (manifest.optBoolean("mandatory", true) || installedCode < minSupported));
                        resObj.put("remoteVersionCode", remoteCode);
                        resObj.put("remoteVersionName", remoteName);
                        resObj.put("portalVersion", manifest.optString("portalVersion", ""));
                        resObj.put("commitSha", manifest.optString("commitSha", ""));
                        resObj.put("apkUrl", apkUrl);
                        resObj.put("sha256", sha256);
                        resObj.put("sizeBytes", sizeBytes);
                        resObj.put("publishedAt", manifest.optString("publishedAt", ""));
                    } finally {
                        conn.disconnect();
                    }
                } catch (Exception e) {
                    try {
                        resObj.put("ok", false);
                        resObj.put("available", false);
                        resObj.put("error", "offline_or_unreachable");
                    } catch (Exception ignored) {}
                }
                dispatchUpdateCallback("handleNativeAppUpdateCheckResult", resObj);
            });
        }

        @JavascriptInterface
        public boolean downloadAndInstallUpdate(String apkUrl, String expectedSha256) {
            final String cleanUrl = apkUrl != null ? apkUrl.trim() : "";
            final String cleanSha = expectedSha256 != null ? expectedSha256.trim().toLowerCase(Locale.ROOT) : "";
            if (!cleanUrl.startsWith(RELEASE_DOWNLOAD_PREFIX)) {
                emitUpdateProgress("error", 0, 0L, 0L, "Invalid update download URL.");
                return false;
            }
            if (!cleanSha.isEmpty() && !cleanSha.matches("^[a-f0-9]{64}$")) {
                emitUpdateProgress("error", 0, 0L, 0L, "Invalid update checksum.");
                return false;
            }
            if (!updateDownloadInProgress.compareAndSet(false, true)) {
                return true;
            }

            updateExecutor.execute(() -> {
                File finalApk = new File(getCacheDir(), UPDATE_APK_FILENAME);
                File partApk = new File(getCacheDir(), UPDATE_APK_FILENAME + ".part");
                try {
                    long installedCode = extractVersionCode(getInstalledPackageInfo());
                    if (finalApk.exists() && (cleanSha.isEmpty() || cleanSha.equals(computeFileSha256(finalApk)))
                        && verifyDownloadedApkArchive(finalApk, installedCode + 1L)) {
                        emitUpdateProgress("verified", 100, finalApk.length(), finalApk.length(), "Update verified. Opening installer...");
                        launchPendingApkInstall(finalApk);
                        return;
                    }

                    emitUpdateProgress("downloading", 0, 0L, 0L, "Connecting to update server...");
                    HttpURLConnection conn = openReleaseConnection(appendCacheBuster(cleanUrl), 15000, 30000);
                    try {
                        int status = conn.getResponseCode();
                        if (status < 200 || status >= 300) {
                            emitUpdateProgress("error", 0, 0L, 0L, "Download failed (HTTP " + status + "). Please retry.");
                            return;
                        }
                        long totalBytes = conn.getContentLengthLong();
                        if (totalBytes > MAX_UPDATE_APK_BYTES) {
                            emitUpdateProgress("error", 0, 0L, totalBytes, "Update package exceeded size limit.");
                            return;
                        }
                        if (partApk.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            partApk.delete();
                        }

                        MessageDigest digest = MessageDigest.getInstance("SHA-256");
                        long downloaded = 0L;
                        long lastEmitMs = 0L;
                        try (InputStream in = conn.getInputStream();
                             FileOutputStream out = new FileOutputStream(partApk)) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                downloaded += n;
                                if (downloaded > MAX_UPDATE_APK_BYTES) {
                                    throw new java.io.IOException("Update exceeded size limit");
                                }
                                out.write(buf, 0, n);
                                digest.update(buf, 0, n);

                                long now = System.currentTimeMillis();
                                if (now - lastEmitMs >= 160L) {
                                    lastEmitMs = now;
                                    int pct = totalBytes > 0 ? (int) Math.min(99L, (downloaded * 100L) / totalBytes) : -1;
                                    emitUpdateProgress("downloading", pct, downloaded, totalBytes, "Downloading update...");
                                }
                            }
                            out.getFD().sync();
                        }

                        byte[] rawHash = digest.digest();
                        StringBuilder hexHash = new StringBuilder(rawHash.length * 2);
                        for (byte b : rawHash) {
                            hexHash.append(String.format(Locale.ROOT, "%02x", b));
                        }
                        String actualSha = hexHash.toString();

                        if (!cleanSha.isEmpty() && !cleanSha.equals(actualSha)) {
                            //noinspection ResultOfMethodCallIgnored
                            partApk.delete();
                            emitUpdateProgress("error", 0, downloaded, totalBytes, "Update verification failed (checksum mismatch). Please retry.");
                            return;
                        }

                        if (!verifyDownloadedApkArchive(partApk, installedCode + 1L)) {
                            //noinspection ResultOfMethodCallIgnored
                            partApk.delete();
                            emitUpdateProgress("error", 0, downloaded, totalBytes, "Downloaded file could not be verified for 1st PJ BB Portal.");
                            return;
                        }

                        if (finalApk.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            finalApk.delete();
                        }
                        if (!partApk.renameTo(finalApk)) {
                            emitUpdateProgress("error", 0, downloaded, totalBytes, "Could not finalize update package on device.");
                            return;
                        }

                        pendingUpdateApkFile = finalApk;
                        emitUpdateProgress("verified", 100, finalApk.length(), finalApk.length(), "Update verified. Opening installer...");
                        launchPendingApkInstall(finalApk);
                    } finally {
                        conn.disconnect();
                    }
                } catch (Exception e) {
                    if (partApk.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        partApk.delete();
                    }
                    emitUpdateProgress("error", 0, 0L, 0L, "Update download failed. Check your connection and retry.");
                } finally {
                    updateDownloadInProgress.set(false);
                }
            });
            return true;
        }

        @JavascriptInterface
        public boolean openUnknownSourcesSettings() {
            pendingInstallAfterPermission = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                runOnUiThread(() -> {
                    try {
                        Intent intent = new Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + getPackageName())
                        );
                        startActivity(intent);
                    } catch (Exception e) {
                        openAppInstallFallbackSettings();
                    }
                });
                return true;
            }
            openAppInstallFallbackSettings();
            return true;
        }

        @JavascriptInterface
        public boolean openExternalDownloadUrl(String url) {
            if (url == null) return false;
            String trimmed = url.trim();
            if (!trimmed.startsWith(RELEASE_DOWNLOAD_PREFIX)) return false;
            try {
                Uri parsed = Uri.parse(trimmed);
                if (!"https".equalsIgnoreCase(parsed.getScheme()) || !"github.com".equalsIgnoreCase(parsed.getHost())) {
                    return false;
                }
                Intent intent = new Intent(Intent.ACTION_VIEW, parsed);
                intent.addCategory(Intent.CATEGORY_BROWSABLE);
                runOnUiThread(() -> {
                    try {
                        startActivity(intent);
                    } catch (Exception ignored) {}
                });
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        captureNotificationIntent(getIntent());
        captureAuthCallbackIntent(getIntent());
        AnnouncementSyncReceiver.createNotificationChannel(this);
        AnnouncementSyncReceiver.scheduleNext(this);

        // Always subscribe to general announcements topic
        try {
            FirebaseMessaging.getInstance().subscribeToTopic("announcements");
            SharedPreferences topicPrefs = getSharedPreferences("bb_portal_topics", Context.MODE_PRIVATE);
            for (String t : topicPrefs.getAll().keySet()) {
                if (t != null && !t.trim().isEmpty()) {
                    FirebaseMessaging.getInstance().subscribeToTopic(t.trim());
                }
            }
        } catch (Exception ignored) {}

        // Expose AndroidFCM, PortalNavigation, PortalAuth, and PortalUpdate JavaScript bridges on the WebView
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().addJavascriptInterface(new AndroidFcmBridge(), "AndroidFCM");
                getBridge().getWebView().addJavascriptInterface(new PortalNavigationBridge(), "PortalNavigation");
                getBridge().getWebView().addJavascriptInterface(new PortalAuthBridge(), "PortalAuth");
                getBridge().getWebView().addJavascriptInterface(new PortalUpdateBridge(), "PortalUpdate");
            }
        } catch (Exception ignored) {}

        updateExecutor.execute(() -> {
            try {
                cleanupObsoleteCachedApk(extractVersionCode(getInstalledPackageInfo()));
            } catch (Exception ignored) {}
        });

        // Explicitly prompt for POST_NOTIFICATIONS runtime permission on Android 13+ (API 33+)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    this,
                    new String[]{ Manifest.permission.POST_NOTIFICATIONS },
                    PERMISSION_REQUEST_POST_NOTIFICATIONS
                );
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureNotificationIntent(intent);
        captureAuthCallbackIntent(intent);
        dispatchPendingNotificationToWebView();
        dispatchPendingAuthCallbackToWebView();
    }

    @Override
    public void onResume() {
        super.onResume();
        captureNotificationIntent(getIntent());
        captureAuthCallbackIntent(getIntent());
        AnnouncementSyncReceiver.createNotificationChannel(this);
        AnnouncementSyncReceiver.scheduleNext(this);
        try {
            FirebaseMessaging.getInstance().subscribeToTopic("announcements");
            SharedPreferences topicPrefs = getSharedPreferences("bb_portal_topics", Context.MODE_PRIVATE);
            for (String t : topicPrefs.getAll().keySet()) {
                if (t != null && !t.trim().isEmpty()) {
                    FirebaseMessaging.getInstance().subscribeToTopic(t.trim());
                }
            }
        } catch (Exception ignored) {}
        boolean resumedIntoPendingInstall = false;
        if (pendingInstallAfterPermission && canInstallUnknownPackages()) {
            File apkToInstall = pendingUpdateApkFile != null
                ? pendingUpdateApkFile
                : new File(getCacheDir(), UPDATE_APK_FILENAME);
            if (apkToInstall.exists()) {
                resumedIntoPendingInstall = true;
                pendingInstallAfterPermission = false;
                launchPendingApkInstall(apkToInstall);
            }
        }
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().addJavascriptInterface(new AndroidFcmBridge(), "AndroidFCM");
                getBridge().getWebView().addJavascriptInterface(new PortalAuthBridge(), "PortalAuth");
                getBridge().getWebView().addJavascriptInterface(new PortalUpdateBridge(), "PortalUpdate");
                final boolean skipUpdateRecheck = resumedIntoPendingInstall;
                getBridge().getWebView().post(() -> {
                    try {
                        String cmd = "if (typeof syncMobileDeviceSubscriptions === 'function') { syncMobileDeviceSubscriptions(); }"
                            + (skipUpdateRecheck ? "" : "if (typeof checkForPortalUpdates === 'function') { checkForPortalUpdates(); }");
                        getBridge().getWebView().evaluateJavascript(cmd, null);
                    } catch (Exception ignored) {}
                });
                dispatchPendingNotificationToWebView();
                dispatchPendingAuthCallbackToWebView();
            }
        } catch (Exception ignored) {}
    }
}
