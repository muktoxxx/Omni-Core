package app.omnicore.mobile;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.os.Bundle;
import android.widget.RemoteViews;

/** Today / next-up: counts, next reminder, and the first few due tasks. */
public class TodayWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context ctx, AppWidgetManager manager, int[] ids) {
        WidgetData d = WidgetData.read(ctx);
        for (int id : ids) {
            WidgetConfig cfg = WidgetConfig.read(ctx, id);
            RemoteViews views = new RemoteViews(ctx.getPackageName(), R.layout.widget_today);
            cfg.apply(views, R.id.widget_root,
                new int[]{R.id.widget_title, R.id.widget_next},
                new int[]{R.id.widget_lines},
                new int[]{R.id.widget_brand, R.id.widget_counts},
                new int[]{R.id.widget_voice},
                new int[]{R.id.widget_open});
            cfg.size(views, R.id.widget_title, 17); cfg.size(views, R.id.widget_next, 15);
            cfg.size(views, R.id.widget_counts, 11); cfg.size(views, R.id.widget_lines, 13);
            cfg.visible(views, R.id.widget_counts, cfg.showCounts);
            cfg.visible(views, R.id.widget_next, cfg.showNext);
            if (!d.synced) {
                views.setTextViewText(R.id.widget_next, "Open OmniCore to refresh");
                views.setTextViewText(R.id.widget_counts, "No data for today yet");
                views.setTextViewText(R.id.widget_lines,
                    "Your next tasks and counts appear here after the app syncs.");
            } else {
                views.setTextViewText(R.id.widget_counts,
                    d.attention + " need you · " + d.later + " later · " + d.done + " done"
                        + (d.overdue > 0 ? " · " + d.overdue + " overdue" : ""));
                views.setTextViewText(R.id.widget_next,
                    d.nextTitle.isEmpty() ? "Nothing due. Tap Voice to capture."
                        : "Next: " + d.nextTitle + (d.nextWhen.isEmpty() ? "" : " (" + d.nextWhen + ")"));
                StringBuilder body = new StringBuilder();
                for (String line : d.lines) body.append("• ").append(line).append("\n");
                views.setTextViewText(R.id.widget_lines, body.length() == 0
                    ? "No tasks due today." : body.toString().trim());
            }
            views.setOnClickPendingIntent(R.id.widget_root, WidgetData.openApp(ctx, cfg.tap));
            views.setOnClickPendingIntent(R.id.widget_open, WidgetData.openApp(ctx, cfg.tap));
            views.setOnClickPendingIntent(R.id.widget_voice, WidgetData.openApp(ctx, "capture"));
            manager.updateAppWidget(id, views);
        }
    }

    @Override
    public void onDeleted(Context ctx, int[] ids) { WidgetConfig.delete(ctx, ids); }

    @Override
    public void onAppWidgetOptionsChanged(Context ctx, AppWidgetManager manager, int id, Bundle options) {
        onUpdate(ctx, manager, new int[] { id });
    }
}

