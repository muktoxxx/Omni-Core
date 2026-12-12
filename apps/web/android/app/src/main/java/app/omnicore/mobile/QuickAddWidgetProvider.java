package app.omnicore.mobile;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.widget.RemoteViews;

/** Quick-add: one tap to voice capture, one to today. */
public class QuickAddWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context ctx, AppWidgetManager manager, int[] ids) {
        WidgetData d = WidgetData.read(ctx);
        for (int id : ids) {
            RemoteViews views = new RemoteViews(ctx.getPackageName(), R.layout.widget_quick_add);
            views.setTextViewText(R.id.widget_quick_counts,
                d.attention + d.overdue > 0 ? (d.attention + d.overdue) + " waiting" : "All clear");
            views.setOnClickPendingIntent(R.id.widget_quick_voice, WidgetData.openApp(ctx, "capture"));
            views.setOnClickPendingIntent(R.id.widget_quick_today, WidgetData.openApp(ctx, "today"));
            manager.updateAppWidget(id, views);
        }
    }
}
