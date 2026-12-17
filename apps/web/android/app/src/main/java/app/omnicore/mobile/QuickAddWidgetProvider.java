package app.omnicore.mobile;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.os.Bundle;
import android.widget.RemoteViews;

/** Quick-add: one tap to voice capture, one to today, with live status. */
public class QuickAddWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context ctx, AppWidgetManager manager, int[] ids) {
        WidgetData d = WidgetData.read(ctx);
        for (int id : ids) {
            RemoteViews views = new RemoteViews(ctx.getPackageName(), R.layout.widget_quick_add);
            if (!d.synced) {
                views.setTextViewText(R.id.widget_quick_counts, "Open OmniCore to refresh");
                views.setTextViewText(R.id.widget_quick_next,
                    "Waiting count and next task appear here after the app syncs.");
            } else {
                views.setTextViewText(R.id.widget_quick_counts,
                    d.attention > 0 ? d.attention + " waiting" : "All clear");
                StringBuilder body = new StringBuilder();
                if (!d.nextTitle.isEmpty())
                    body.append("Next: ").append(d.nextTitle)
                        .append(d.nextWhen.isEmpty() ? "" : " (" + d.nextWhen + ")").append("\n");
                body.append(d.later).append(" later · ").append(d.done).append(" done");
                if (d.overdue > 0) body.append(" · ").append(d.overdue).append(" overdue");
                for (String line : d.lines) body.append("\n• ").append(line);
                views.setTextViewText(R.id.widget_quick_next, body.toString());
            }
            views.setOnClickPendingIntent(R.id.widget_quick_root, WidgetData.openApp(ctx, "today"));
            views.setOnClickPendingIntent(R.id.widget_quick_voice, WidgetData.openApp(ctx, "capture"));
            views.setOnClickPendingIntent(R.id.widget_quick_today, WidgetData.openApp(ctx, "today"));
            manager.updateAppWidget(id, views);
        }
    }

    @Override
    public void onAppWidgetOptionsChanged(Context ctx, AppWidgetManager manager, int id, Bundle options) {
        onUpdate(ctx, manager, new int[] { id });
    }
}
