package app.omnicore.mobile;

import android.Manifest;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import androidx.activity.result.ActivityResult;

import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Small native bridge for the things a WebView can't do:
 *  - syncWidget: store today's summary for the home-screen widgets and refresh them
 *  - consumeLaunch: deep link / share-target / shortcut that opened the app
 *  - startSpeech: on-device speech recognition (no keys, nothing uploaded)
 */
@CapacitorPlugin(
    name = "OmniNative",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone"),
        @Permission(strings = {
            "android.permission.health.READ_STEPS",
            "android.permission.health.READ_ACTIVE_CALORIES_BURNED",
            "android.permission.health.READ_TOTAL_CALORIES_BURNED",
            "android.permission.health.READ_EXERCISE",
            "android.permission.health.READ_SLEEP",
            "android.permission.health.READ_HEART_RATE",
            "android.permission.health.READ_WEIGHT",
            "android.permission.health.READ_HYDRATION",
            "android.permission.health.READ_DISTANCE",
        }, alias = "health")
    }
)
public class OmniNativePlugin extends Plugin {

    public static final String WIDGET_PREFS = "omnicore_widget";
    public static final String LAUNCH_PREFS = "omnicore_launch";
    public static final String CONNECTION_PREFS = "omnicore_connection";

    /** Installed APK version, so Settings can compare app vs latest release. */
    @PluginMethod
    public void getAppInfo(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            android.content.pm.PackageInfo info = getContext().getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            ret.put("version", info.versionName);
            ret.put("versionCode", info.getLongVersionCode());
        } catch (Exception e) {
            ret.put("version", "");
        }
        call.resolve(ret);
    }

    /** Health Connect state: available (Android 14+) and permission granted. */
    @PluginMethod
    public void healthStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("available", Build.VERSION.SDK_INT >= 34);
        ret.put("granted", Build.VERSION.SDK_INT >= 34
            && getPermissionState("health") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    /** Ask for Health Connect read permissions (system sheet). */
    @PluginMethod
    public void requestHealthPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT < 34) {
            JSObject ret = new JSObject();
            ret.put("available", false); ret.put("granted", false);
            call.resolve(ret); return;
        }
        if (getPermissionState("health") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("available", true); ret.put("granted", true);
            call.resolve(ret); return;
        }
        requestPermissionForAlias("health", call, "healthPermissionCallback");
    }

    @PermissionCallback
    private void healthPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("available", true);
        ret.put("granted", getPermissionState("health") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    /** Last 14 days from Health Connect, aggregated per day as JSON. */
    @PluginMethod
    public void readHealth(PluginCall call) {
        if (Build.VERSION.SDK_INT < 34) {
            call.reject("Health Connect needs Android 14 or newer in this app.");
            return;
        }
        HealthBridge.read(getContext(), (days, error) -> {
            if (error != null) { call.reject(error); return; }
            JSObject ret = new JSObject();
            ret.put("daysJson", days != null ? days.toString() : "[]");
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void syncWidget(PluginCall call) {
        String json = call.getString("json", "{}");
        Context ctx = getContext();
        ctx.getSharedPreferences(WIDGET_PREFS, Context.MODE_PRIVATE).edit().putString("json", json).apply();
        AppWidgetManager manager = AppWidgetManager.getInstance(ctx);
        for (Class<?> provider : new Class<?>[] { TodayWidgetProvider.class, QuickAddWidgetProvider.class }) {
            int[] ids = manager.getAppWidgetIds(new ComponentName(ctx, provider));
            if (ids.length > 0) {
                Intent update = new Intent(ctx, provider);
                update.setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE);
                update.putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids);
                ctx.sendBroadcast(update);
            }
        }
        call.resolve();
    }

    /** Web theme changed: repaint the Android status/nav bars to match. */
    @PluginMethod
    public void setSystemBars(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        getActivity().runOnUiThread(() -> {
            if (getActivity() instanceof MainActivity) {
                ((MainActivity) getActivity()).applySystemBars(dark);
            }
        });
        call.resolve();
    }

    /**
     * Password-manager save prompt via Jetpack Credential Manager.
     * The system picker shows the user's own manager (Samsung Pass, Proton
     * Pass, Norton, Google, …). No manager available: resolves
     * saved=false and WebView autofill hints are the fallback.
     */
    @PluginMethod
    public void savePasswordCredential(PluginCall call) {
        String username = call.getString("username", "");
        String password = call.getString("password", "");
        if (username == null || username.isEmpty()
                || password == null || password.isEmpty()) {
            JSObject ret = new JSObject(); ret.put("saved", false); call.resolve(ret); return;
        }
        getActivity().runOnUiThread(() ->
            CredentialBridge.save(getActivity(), username, password, saved ->
                getActivity().runOnUiThread(() -> {
                    JSObject ret = new JSObject(); ret.put("saved", saved); call.resolve(ret);
                })));
    }

    /** Saved-password picker via Credential Manager; resolves {} if none. */
    @PluginMethod
    public void getPasswordCredential(PluginCall call) {
        getActivity().runOnUiThread(() ->
            CredentialBridge.get(getActivity(), cred ->
                getActivity().runOnUiThread(() -> {
                    JSObject ret = new JSObject();
                    if (cred != null) { ret.put("username", cred[0]); ret.put("password", cred[1]); }
                    call.resolve(ret);
                })));
    }

    @PluginMethod
    public void consumeLaunch(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(LAUNCH_PREFS, Context.MODE_PRIVATE);
        JSObject ret = new JSObject();
        // Stale share/deep-link (e.g. sat behind the login wall): ignore it.
        if (System.currentTimeMillis() - prefs.getLong("at", 0) > 10 * 60_000L) {
            prefs.edit().clear().apply();
            call.resolve(ret);
            return;
        }
        String action = prefs.getString("action", null);
        String text = prefs.getString("text", null);
        if (action != null) ret.put("action", action);
        if (text != null) ret.put("text", text);
        prefs.edit().clear().apply();
        call.resolve(ret);
    }

    @PluginMethod
    public void startSpeech(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "speechPermsCallback");
            return;
        }
        listen(call);
    }

    @PermissionCallback
    private void speechPermsCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) listen(call);
        else call.reject("Microphone permission was not granted.");
    }

    private void listen(final PluginCall call) {
        final Context ctx = getContext();
        if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
            call.reject("Speech recognition is not available on this device.");
            return;
        }
        final String language = call.getString("language", Locale.getDefault().toLanguageTag());
        if (getActivity() == null) { call.reject("Speech recognition is not available right now."); return; }
        final java.util.concurrent.atomic.AtomicBoolean settled = new java.util.concurrent.atomic.AtomicBoolean(false);
        getActivity().runOnUiThread(() -> {
          try {
            final SpeechRecognizer recognizer = SpeechRecognizer.createSpeechRecognizer(ctx);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onResults(Bundle results) {
                    if (!settled.compareAndSet(false, true)) return;
                    ArrayList<String> heard = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    recognizer.destroy();
                    if (heard != null && !heard.isEmpty() && !heard.get(0).trim().isEmpty()) {
                        JSObject ret = new JSObject();
                        ret.put("transcript", heard.get(0).trim());
                        call.resolve(ret);
                    } else {
                        call.reject("I didn't catch that — try again.");
                    }
                }
                @Override public void onError(int error) {
                    if (!settled.compareAndSet(false, true)) return;
                    recognizer.destroy();
                    call.reject("Speech recognition failed (error " + error + ").");
                }
                @Override public void onReadyForSpeech(Bundle params) {}
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rmsdB) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onPartialResults(Bundle partialResults) {}
                @Override public void onEvent(int eventType, Bundle params) {}
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            recognizer.startListening(intent);
          } catch (Exception e) {
            if (settled.compareAndSet(false, true)) call.reject("Speech recognition failed to start.");
          }
        });
    }

    // ---- Connection (server + password) mirror, survives WebView storage loss ----
    @PluginMethod
    public void saveConnection(PluginCall call) {
        getContext().getSharedPreferences(CONNECTION_PREFS, Context.MODE_PRIVATE).edit()
            .putString("server", call.getString("server", ""))
            .putString("token", call.getString("token", "")).apply();
        call.resolve();
    }
    @PluginMethod
    public void loadConnection(PluginCall call) {
        SharedPreferences p = getContext().getSharedPreferences(CONNECTION_PREFS, Context.MODE_PRIVATE);
        JSObject ret = new JSObject();
        ret.put("server", p.getString("server", ""));
        ret.put("token", p.getString("token", ""));
        call.resolve(ret);
    }
    @PluginMethod
    public void clearConnection(PluginCall call) {
        getContext().getSharedPreferences(CONNECTION_PREFS, Context.MODE_PRIVATE).edit().clear().apply();
        call.resolve();
    }
    /** Write connection JSON to Downloads (survives uninstall). Contains the password: caller warns. */
    @PluginMethod
    public void exportConnection(PluginCall call) {
        new Thread(() -> {
            try {
                SharedPreferences p = getContext().getSharedPreferences(CONNECTION_PREFS, Context.MODE_PRIVATE);
                JSONObject json = new JSONObject();
                json.put("server", p.getString("server", ""));
                json.put("token", p.getString("token", ""));
                String where = writeToDownloads("omnicore-connection.json", "application/json", json.toString().getBytes("UTF-8"));
                JSObject ret = new JSObject(); ret.put("where", where); call.resolve(ret);
            } catch (Exception e) { call.reject("Could not export the connection file."); }
        }).start();
    }
    /**
     * Read omnicore-connection.json back from Downloads after a reinstall.
     * Note: scoped storage hides the previous install's Downloads file from
     * the reinstalled app, so this often finds nothing after uninstall +
     * reinstall; the web side then falls back to pickConnectionFile().
     * Reject codes let the UI tell missing apart from unreadable.
     */
    @PluginMethod
    public void importConnection(PluginCall call) {
        new Thread(() -> {
            try {
                String text = readFromDownloads("omnicore-connection.json");
                if (text == null) { call.reject("No omnicore-connection.json found in Downloads.", "backup_missing"); return; }
                resolveConnection(call, text);
            } catch (Exception e) { call.reject("Could not read the connection file.", "backup_unreadable"); }
        }).start();
    }

    /** Restore by picking the backup file; picking grants access across reinstalls. */
    @PluginMethod
    public void pickConnectionFile(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "application/json", "text/plain", "application/octet-stream" });
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "connectionFilePicked");
    }

    @ActivityCallback
    private void connectionFilePicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != android.app.Activity.RESULT_OK || data == null || data.getData() == null) {
            call.reject("No file was chosen.", "backup_cancelled");
            return;
        }
        Uri uri = data.getData();
        new Thread(() -> {
            try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
                if (in == null) throw new Exception("no stream");
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192]; int n;
                while ((n = in.read(buf)) > 0) {
                    bos.write(buf, 0, n);
                    if (bos.size() > 1024 * 1024) throw new Exception("too large");
                }
                resolveConnection(call, bos.toString("UTF-8"));
            } catch (Exception e) { call.reject("Could not read the connection file.", "backup_unreadable"); }
        }).start();
    }

    private void resolveConnection(PluginCall call, String text) throws Exception {
        JSONObject json = new JSONObject(text);
        String server = json.optString("server", ""), token = json.optString("token", "");
        if (token.isEmpty()) { call.reject("Could not read the connection file.", "backup_unreadable"); return; }
        getContext().getSharedPreferences(CONNECTION_PREFS, Context.MODE_PRIVATE).edit()
            .putString("server", server).putString("token", token).apply();
        JSObject ret = new JSObject(); ret.put("server", server); ret.put("token", token); call.resolve(ret);
    }

    /** Login screen: is there a connection backup in Downloads to offer? */
    @PluginMethod
    public void hasConnectionBackup(PluginCall call) {
        new Thread(() -> {
            JSObject ret = new JSObject();
            boolean found = false;
            try {
                String text = readFromDownloads("omnicore-connection.json");
                if (text != null) {
                    JSONObject json = new JSONObject(text);
                    found = !json.optString("token", "").isEmpty();
                    ret.put("server", json.optString("server", ""));
                }
            } catch (Exception ignored) {}
            ret.put("found", found);
            call.resolve(ret);
        }).start();
    }

    // ---- In-app APK update: download in background, install without a browser ----
    private File updateDir() { File d = new File(getContext().getCacheDir(), "updates"); d.mkdirs(); return d; }

    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        final String url = call.getString("url", "");
        String name = call.getString("name", "omnicore-update.apk");
        if (!name.endsWith(".apk")) name = "omnicore-update.apk";
        final String fileName = new File(name).getName();
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL u = new URL(url);
                String host = u.getHost();
                if (!"https".equals(u.getProtocol()) || !(host.equals("github.com") || host.endsWith(".githubusercontent.com")))
                    { call.reject("Update download must come from GitHub over https."); return; }
                conn = (HttpURLConnection) u.openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(20000); conn.setReadTimeout(60000);
                conn.setRequestProperty("User-Agent", "OmniCore-Android");
                if (conn.getResponseCode() != 200) { call.reject("Download failed (HTTP " + conn.getResponseCode() + ")."); return; }
                long total = conn.getContentLengthLong();
                File part = new File(updateDir(), fileName + ".part");
                File dest = new File(updateDir(), fileName);
                long done = 0; int lastPct = -1;
                try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                    byte[] buf = new byte[65536]; int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n); done += n;
                        int pct = total > 0 ? (int) (done * 100 / total) : -1;
                        if (pct != lastPct) { lastPct = pct;
                            JSObject ev = new JSObject(); ev.put("percent", pct); ev.put("downloaded", done); ev.put("total", total);
                            notifyListeners("updateProgress", ev);
                        }
                    }
                }
                if (dest.exists()) dest.delete();
                if (!part.renameTo(dest)) { call.reject("Could not save the downloaded update."); return; }
                call.resolve(apkInfo(dest));
            } catch (Exception e) { call.reject("Download failed. Check your connection and try again."); }
            finally { if (conn != null) conn.disconnect(); }
        }).start();
    }

    private JSObject apkInfo(File apk) {
        JSObject ret = new JSObject();
        ret.put("path", apk.getAbsolutePath());
        PackageManager pm = getContext().getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo archive = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        boolean match = false; String version = "";
        if (archive != null) {
            version = archive.versionName == null ? "" : archive.versionName;
            try {
                PackageInfo installed = pm.getPackageInfo(getContext().getPackageName(), flags);
                match = certs(archive).equals(certs(installed)) && !certs(archive).isEmpty();
            } catch (Exception ignored) {}
        }
        ret.put("version", version);
        ret.put("signatureMatch", match);
        ret.put("canInstall", Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls());
        return ret;
    }
    private Set<String> certs(PackageInfo info) {
        Set<String> out = new HashSet<>();
        Signature[] sigs = null;
        if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null)
            sigs = info.signingInfo.hasMultipleSigners() ? info.signingInfo.getApkContentsSigners() : info.signingInfo.getSigningCertificateHistory();
        else sigs = info.signatures;
        if (sigs != null) for (Signature s : sigs) {
            try { byte[] d = MessageDigest.getInstance("SHA-256").digest(s.toByteArray());
                StringBuilder sb = new StringBuilder(); for (byte b : d) sb.append(String.format("%02x", b));
                out.add(sb.toString());
            } catch (Exception ignored) {}
        }
        return out;
    }

    @PluginMethod
    public void installUpdate(PluginCall call) {
        File apk = new File(call.getString("path", ""));
        if (!apk.exists()) { call.reject("The downloaded update is gone. Download it again."); return; }
        Context ctx = getContext();
        JSObject ret = new JSObject();
        if (Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + ctx.getPackageName()));
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(settings);
            ret.put("needsPermission", true); call.resolve(ret); return;
        }
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(intent);
        ret.put("needsPermission", false); call.resolve(ret);
    }

    /** Signature changed: copy APK + connection file to Downloads so they survive uninstall. */
    @PluginMethod
    public void prepareReinstall(PluginCall call) {
        final File apk = new File(call.getString("path", ""));
        new Thread(() -> {
            try {
                if (!apk.exists()) { call.reject("The downloaded update is gone. Download it again."); return; }
                String where = copyToDownloads(apk);
                SharedPreferences p = getContext().getSharedPreferences(CONNECTION_PREFS, Context.MODE_PRIVATE);
                JSONObject json = new JSONObject();
                json.put("server", p.getString("server", "")); json.put("token", p.getString("token", ""));
                writeToDownloads("omnicore-connection.json", "application/json", json.toString().getBytes("UTF-8"));
                JSObject ret = new JSObject(); ret.put("where", where); ret.put("apkName", apk.getName()); call.resolve(ret);
            } catch (Exception e) { call.reject("Could not copy the update to Downloads."); }
        }).start();
    }
    /**
     * Open Android's uninstall screen for this app. Started from the Activity
     * (context + NEW_TASK is silently dropped on some OEM builds) with
     * REQUEST_DELETE_PACKAGES declared. If no uninstaller handles it, fall
     * back to the app's system settings page and say so.
     */
    @PluginMethod
    public void uninstallSelf(PluginCall call) {
        JSObject ret = new JSObject();
        Uri pkg = Uri.parse("package:" + getContext().getPackageName());
        try {
            Intent intent = new Intent(Intent.ACTION_UNINSTALL_PACKAGE, pkg);
            getActivity().startActivity(intent);
            ret.put("opened", "uninstall");
        } catch (Exception e) {
            try {
                Intent intent = new Intent(Intent.ACTION_DELETE, pkg);
                getActivity().startActivity(intent);
                ret.put("opened", "uninstall");
            } catch (Exception e2) {
                Intent settings = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg);
                getActivity().startActivity(settings);
                ret.put("opened", "settings");
            }
        }
        call.resolve(ret);
    }
    /** Delete downloaded APKs (called on launch: a finished install leaves nothing behind). */
    @PluginMethod
    public void cleanupUpdate(PluginCall call) {
        File[] files = updateDir().listFiles();
        if (files != null) for (File f : files) f.delete();
        call.resolve();
    }

    /** Save a web-generated file (export, calendar, backup key…) to Downloads. */
    @PluginMethod
    public void saveToDownloads(PluginCall call) {
        String name = call.getString("name", "omnicore-download");
        String mime = call.getString("mime", "application/octet-stream");
        String base64 = call.getString("base64", "");
        // Name only, never a path the page can aim elsewhere.
        name = new File(name).getName();
        if (name.isEmpty()) { call.reject("No file name."); return; }
        try {
            byte[] bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            JSObject ret = new JSObject();
            ret.put("path", writeToDownloads(name, mime, bytes));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Couldn't save " + name + " to Downloads: " + e.getMessage());
        }
    }

    private String writeToDownloads(String name, String mime, byte[] bytes) throws Exception {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            ContentResolver resolver = ctx.getContentResolver();
            // Replace our previous copy instead of piling up
            // "omnicore-connection (1).json" duplicates that a later restore
            // might read stale. Only rows this install owns are visible.
            try (android.database.Cursor c = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    new String[] { MediaStore.Downloads._ID },
                    MediaStore.Downloads.DISPLAY_NAME + "=?", new String[] { name }, null)) {
                while (c != null && c.moveToNext())
                    resolver.delete(Uri.withAppendedPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        String.valueOf(c.getLong(0))), null, null);
            } catch (Exception ignored) {}
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new Exception("insert failed");
            try (OutputStream out = resolver.openOutputStream(uri)) { out.write(bytes); }
            return "Downloads/" + name;
        }
        File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        dir.mkdirs(); File f = new File(dir, name);
        try (OutputStream out = new FileOutputStream(f)) { out.write(bytes); }
        return f.getAbsolutePath();
    }
    private String copyToDownloads(File apk) throws Exception {
        try (InputStream in = new FileInputStream(apk)) {
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[65536]; int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            return writeToDownloads(apk.getName(), "application/vnd.android.package-archive", bos.toByteArray());
        }
    }
    private String readFromDownloads(String name) throws Exception {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= 29) {
            ContentResolver resolver = ctx.getContentResolver();
            // Newest copy wins if duplicates exist from older versions.
            try (android.database.Cursor c = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    new String[] { MediaStore.Downloads._ID },
                    MediaStore.Downloads.DISPLAY_NAME + "=?", new String[] { name },
                    MediaStore.Downloads.DATE_MODIFIED + " DESC")) {
                if (c == null || !c.moveToFirst()) return null;
                Uri uri = Uri.withAppendedPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI, String.valueOf(c.getLong(0)));
                try (InputStream in = resolver.openInputStream(uri)) {
                    java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                    byte[] buf = new byte[8192]; int n;
                    while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                    return bos.toString("UTF-8");
                }
            }
        }
        File f = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), name);
        if (!f.exists()) return null;
        try (InputStream in = new FileInputStream(f)) {
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toString("UTF-8");
        }
    }
}
