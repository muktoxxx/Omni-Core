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
            WidgetConfig cfg = WidgetConfig.read(ctx, id);
            RemoteViews views = new RemoteViews(ctx.getPackageName(), R.layout.widget_quick_add);
            cfg.apply(views, R.id.widget_quick_root,
                new int[]{R.id.widget_quick_counts},
                new int[]{R.id.widget_quick_next},
                new int[]{R.id.widget_quick_brand},
                new int[]{R.id.widget_quick_voice},
                new int[]{R.id.widget_quick_today});
            cfg.size(views, R.id.widget_quick_counts, 17);
            cfg.size(views, R.id.widget_quick_next, 13);
            cfg.visible(views, R.id.widget_quick_counts, cfg.showCounts);
            if (!d.synced) {
                views.setTextViewText(R.id.widget_quick_counts, "Open OmniCore to refresh");
                views.setTextViewText(R.id.widget_quick_next,
                    "Waiting count and next task appear here after the app syncs.");
            } else {
                views.setTextViewText(R.id.widget_quick_counts,
                    d.attention > 0 ? d.attention + " waiting" : "All clear");
                StringBuilder body = new StringBuilder();
                if (cfg.showNext && !d.nextTitle.isEmpty())
                    body.append("Next: ").append(d.nextTitle)
                        .append(d.nextWhen.isEmpty() ? "" : " (" + d.nextWhen + ")").append("\n");
                body.append(d.later).append(" later · ").append(d.done).append(" done");
                if (d.overdue > 0) body.append(" · ").append(d.overdue).append(" overdue");
                for (String line : d.lines) body.append("\n• ").append(line);
                views.setTextViewText(R.id.widget_quick_next, body.toString());
            }
            views.setOnClickPendingIntent(R.id.widget_quick_root, WidgetData.openApp(ctx, cfg.tap));
            views.setOnClickPendingIntent(R.id.widget_quick_voice, WidgetData.openApp(ctx, "capture"));
            views.setOnClickPendingIntent(R.id.widget_quick_today, WidgetData.openApp(ctx, cfg.tap));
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
