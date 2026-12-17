package app.omnicore.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;

/** Per-widget appearance/behaviour, chosen in WidgetConfigActivity. */
final class WidgetConfig {
    static final String PREFS = "widget_config";
    String bg = "navy";        // navy | transparent | light
    String accent = "brass";   // brass | teal | blue | rose
    String textSize = "normal";// compact | normal | large
    boolean showCounts = true;
    boolean showNext = true;
    String tap = "today";      // today | upcoming | capture

    static WidgetConfig read(Context ctx, int id) {
        WidgetConfig c = new WidgetConfig();
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String k = id + "_";
        c.bg = p.getString(k + "bg", c.bg);
        c.accent = p.getString(k + "accent", c.accent);
        c.textSize = p.getString(k + "textSize", c.textSize);
        c.showCounts = p.getBoolean(k + "showCounts", true);
        c.showNext = p.getBoolean(k + "showNext", true);
        c.tap = p.getString(k + "tap", c.tap);
        return c;
    }

    void save(Context ctx, int id) {
        String k = id + "_";
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(k + "bg", bg).putString(k + "accent", accent)
            .putString(k + "textSize", textSize)
            .putBoolean(k + "showCounts", showCounts)
            .putBoolean(k + "showNext", showNext)
            .putString(k + "tap", tap).apply();
    }

    static void delete(Context ctx, int[] ids) {
        SharedPreferences.Editor e = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        for (int id : ids) for (String f : new String[]{"bg","accent","textSize","showCounts","showNext","tap"})
            e.remove(id + "_" + f);
        e.apply();
    }

    float scale() { return "compact".equals(textSize) ? 0.88f : "large".equals(textSize) ? 1.18f : 1f; }
    int accentColor() {
        switch (accent) {
            case "teal": return Color.parseColor("#2DD4BF");
            case "blue": return Color.parseColor("#60A5FA");
            case "rose": return Color.parseColor("#FB7185");
            default: return Color.parseColor("#C6A15B");
        }
    }
    int bgDrawable() {
        switch (bg) {
            case "transparent": return R.drawable.widget_bg_transparent;
            case "light": return R.drawable.widget_bg_light;
            default: return R.drawable.widget_bg;
        }
    }
    int btnDrawable() {
        switch (accent) {
            case "teal": return R.drawable.widget_btn_teal;
            case "blue": return R.drawable.widget_btn_blue;
            case "rose": return R.drawable.widget_btn_rose;
            default: return R.drawable.widget_btn;
        }
    }
    boolean light() { return "light".equals(bg); }
    int titleColor() { return light() ? Color.parseColor("#16233F") : Color.parseColor("#F5F0E6"); }
    int bodyColor() { return light() ? Color.parseColor("#47536B") : Color.parseColor("#A8B0C2"); }

    /** Apply style to shared ids; missing ids in a layout are ignored by RemoteViews. */
    void apply(RemoteViews v, int rootId, int[] titleIds, int[] bodyIds, int[] accentIds,
               int[] accentBtnIds, int[] ghostBtnIds) {
        v.setInt(rootId, "setBackgroundResource", bgDrawable());
        for (int id : titleIds) v.setTextColor(id, titleColor());
        for (int id : bodyIds) v.setTextColor(id, bodyColor());
        for (int id : accentIds) v.setTextColor(id, accentColor());
        for (int id : accentBtnIds) v.setInt(id, "setBackgroundResource", btnDrawable());
        for (int id : ghostBtnIds) {
            v.setInt(id, "setBackgroundResource",
                light() ? R.drawable.widget_btn_ghost_light : R.drawable.widget_btn_ghost);
            v.setTextColor(id, titleColor());
        }
    }

    void size(RemoteViews v, int id, float baseSp) {
        v.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, baseSp * scale());
    }
    void visible(RemoteViews v, int id, boolean show) {
        v.setViewVisibility(id, show ? View.VISIBLE : View.GONE);
    }
}
