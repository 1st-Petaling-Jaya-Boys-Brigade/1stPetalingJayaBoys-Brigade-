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
import android.os.SystemClock;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import com.getcapacitor.BridgeActivity;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.ByteArrayOutputStream;
import java.io.File;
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
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int PERMISSION_REQUEST_POST_NOTIFICATIONS = 101;
    private static final String RELEASE_DOWNLOAD_PREFIX = "https://github.com/1st-Petaling-Jaya-Boys-Brigade/1stPetalingJayaBoys-Brigade-/releases/download/";
    private static final String DEFAULT_APK_MANIFEST_URL = RELEASE_DOWNLOAD_PREFIX + "v1.0.0/app-version.json";
    private static final String CAP_WEBVIEW_PREFS_NAME = "CapWebViewSettings";
    private static final String CAP_SERVER_PATH_KEY = "serverBasePath";
    private static final String OTA_PREFS_NAME = "bb_portal_ota_v1";
    private static final String OTA_ROOT_DIR = "portal-ota";
    private static final String OTA_BUNDLE_FILENAME = "portal-web-bundle.zip";
    private static final long MAX_UPDATE_BUNDLE_BYTES = 48L * 1024L * 1024L;
    private static final long MAX_EXTRACTED_BUNDLE_BYTES = 64L * 1024L * 1024L;
    private static final int MAX_EXTRACTED_ENTRIES = 2048;
    private volatile String pendingNotificationRouteJson = null;
    private volatile String pendingAuthCallbackHash = null;
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean updateDownloadInProgress = new AtomicBoolean(false);
    private final BackNavigation backNavigation = new BackNavigation();
    private View backExitHint;
    private final Runnable dismissBackExitHint = this::hideBackExitHint;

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

    private String getActiveCapServerPath() {
        try {
            SharedPreferences capPrefs = getSharedPreferences(CAP_WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE);
            String path = capPrefs.getString(CAP_SERVER_PATH_KEY, "");
            return path != null ? path.trim() : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private void ensureOtaServerPathHealthy() {
        try {
            String serverPath = getActiveCapServerPath();
            if (serverPath.isEmpty()) return;
            File dir = new File(serverPath);
            File indexFile = new File(dir, "index.html");
            if (!dir.isDirectory() || !indexFile.isFile() || indexFile.length() <= 0L) {
                SharedPreferences capPrefs = getSharedPreferences(CAP_WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE);
                capPrefs.edit().putString(CAP_SERVER_PATH_KEY, "").apply();
                SharedPreferences otaPrefs = getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE);
                otaPrefs.edit().clear().apply();
            }
        } catch (Exception ignored) {}
    }

    private JSONObject readEffectiveBundleState(PackageInfo apkInfo) {
        long apkCode = extractVersionCode(apkInfo);
        String apkName = apkInfo != null && apkInfo.versionName != null ? apkInfo.versionName : "1.0";
        long effectiveCode = apkCode;
        String effectiveName = apkName;
        String activeSha = "";
        String activePath = "";
        boolean otaActive = false;

        try {
            String serverPath = getActiveCapServerPath();
            SharedPreferences otaPrefs = getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE);
            long forApkCode = otaPrefs.getLong("applied_for_apk_code", 0L);
            long bundleCode = otaPrefs.getLong("applied_bundle_code", 0L);
            String bundleName = otaPrefs.getString("applied_bundle_name", "");
            String bundleSha = otaPrefs.getString("applied_bundle_sha", "");
            String bundlePath = otaPrefs.getString("applied_bundle_path", "");

            if (forApkCode == apkCode
                && bundleCode > apkCode
                && !bundlePath.isEmpty()
                && bundlePath.equals(serverPath)
                && new File(bundlePath, "index.html").isFile()) {
                effectiveCode = bundleCode;
                if (bundleName != null && !bundleName.trim().isEmpty()) {
                    effectiveName = bundleName.trim();
                }
                activeSha = bundleSha != null ? bundleSha : "";
                activePath = bundlePath;
                otaActive = true;
            }
        } catch (Exception ignored) {}

        JSONObject state = new JSONObject();
        try {
            state.put("versionCode", effectiveCode);
            state.put("versionName", effectiveName);
            state.put("nativeVersionCode", apkCode);
            state.put("nativeVersionName", apkName);
            state.put("activeBundleSha", activeSha);
            state.put("activePath", activePath);
            state.put("otaActive", otaActive);
        } catch (Exception ignored) {}
        return state;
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
            if (message != null && !message.isEmpty()) obj.put("message", message);
            dispatchUpdateCallback("handleNativeAppUpdateProgress", obj);
        } catch (Exception ignored) {}
    }

    private void deleteDirectoryRecursive(File target) {
        if (target == null || !target.exists()) return;
        File[] children = target.listFiles();
        if (children != null) {
            for (File child : children) {
                if (child.isDirectory()) {
                    deleteDirectoryRecursive(child);
                } else {
                    //noinspection ResultOfMethodCallIgnored
                    child.delete();
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private void cleanupObsoleteOtaDirectories(String keepPath) {
        try {
            File partZip = new File(getCacheDir(), OTA_BUNDLE_FILENAME + ".part");
            if (partZip.exists() && !updateDownloadInProgress.get()) {
                //noinspection ResultOfMethodCallIgnored
                partZip.delete();
            }
            File zipFile = new File(getCacheDir(), OTA_BUNDLE_FILENAME);
            if (zipFile.exists() && !updateDownloadInProgress.get()) {
                //noinspection ResultOfMethodCallIgnored
                zipFile.delete();
            }
            File otaRoot = new File(getFilesDir(), OTA_ROOT_DIR);
            File[] dirs = otaRoot.listFiles();
            if (dirs != null) {
                String canonicalKeep = (keepPath != null && !keepPath.isEmpty()) ? new File(keepPath).getCanonicalPath() : "";
                for (File dir : dirs) {
                    String canonicalDir = dir.getCanonicalPath();
                    if (!canonicalDir.equals(canonicalKeep)) {
                        deleteDirectoryRecursive(dir);
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private boolean isForbiddenBundleEntryName(String rawName) {
        if (rawName == null) return true;
        String normalized = rawName.replace('\\', '/').trim();
        if (normalized.isEmpty() || normalized.startsWith("/") || normalized.contains("..")) {
            return true;
        }
        String lower = normalized.toLowerCase(Locale.ROOT);
        return lower.endsWith(".apk")
            || lower.endsWith(".dex")
            || lower.endsWith(".jar")
            || lower.endsWith(".so")
            || lower.endsWith(".exe")
            || lower.endsWith(".dll")
            || lower.endsWith(".bat")
            || lower.endsWith(".sh");
    }

    private void extractVerifiedWebBundle(File zipFile, File destDir) throws Exception {
        deleteDirectoryRecursive(destDir);
        if (!destDir.mkdirs() && !destDir.isDirectory()) {
            throw new java.io.IOException("Failed to create OTA target directory");
        }
        String destCanonical = destDir.getCanonicalPath();
        String canonicalRoot = destCanonical + File.separator;
        int entryCount = 0;
        long totalExtractedBytes = 0L;

        try (ZipInputStream zis = new ZipInputStream(new java.io.BufferedInputStream(new java.io.FileInputStream(zipFile)))) {
            ZipEntry entry;
            byte[] buf = new byte[16384];
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                String trimmedName = name != null ? name.replace('\\', '/').trim() : "";
                if (".".equals(trimmedName) || "./".equals(trimmedName)) {
                    zis.closeEntry();
                    continue;
                }
                if (trimmedName.startsWith("./")) {
                    trimmedName = trimmedName.substring(2);
                }
                if (isForbiddenBundleEntryName(trimmedName)) {
                    throw new SecurityException("Blocked unsafe bundle entry");
                }
                entryCount++;
                if (entryCount > MAX_EXTRACTED_ENTRIES) {
                    throw new java.io.IOException("Bundle contains too many entries");
                }

                File outFile = new File(destDir, trimmedName);
                String canonicalOut = outFile.getCanonicalPath();
                if (!canonicalOut.equals(destCanonical) && !canonicalOut.startsWith(canonicalRoot)) {
                    throw new SecurityException("Zip path traversal detected");
                }

                if (entry.isDirectory()) {
                    if (!outFile.mkdirs() && !outFile.isDirectory()) {
                        throw new java.io.IOException("Failed creating bundle directory");
                    }
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
                        throw new java.io.IOException("Failed creating bundle parent directory");
                    }
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        int n;
                        while ((n = zis.read(buf)) > 0) {
                            totalExtractedBytes += n;
                            if (totalExtractedBytes > MAX_EXTRACTED_BUNDLE_BYTES) {
                                throw new java.io.IOException("Bundle exceeded extracted size limit");
                            }
                            fos.write(buf, 0, n);
                        }
                    }
                }
                zis.closeEntry();
            }
        }

        File indexFile = new File(destDir, "index.html");
        if (!indexFile.isFile() || indexFile.length() <= 0L) {
            deleteDirectoryRecursive(destDir);
            throw new java.io.IOException("Update bundle missing index.html");
        }
    }

    private void applyExtractedWebBundle(File bundleDir, long apkCode, long versionCode, String versionName, String bundleSha) {
        final String path = bundleDir.getAbsolutePath();
        SharedPreferences capPrefs = getSharedPreferences(CAP_WEBVIEW_PREFS_NAME, Context.MODE_PRIVATE);
        capPrefs.edit().putString(CAP_SERVER_PATH_KEY, path).apply();

        SharedPreferences otaPrefs = getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE);
        otaPrefs.edit()
            .putLong("applied_for_apk_code", apkCode)
            .putLong("applied_bundle_code", versionCode)
            .putString("applied_bundle_name", versionName)
            .putString("applied_bundle_sha", bundleSha)
            .putString("applied_bundle_path", path)
            .apply();

        emitUpdateProgress("applied", 100, 1L, 1L, "Update applied! Opening latest version...");
        cleanupObsoleteOtaDirectories(path);

        runOnUiThread(() -> {
            try {
                if (getBridge() != null) {
                    getBridge().setServerBasePath(path);
                }
            } catch (Exception e) {
                emitUpdateProgress("error", 0, 0L, 0L, "Could not reload into the updated bundle. Restart the app.");
            }
        });
    }

    public final class PortalUpdateBridge {
        @JavascriptInterface
        public String getInstalledAppInfo() {
            try {
                PackageInfo info = getInstalledPackageInfo();
                JSONObject obj = readEffectiveBundleState(info);
                obj.put("packageName", getPackageName());
                return obj.toString();
            } catch (Exception e) {
                return "{\"versionCode\":1,\"versionName\":\"1.0\",\"nativeVersionCode\":1,\"nativeVersionName\":\"1.0\",\"otaActive\":false,\"packageName\":\"org.firstpjbb.portal\"}";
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
                    JSONObject installedState = readEffectiveBundleState(info);
                    long effectiveCode = installedState.optLong("versionCode", 1L);
                    String effectiveName = installedState.optString("versionName", "1.0");
                    long nativeCode = installedState.optLong("nativeVersionCode", 1L);
                    String activePath = installedState.optString("activePath", "");
                    resObj.put("installedVersionCode", effectiveCode);
                    resObj.put("installedVersionName", effectiveName);
                    resObj.put("nativeVersionCode", nativeCode);
                    resObj.put("otaActive", installedState.optBoolean("otaActive", false));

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
                        long minNative = manifest.optLong("minNativeVersionCode", manifest.optLong("minSupportedVersionCode", 1106L));
                        String remoteName = manifest.optString("versionName", "");
                        String apkUrl = manifest.optString("apkUrl", RELEASE_DOWNLOAD_PREFIX + "v1.0.0/app-release.apk");
                        String bundleUrl = manifest.optString("bundleUrl", "");
                        String bundleSha256 = manifest.optString("bundleSha256", "");
                        long bundleSizeBytes = manifest.optLong("bundleSizeBytes", 0L);
                        boolean needsNativeUpgrade = nativeCode < minNative || bundleUrl.isEmpty();
                        boolean updateAvailable = remoteCode > effectiveCode || nativeCode < minNative;

                        if (!updateAvailable) {
                            cleanupObsoleteOtaDirectories(activePath);
                        }

                        resObj.put("ok", true);
                        resObj.put("available", updateAvailable);
                        resObj.put("mandatory", updateAvailable && manifest.optBoolean("mandatory", true));
                        resObj.put("updateKind", needsNativeUpgrade ? "native-store" : "ota-bundle");
                        resObj.put("remoteVersionCode", remoteCode);
                        resObj.put("remoteVersionName", remoteName);
                        resObj.put("minNativeVersionCode", minNative);
                        resObj.put("portalVersion", manifest.optString("portalVersion", ""));
                        resObj.put("commitSha", manifest.optString("commitSha", ""));
                        resObj.put("apkUrl", apkUrl);
                        resObj.put("bundleUrl", bundleUrl);
                        resObj.put("bundleSha256", bundleSha256);
                        resObj.put("bundleSizeBytes", bundleSizeBytes);
                        resObj.put("sizeBytes", bundleSizeBytes > 0L ? bundleSizeBytes : manifest.optLong("sizeBytes", 0L));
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
        public boolean downloadAndApplyBundleUpdate(String bundleUrl, String expectedSha256, long targetVersionCode, String targetVersionName) {
            final String cleanUrl = bundleUrl != null ? bundleUrl.trim() : "";
            final String cleanSha = expectedSha256 != null ? expectedSha256.trim().toLowerCase(Locale.ROOT) : "";
            final String cleanVerName = (targetVersionName != null && !targetVersionName.trim().isEmpty())
                ? targetVersionName.trim()
                : ("1.0." + targetVersionCode);

            if (!cleanUrl.startsWith(RELEASE_DOWNLOAD_PREFIX)) {
                emitUpdateProgress("error", 0, 0L, 0L, "Invalid update bundle URL.");
                return false;
            }
            if (!cleanSha.matches("^[a-f0-9]{64}$")) {
                emitUpdateProgress("error", 0, 0L, 0L, "Missing or invalid update checksum.");
                return false;
            }
            if (targetVersionCode < 1L) {
                emitUpdateProgress("error", 0, 0L, 0L, "Invalid update target version.");
                return false;
            }
            if (!updateDownloadInProgress.compareAndSet(false, true)) {
                return true;
            }

            updateExecutor.execute(() -> {
                File partZip = new File(getCacheDir(), OTA_BUNDLE_FILENAME + ".part");
                File stagingDir = new File(getFilesDir(), OTA_ROOT_DIR + File.separator + "staging-" + targetVersionCode);
                String folderTag = "v" + targetVersionCode + "-" + cleanSha.substring(0, 8);
                File finalDir = new File(getFilesDir(), OTA_ROOT_DIR + File.separator + folderTag);

                try {
                    long apkCode = extractVersionCode(getInstalledPackageInfo());
                    if (new File(finalDir, "index.html").isFile()) {
                        emitUpdateProgress("applying", 100, 1L, 1L, "Installing verified update...");
                        applyExtractedWebBundle(finalDir, apkCode, targetVersionCode, cleanVerName, cleanSha);
                        return;
                    }

                    emitUpdateProgress("downloading", 0, 0L, 0L, "Downloading update...");
                    HttpURLConnection conn = openReleaseConnection(appendCacheBuster(cleanUrl), 15000, 30000);
                    try {
                        int status = conn.getResponseCode();
                        if (status < 200 || status >= 300) {
                            emitUpdateProgress("error", 0, 0L, 0L, "Download failed (HTTP " + status + "). Please retry.");
                            return;
                        }
                        long totalBytes = conn.getContentLengthLong();
                        if (totalBytes > MAX_UPDATE_BUNDLE_BYTES) {
                            emitUpdateProgress("error", 0, 0L, totalBytes, "Update bundle exceeded size limit.");
                            return;
                        }
                        if (partZip.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            partZip.delete();
                        }

                        MessageDigest digest = MessageDigest.getInstance("SHA-256");
                        long downloaded = 0L;
                        long lastEmitMs = 0L;
                        try (InputStream in = conn.getInputStream();
                             FileOutputStream out = new FileOutputStream(partZip)) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) > 0) {
                                downloaded += n;
                                if (downloaded > MAX_UPDATE_BUNDLE_BYTES) {
                                    throw new java.io.IOException("Update bundle exceeded size limit");
                                }
                                out.write(buf, 0, n);
                                digest.update(buf, 0, n);

                                long now = System.currentTimeMillis();
                                if (now - lastEmitMs >= 140L) {
                                    lastEmitMs = now;
                                    int pct = totalBytes > 0 ? (int) Math.min(95L, (downloaded * 95L) / totalBytes) : -1;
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

                        if (!cleanSha.equals(actualSha)) {
                            //noinspection ResultOfMethodCallIgnored
                            partZip.delete();
                            emitUpdateProgress("error", 0, downloaded, totalBytes, "Update checksum verification failed. Please retry.");
                            return;
                        }

                        emitUpdateProgress("applying", 96, downloaded, totalBytes, "Installing update...");
                        extractVerifiedWebBundle(partZip, stagingDir);
                        //noinspection ResultOfMethodCallIgnored
                        partZip.delete();

                        deleteDirectoryRecursive(finalDir);
                        if (!stagingDir.renameTo(finalDir)) {
                            deleteDirectoryRecursive(stagingDir);
                            emitUpdateProgress("error", 0, downloaded, totalBytes, "Could not finalize update files on device.");
                            return;
                        }

                        applyExtractedWebBundle(finalDir, apkCode, targetVersionCode, cleanVerName, cleanSha);
                    } finally {
                        conn.disconnect();
                    }
                } catch (Exception e) {
                    if (partZip.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        partZip.delete();
                    }
                    deleteDirectoryRecursive(stagingDir);
                    emitUpdateProgress("error", 0, 0L, 0L, "Update failed. Check your connection and retry.");
                } finally {
                    updateDownloadInProgress.set(false);
                }
            });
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

    private void hideBackExitHint() {
        if (backExitHint != null) {
            backExitHint.removeCallbacks(dismissBackExitHint);
            backExitHint.setVisibility(View.GONE);
        }
    }

    private void registerPortalBackHandler() {
        ViewGroup content = findViewById(android.R.id.content);
        backExitHint = getLayoutInflater().inflate(R.layout.portal_back_exit_hint, content, false);
        content.addView(backExitHint);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() == null ? null : getBridge().getWebView();
                BackNavigation.Action action = backNavigation.press(
                    webView != null && webView.canGoBack(), SystemClock.uptimeMillis());
                switch (action) {
                    case GO_BACK:
                        hideBackExitHint();
                        webView.goBack();
                        break;
                    case SHOW_EXIT_HINT:
                        backExitHint.removeCallbacks(dismissBackExitHint);
                        backExitHint.setVisibility(View.VISIBLE);
                        backExitHint.postDelayed(dismissBackExitHint, BackNavigation.EXIT_WINDOW_MS);
                        break;
                    case EXIT:
                        hideBackExitHint();
                        setEnabled(false);
                        try {
                            getOnBackPressedDispatcher().onBackPressed();
                        } finally {
                            setEnabled(true);
                        }
                        break;
                }
            }
        });
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        ensureOtaServerPathHealthy();
        registerPlugin(PortalGooglePlugin.class);
        super.onCreate(savedInstanceState);
        registerPortalBackHandler();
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
                cleanupObsoleteOtaDirectories(getActiveCapServerPath());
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
        backNavigation.reset();
        hideBackExitHint();
        setIntent(intent);
        captureNotificationIntent(intent);
        captureAuthCallbackIntent(intent);
        dispatchPendingNotificationToWebView();
        dispatchPendingAuthCallbackToWebView();
    }

    @Override
    public void onPause() {
        backNavigation.reset();
        hideBackExitHint();
        super.onPause();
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
        try {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().addJavascriptInterface(new AndroidFcmBridge(), "AndroidFCM");
                getBridge().getWebView().addJavascriptInterface(new PortalAuthBridge(), "PortalAuth");
                getBridge().getWebView().addJavascriptInterface(new PortalUpdateBridge(), "PortalUpdate");
                getBridge().getWebView().post(() -> {
                    try {
                        String cmd = "if (typeof syncMobileDeviceSubscriptions === 'function') { syncMobileDeviceSubscriptions(); }"
                            + "if (typeof checkForPortalUpdates === 'function') { checkForPortalUpdates(); }";
                        getBridge().getWebView().evaluateJavascript(cmd, null);
                    } catch (Exception ignored) {}
                });
                dispatchPendingNotificationToWebView();
                dispatchPendingAuthCallbackToWebView();
            }
        } catch (Exception ignored) {}
    }
}
