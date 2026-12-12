package app.omnicore.mobile;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.widget.RemoteViews;

/** Today / next-up: counts, next reminder, and the first few due tasks. */
public class TodayWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context ctx, AppWidgetManager manager, int[] ids) {
        WidgetData d = WidgetData.read(ctx);
        for (int id : ids) {
            RemoteViews views = new RemoteViews(ctx.getPackageName(), R.layout.widget_today);
            views.setTextViewText(R.id.widget_counts,
                d.attention + " need you · " + d.later + " later · " + d.done + " done"
                    + (d.overdue > 0 ? " · " + d.overdue + " overdue" : ""));
            views.setTextViewText(R.id.widget_next,
                d.nextTitle.isEmpty() ? "Nothing due — tap Voice to capture." : "Next: " + d.nextTitle + (d.nextWhen.isEmpty() ? "" : " (" + d.nextWhen + ")"));
            StringBuilder body = new StringBuilder();
            for (String line : d.lines) body.append("• ").append(line).append("\n");
            views.setTextViewText(R.id.widget_lines, body.toString().trim());
            views.setOnClickPendingIntent(R.id.widget_root, WidgetData.openApp(ctx, "today"));
            views.setOnClickPendingIntent(R.id.widget_voice, WidgetData.openApp(ctx, "capture"));
            manager.updateAppWidget(id, views);
        }
    }
}

