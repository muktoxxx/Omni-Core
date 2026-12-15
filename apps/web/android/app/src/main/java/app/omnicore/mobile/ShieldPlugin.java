package app.omnicore.mobile;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Capacitor bridge for Focus Shield (see docs/FOCUS_SHIELD.md). The web side
 * wrapper is apps/web/src/app/shieldNative.ts; on plain web / Telegram it
 * reports the shield as unavailable instead of calling any of this.
 *
 * Nothing here leaves the phone: attempt entries are handed to the web app,
 * which decides whether to sync them to the user's own OmniCore server.
 */
@CapacitorPlugin(name = "FocusShield")
public class ShieldPlugin extends Plugin {

    @PluginMethod
    public void getShieldStatus(PluginCall call) {
        call.resolve(statusObject());
    }

    @PluginMethod
    public void listLaunchableApps(PluginCall call) {
        JSArray apps = new JSArray();
        for (String[] app : ShieldStore.launchableApps(getContext())) {
            JSObject entry = new JSObject();
            entry.put("packageName", app[0]);
            entry.put("label", app[1]);
            apps.put(entry);
        }
        JSObject ret = new JSObject();
        ret.put("apps", apps);
        call.resolve(ret);
    }

    @PluginMethod
    public void setShieldedApps(PluginCall call) {
        JSArray packages = call.getArray("packages");
        List<String> requested = new ArrayList<>();
        if (packages != null) {
            for (int i = 0; i < packages.length(); i++) {
                String pkg = packages.optString(i, null);
                if (pkg != null) requested.add(pkg);
            }
        }
        Set<String> stored = ShieldStore.setShieldedPackages(getContext(), requested);
        JSObject ret = new JSObject();
        ret.put("packages", new JSArray(stored));
        call.resolve(ret);
    }

    @PluginMethod
    public void getShieldedApps(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("packages", new JSArray(ShieldStore.shieldedPackages(getContext())));
        call.resolve(ret);
    }

    @PluginMethod
    public void startShieldSession(PluginCall call) {
        Context ctx = getContext();
        boolean usage = ShieldStore.hasUsageAccess(ctx);
        boolean overlay = ShieldStore.hasOverlay(ctx);
        if (!usage || !overlay) {
            // Degrade honestly: without usage access we cannot see the
            // shielded app open, and without overlay the pause screen may
            // never appear. The UI sends the user to the right Settings
            // screen via openShieldPermission instead of starting a dud.
            String missing = !usage && !overlay
                ? "usage access and display-over-other-apps"
                : !usage ? "usage access" : "display-over-other-apps";
            call.reject("Focus Shield needs " + missing + " permission first.", "SHIELD_PERMISSION_MISSING");
            return;
        }
        String taskTitle = call.getString("taskTitle", "");
        int minutes = call.getInt("minutes", 25);
        boolean hardMode = call.getBoolean("hardMode", false);
        int earnedMinutes = call.getInt("earnedMinutes", 0);
        ShieldStore.startSession(ctx, taskTitle, minutes, hardMode, earnedMinutes);
        ShieldService.start(ctx);
        call.resolve(statusObject());
    }

    @PluginMethod
    public void stopShieldSession(PluginCall call) {
        ShieldStore.endSession(getContext());
        ShieldService.stop(getContext());
        call.resolve(statusObject());
    }

    @PluginMethod
    public void getShieldAttempts(PluginCall call) {
        JSONArray stored = ShieldStore.readAttempts(getContext());
        JSArray attempts = new JSArray();
        for (int i = 0; i < stored.length(); i++) {
            JSONObject entry = stored.optJSONObject(i);
            if (entry == null) continue;
            JSObject out = new JSObject();
            out.put("packageName", entry.optString("packageName", ""));
            out.put("label", entry.optString("label", ""));
            out.put("at", entry.optLong("at", 0L));
            out.put("action", entry.optString("action", ""));
            out.put("taskTitle", entry.optString("taskTitle", ""));
            out.put("earnedSpent", entry.optInt("earnedSpent", 0));
            attempts.put(out);
        }
        JSObject ret = new JSObject();
        ret.put("attempts", attempts);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearShieldAttempts(PluginCall call) {
        ShieldStore.clearAttempts(getContext());
        call.resolve();
    }

    @PluginMethod
    public void openShieldPermission(PluginCall call) {
        String kind = call.getString("kind", "");
        Context ctx = getContext();
        Intent intent;
        switch (kind == null ? "" : kind) {
            case "usage":
                intent = new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);
                break;
            case "overlay":
                intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + ctx.getPackageName()));
                break;
            case "battery":
                // The exemption list, not a direct request: no extra
                // permission declared, the user flips OmniCore there.
                intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                break;
            default:
                call.reject("Unknown shield permission kind: " + kind);
                return;
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            // Some OEM builds hide these screens; app details is the fallback
            // from which every one of them is reachable.
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + ctx.getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(fallback);
                call.resolve();
            } catch (Exception fallbackError) {
                call.reject("Could not open Android Settings on this device.");
            }
        }
    }

    private JSObject statusObject() {
        Context ctx = getContext();
        boolean running = ShieldStore.sessionActive(ctx);
        JSObject status = new JSObject();
        status.put("available", true);
        status.put("usageAccess", ShieldStore.hasUsageAccess(ctx));
        status.put("overlay", ShieldStore.hasOverlay(ctx));
        status.put("running", running);
        status.put("hardMode", running && ShieldStore.hardMode(ctx));
        status.put("earnedMinutes", running ? ShieldStore.earnedMinutes(ctx) : 0);
        status.put("shieldedCount", ShieldStore.shieldedPackages(ctx).size());
        status.put("sessionEndsAt", running ? ShieldStore.sessionEndsAt(ctx) : 0L);
        status.put("taskTitle", running ? ShieldStore.taskTitle(ctx) : "");
        return status;
    }
}
