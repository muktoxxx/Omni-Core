package app.omnicore.mobile;

import android.app.AppOpsManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Process;
import android.provider.Settings;
import android.provider.Telephony;
import android.text.TextUtils;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Focus Shield state, kept entirely on-device in SharedPreferences.
 *
 * Privacy contract: the only thing ever recorded about other apps is their
 * package name (plus the label Android shows for it) and when the shield
 * paused them. No screen content, no notifications, no usage history beyond
 * the attempt log the user can inspect and clear from the app.
 */
final class ShieldStore {

    static final String PREFS = "omnicore_shield";

    private static final String KEY_SHIELDED = "shielded_packages";
    private static final String KEY_TASK_TITLE = "session_task_title";
    private static final String KEY_ENDS_AT = "session_ends_at";
    private static final String KEY_HARD_MODE = "session_hard_mode";
    private static final String KEY_EARNED = "session_earned_minutes";
    private static final String KEY_PASSES = "session_passes"; // {package: untilEpochMs}
    private static final String KEY_ATTEMPTS = "attempt_log"; // JSON array, newest last

    /** Keep the log bounded; oldest entries drop off. */
    static final int MAX_ATTEMPTS = 500;
    /** One "open anyway" pass. */
    static final int PASS_MINUTES = 5;

    private ShieldStore() {}

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // ------------------------------------------------------------ permissions

    /** Usage access is an app-op the user grants in Settings, not a runtime permission. */
    static boolean hasUsageAccess(Context ctx) {
        AppOpsManager ops = (AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
        if (ops == null) return false;
        int mode = ops.checkOpNoThrow(
            AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.getPackageName());
        return mode == AppOpsManager.MODE_ALLOWED;
    }

    static boolean hasOverlay(Context ctx) {
        return Settings.canDrawOverlays(ctx);
    }

    // ------------------------------------------------------------ shielded set

    static Set<String> shieldedPackages(Context ctx) {
        return new HashSet<>(prefs(ctx).getStringSet(KEY_SHIELDED, new HashSet<>()));
    }

    /** Stores the set with always-allowed packages filtered out. Returns what was stored. */
    static Set<String> setShieldedPackages(Context ctx, List<String> packages) {
        Set<String> allowed = alwaysAllowedPackages(ctx);
        Set<String> stored = new HashSet<>();
        for (String pkg : packages) {
            if (pkg != null && !pkg.trim().isEmpty() && !allowed.contains(pkg.trim())) {
                stored.add(pkg.trim());
            }
        }
        prefs(ctx).edit().putStringSet(KEY_SHIELDED, stored).apply();
        return stored;
    }

    /**
     * Packages the shield must never pause, whatever the user picked:
     * OmniCore itself, the dialer / in-call UI, messages, Settings, the
     * launcher, the keyboard, and core system UI. Calls are never blocked.
     */
    static Set<String> alwaysAllowedPackages(Context ctx) {
        Set<String> allowed = new HashSet<>();
        allowed.add(ctx.getPackageName());
        // Core system surfaces (names are stable AOSP packages; OEM extras are
        // covered by resolving the roles below).
        allowed.add("android");
        allowed.add("com.android.systemui");
        allowed.add("com.android.settings");
        allowed.add("com.android.emergency");
        allowed.add("com.android.server.telecom");
        allowed.add("com.android.incallui");
        allowed.add("com.google.android.dialer");
        allowed.add("com.android.dialer");
        allowed.add("com.google.android.apps.messaging");
        allowed.add("com.android.mms");
        allowed.add("com.android.messaging");

        PackageManager pm = ctx.getPackageManager();
        // Whatever currently fills the home / dialer roles on this phone.
        addResolved(pm, allowed, new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME));
        addResolved(pm, allowed, new Intent(Intent.ACTION_DIAL));
        addResolved(pm, allowed, new Intent(Intent.ACTION_CALL_BUTTON));
        try {
            String sms = Telephony.Sms.getDefaultSmsPackage(ctx);
            if (sms != null) allowed.add(sms);
        } catch (Exception ignored) { /* no telephony on this device */ }
        // The current keyboard: pausing it mid-typing would trap the user.
        String ime = Settings.Secure.getString(
            ctx.getContentResolver(), Settings.Secure.DEFAULT_INPUT_METHOD);
        if (!TextUtils.isEmpty(ime)) {
            ComponentName component = ComponentName.unflattenFromString(ime);
            if (component != null) allowed.add(component.getPackageName());
        }
        return allowed;
    }

    private static void addResolved(PackageManager pm, Set<String> into, Intent intent) {
        try {
            for (ResolveInfo info : pm.queryIntentActivities(intent, 0)) {
                if (info.activityInfo != null) into.add(info.activityInfo.packageName);
            }
        } catch (Exception ignored) { /* role not present on this device */ }
    }

    static String labelFor(Context ctx, String packageName) {
        try {
            PackageManager pm = ctx.getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(packageName, 0)).toString();
        } catch (Exception e) {
            return packageName;
        }
    }

    // ---------------------------------------------------------------- session

    static void startSession(Context ctx, String taskTitle, int minutes, boolean hardMode, int earnedMinutes) {
        long endsAt = System.currentTimeMillis() + Math.max(1, minutes) * 60_000L;
        prefs(ctx).edit()
            .putString(KEY_TASK_TITLE, taskTitle == null ? "" : taskTitle)
            .putLong(KEY_ENDS_AT, endsAt)
            .putBoolean(KEY_HARD_MODE, hardMode)
            .putInt(KEY_EARNED, Math.max(0, earnedMinutes))
            .putString(KEY_PASSES, "{}")
            .apply();
    }

    static void endSession(Context ctx) {
        prefs(ctx).edit()
            .remove(KEY_TASK_TITLE)
            .remove(KEY_ENDS_AT)
            .remove(KEY_HARD_MODE)
            .remove(KEY_EARNED)
            .remove(KEY_PASSES)
            .apply();
    }

    static boolean sessionActive(Context ctx) {
        return sessionEndsAt(ctx) > System.currentTimeMillis();
    }

    static long sessionEndsAt(Context ctx) {
        return prefs(ctx).getLong(KEY_ENDS_AT, 0L);
    }

    static String taskTitle(Context ctx) {
        return prefs(ctx).getString(KEY_TASK_TITLE, "");
    }

    static boolean hardMode(Context ctx) {
        return prefs(ctx).getBoolean(KEY_HARD_MODE, false);
    }

    static int earnedMinutes(Context ctx) {
        return prefs(ctx).getInt(KEY_EARNED, 0);
    }

    /** Deducts up to {@code minutes} from the earned balance; returns what was spent. */
    static synchronized int spendEarned(Context ctx, int minutes) {
        int balance = earnedMinutes(ctx);
        int spent = Math.min(balance, Math.max(0, minutes));
        if (spent > 0) prefs(ctx).edit().putInt(KEY_EARNED, balance - spent).apply();
        return spent;
    }

    // ------------------------------------------------------------------ passes

    /** Grants one package a pass until {@code untilEpochMs} (an "open anyway"). */
    static synchronized void grantPass(Context ctx, String packageName, long untilEpochMs) {
        JSONObject passes = readPasses(ctx);
        try {
            passes.put(packageName, untilEpochMs);
        } catch (JSONException ignored) { /* package names are plain strings */ }
        prefs(ctx).edit().putString(KEY_PASSES, passes.toString()).apply();
    }

    static boolean hasPass(Context ctx, String packageName) {
        return readPasses(ctx).optLong(packageName, 0L) > System.currentTimeMillis();
    }

    private static JSONObject readPasses(Context ctx) {
        try {
            return new JSONObject(prefs(ctx).getString(KEY_PASSES, "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    // -------------------------------------------------------------- attempt log

    /**
     * Appends one attempt. Actions: "paused" (pause screen shown),
     * "back_to_task", "opened_earned", "opened_intention", "hard_blocked"
     * (hard-mode bounce), "emergency_exit".
     */
    static synchronized void logAttempt(Context ctx, String packageName, String action, int earnedSpent) {
        JSONArray log = readAttempts(ctx);
        JSONObject entry = new JSONObject();
        try {
            entry.put("packageName", packageName);
            entry.put("label", labelFor(ctx, packageName));
            entry.put("at", System.currentTimeMillis());
            entry.put("action", action);
            entry.put("taskTitle", taskTitle(ctx));
            entry.put("earnedSpent", earnedSpent);
        } catch (JSONException ignored) { /* all values are JSON-safe */ }
        log.put(entry);
        while (log.length() > MAX_ATTEMPTS) log.remove(0);
        prefs(ctx).edit().putString(KEY_ATTEMPTS, log.toString()).apply();
    }

    static JSONArray readAttempts(Context ctx) {
        try {
            return new JSONArray(prefs(ctx).getString(KEY_ATTEMPTS, "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }

    static void clearAttempts(Context ctx) {
        prefs(ctx).edit().remove(KEY_ATTEMPTS).apply();
    }

    /** Launchable apps for the picker, minus anything always allowed. Sorted by label. */
    static List<String[]> launchableApps(Context ctx) {
        Set<String> allowed = alwaysAllowedPackages(ctx);
        Intent intent = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> resolved = ctx.getPackageManager().queryIntentActivities(intent, 0);
        Set<String> seen = new HashSet<>();
        List<String[]> apps = new ArrayList<>();
        for (ResolveInfo info : resolved) {
            if (info.activityInfo == null) continue;
            String pkg = info.activityInfo.packageName;
            if (allowed.contains(pkg) || !seen.add(pkg)) continue;
            CharSequence label = info.loadLabel(ctx.getPackageManager());
            apps.add(new String[] { pkg, label == null ? pkg : label.toString() });
        }
        apps.sort((a, b) -> a[1].compareToIgnoreCase(b[1]));
        return apps;
    }
}
