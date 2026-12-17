package app.omnicore.mobile;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

/** Widget settings, shown when a widget is added and on reconfigure (long-press). */
public class WidgetConfigActivity extends Activity {
    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private WidgetConfig cfg;
    private TextView preview, previewSub;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        setResult(RESULT_CANCELED);
        Bundle extras = getIntent().getExtras();
        if (extras != null) widgetId = extras.getInt(
            AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) { finish(); return; }
        cfg = WidgetConfig.read(this, widgetId);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(16), dp(20), dp(24));
        root.setBackgroundColor(Color.parseColor("#0B1220"));

        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = text("Widget settings", 20, "#F5F0E6", true);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, -2, 1f));
        Button cancel = new Button(this); cancel.setText("Cancel");
        cancel.setOnClickListener(v -> finish());
        Button save = new Button(this); save.setText("Save");
        save.setOnClickListener(v -> saveAndFinish());
        bar.addView(title); bar.addView(cancel); bar.addView(save);
        root.addView(bar);

        preview = text("OMNICORE\nToday", 17, "#F5F0E6", true);
        preview.setPadding(dp(18), dp(16), dp(18), dp(4));
        previewSub = text("Next: CCNA Day 1 · 3 need you · 2 later", 13, "#A8B0C2", false);
        previewSub.setPadding(dp(18), 0, dp(18), dp(16));
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-1, -2);
        cp.topMargin = dp(16); cp.bottomMargin = dp(8);
        card.setLayoutParams(cp);
        card.addView(preview); card.addView(previewSub);
        root.addView(card);
        this.card = card;

        root.addView(label("Background"));
        root.addView(choice(new String[][]{{"navy","Navy"},{"transparent","Transparent"},{"light","Light"}},
            cfg.bg, v -> { cfg.bg = v; refreshPreview(); }));
        root.addView(label("Accent color"));
        root.addView(choice(new String[][]{{"brass","Brass"},{"teal","Teal"},{"blue","Blue"},{"rose","Rose"}},
            cfg.accent, v -> { cfg.accent = v; refreshPreview(); }));
        root.addView(label("Text size"));
        root.addView(choice(new String[][]{{"compact","Compact"},{"normal","Normal"},{"large","Large"}},
            cfg.textSize, v -> { cfg.textSize = v; refreshPreview(); }));
        root.addView(label("Show"));
        root.addView(toggle("Counts", cfg.showCounts, v -> { cfg.showCounts = v; refreshPreview(); }));
        root.addView(toggle("Next task", cfg.showNext, v -> { cfg.showNext = v; refreshPreview(); }));
        root.addView(label("Tap widget opens"));
        root.addView(choice(new String[][]{{"today","Today"},{"upcoming","Upcoming"},{"capture","Add / Voice"}},
            cfg.tap, v -> cfg.tap = v));

        ScrollView scroll = new ScrollView(this);
        scroll.addView(root);
        setContentView(scroll);
        refreshPreview();
    }

    private LinearLayout card;

    private void refreshPreview() {
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(24));
        bg.setColor("light".equals(cfg.bg) ? Color.parseColor("#F5F0E6")
            : "transparent".equals(cfg.bg) ? Color.parseColor("#3316233F")
            : Color.parseColor("#16233F"));
        card.setBackground(bg);
        preview.setTextColor(cfg.titleColor());
        preview.setTextSize(17 * cfg.scale());
        previewSub.setTextColor(cfg.bodyColor());
        previewSub.setTextSize(13 * cfg.scale());
        previewSub.setText((cfg.showNext ? "Next: CCNA Day 1" : "")
            + (cfg.showNext && cfg.showCounts ? " · " : "")
            + (cfg.showCounts ? "3 need you · 2 later" : ""));
    }

    private void saveAndFinish() {
        cfg.save(this, widgetId);
        AppWidgetManager mgr = AppWidgetManager.getInstance(this);
        android.appwidget.AppWidgetProviderInfo info = mgr.getAppWidgetInfo(widgetId);
        if (info != null) {
            Intent update = new Intent(this, info.provider.getClassName().equals(
                TodayWidgetProvider.class.getName()) ? TodayWidgetProvider.class : QuickAddWidgetProvider.class);
            update.setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE);
            update.putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, new int[]{widgetId});
            sendBroadcast(update);
        }
        Intent result = new Intent();
        result.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
        setResult(RESULT_OK, result);
        finish();
    }

    private interface Pick { void on(String value); }
    private interface Tog { void on(boolean value); }

    private RadioGroup choice(String[][] options, String current, Pick pick) {
        RadioGroup g = new RadioGroup(this);
        g.setOrientation(LinearLayout.HORIZONTAL);
        for (String[] o : options) {
            RadioButton b = new RadioButton(this);
            b.setText(o[1]); b.setTextColor(Color.parseColor("#F5F0E6"));
            b.setTag(o[0]); b.setChecked(o[0].equals(current));
            b.setMinHeight(dp(48));
            g.addView(b);
        }
        g.setOnCheckedChangeListener((group, checkedId) -> {
            RadioButton b = group.findViewById(checkedId);
            if (b != null) pick.on((String) b.getTag());
        });
        return g;
    }

    private Switch toggle(String label, boolean current, Tog tog) {
        Switch s = new Switch(this);
        s.setText(label); s.setTextColor(Color.parseColor("#F5F0E6"));
        s.setChecked(current); s.setMinHeight(dp(52));
        s.setOnCheckedChangeListener((v, checked) -> tog.on(checked));
        return s;
    }

    private TextView label(String s) {
        TextView t = text(s, 13, "#C6A15B", true);
        t.setPadding(0, dp(18), 0, dp(4));
        return t;
    }
    private TextView text(String s, float sp, String color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(sp); t.setTextColor(Color.parseColor(color));
        if (bold) t.setTypeface(t.getTypeface(), android.graphics.Typeface.BOLD);
        return t;
    }
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
