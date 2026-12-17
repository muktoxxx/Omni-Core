package app.omnicore.mobile;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Home-screen widgets. Data comes from SharedPreferences written by the app on every
 * sync (OmniNative.syncWidget) — widgets refresh when the app syncs, plus the system's
 * periodic update. Tapping opens the app at the right screen via omnicore:// deep links.
 */
final class WidgetData {
    boolean synced;
    int attention, later, done, overdue;
    String nextTitle = "", nextWhen = "";
    String[] lines = new String[0];

    static WidgetData read(Context ctx) {
        WidgetData d = new WidgetData();
        try {
            String json = ctx.getSharedPreferences(OmniNativePlugin.WIDGET_PREFS, Context.MODE_PRIVATE).getString("json", "{}");
            JSONObject o = new JSONObject(json);
            // Yesterday's sync must not pose as today: show the empty state.
            String today = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(new java.util.Date());
            if (!today.equals(o.optString("date", ""))) return d;
            d.synced = true;
            d.attention = o.optInt("attention");
            d.later = o.optInt("later");
            d.done = o.optInt("done");
            d.overdue = o.optInt("overdue");
            d.nextTitle = o.optString("nextTitle", "");
            d.nextWhen = o.optString("nextWhen", "");
            JSONArray lines = o.optJSONArray("lines");
            if (lines != null) {
                d.lines = new String[Math.min(8, lines.length())];
                for (int i = 0; i < d.lines.length; i++) d.lines[i] = lines.optString(i, "");
            }
        } catch (Exception ignored) {
            // No sync yet: widgets show their empty state.
        }
        return d;
    }

    static PendingIntent openApp(Context ctx, String action) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("omnicore://" + action), ctx, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(ctx, action.hashCode(), intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}

