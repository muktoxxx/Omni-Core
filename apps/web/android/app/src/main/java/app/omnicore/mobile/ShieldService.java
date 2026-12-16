package app.omnicore.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import java.text.DateFormat;
import java.util.Date;
import java.util.Set;

/**
 * Watches which app is in the foreground during a focus session and puts the
 * pause screen in front of shielded apps.
 *
 * Detection is UsageStatsManager polling (~900 ms) and it runs ONLY while a
 * session is active: the service is started with the session and stops itself
 * the moment the session ends, so there is no always-on monitoring and the
 * battery cost is bounded by the session length. It reads package names of
 * foreground transitions only — never screen content.
 */
public class ShieldService extends Service {

    static final String ACTION_START = "app.omnicore.mobile.SHIELD_START";
    static final String ACTION_STOP = "app.omnicore.mobile.SHIELD_STOP";

    private static final String CHANNEL_ID = "omnicore_focus_shield";
    private static final int NOTIFICATION_ID = 4711;
    private static final long POLL_MS = 900L;
    /** How far back each poll looks for the latest foreground transition. */
    private static final long LOOKBACK_MS = 15_000L;
    /** Don't re-launch the pause screen for the same app more often than this. */
    private static final long RELAUNCH_COOLDOWN_MS = 3_000L;
    /** Refresh the always-allowed set (launcher/keyboard can change) this often. */
    private static final long ALLOWLIST_REFRESH_MS = 60_000L;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private Set<String> alwaysAllowed;
    private long allowlistRefreshedAt = 0L;
    private String lastPausedPackage = null;
    private long lastPausedAt = 0L;
    /** Last foreground package seen; kept between polls so a shielded app
     *  still open when its 5-minute pass expires gets paused again even
     *  though its foreground transition is long past the lookback window. */
    private String lastForeground = null;
    private boolean polling = false;

    static void start(Context ctx) {
        Intent intent = new Intent(ctx, ShieldService.class).setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(intent);
        else ctx.startService(intent);
    }

    static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, ShieldService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // startForegroundService() obliges us to call startForeground()
        // promptly on EVERY start — including a stop request and a restart
        // with no live session. Stopping first is what throws
        // ForegroundServiceDidNotStartInTimeException, so promote first,
        // then decide whether there is anything to guard.
        startForegroundWithNotification();
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            ShieldStore.endSession(this);
            stopGuarding();
            return START_NOT_STICKY;
        }
        if (!ShieldStore.sessionActive(this)) {
            // Started (or restarted by the system) with no live session: nothing to guard.
            stopGuarding();
            return START_NOT_STICKY;
        }
        if (!polling) {
            polling = true;
            handler.post(poll);
        }
        // Sticky so an OEM killing us mid-session restarts the guard; the
        // session check above makes a restart after the session a no-op.
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        polling = false;
        handler.removeCallbacks(poll);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            if (!polling) return;
            try {
                tick();
            } catch (Exception ignored) {
                // A single bad poll (e.g. usage access revoked mid-session)
                // must not kill the guard for the rest of the session.
            }
            if (polling) handler.postDelayed(this, POLL_MS);
        }
    };

    private void tick() {
        if (!ShieldStore.sessionActive(this)) {
            ShieldStore.endSession(this);
            stopGuarding();
            return;
        }
        long now = System.currentTimeMillis();
        if (alwaysAllowed == null || now - allowlistRefreshedAt > ALLOWLIST_REFRESH_MS) {
            alwaysAllowed = ShieldStore.alwaysAllowedPackages(this);
            allowlistRefreshedAt = now;
        }
        String foreground = foregroundPackage(now);
        if (foreground == null) return;
        if (alwaysAllowed.contains(foreground)) return;
        if (!ShieldStore.shieldedPackages(this).contains(foreground)) return;
        if (ShieldStore.hasPass(this, foreground)) return;
        if (foreground.equals(lastPausedPackage) && now - lastPausedAt < RELAUNCH_COOLDOWN_MS) return;
        lastPausedPackage = foreground;
        lastPausedAt = now;
        showPauseScreen(foreground);
    }

    /**
     * The package of the most recent foreground transition, or null if usage
     * access is missing / nothing moved recently. Package names only.
     */
    private String foregroundPackage(long now) {
        UsageStatsManager stats = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
        if (stats == null) return null;
        UsageEvents events = stats.queryEvents(now - LOOKBACK_MS, now);
        if (events == null) return null;
        UsageEvents.Event event = new UsageEvents.Event();
        String latest = null;
        long latestAt = 0L;
        while (events.hasNextEvent()) {
            events.getNextEvent(event);
            // MOVE_TO_FOREGROUND == ACTIVITY_RESUMED (1) on every API level;
            // the old name keeps this working from minSdk 26 up.
            if (event.getEventType() == UsageEvents.Event.MOVE_TO_FOREGROUND
                    && event.getTimeStamp() >= latestAt) {
                latestAt = event.getTimeStamp();
                latest = event.getPackageName();
            }
        }
        if (latest != null) lastForeground = latest;
        return lastForeground;
    }

    private void showPauseScreen(String packageName) {
        Intent intent = new Intent(this, ShieldActivity.class)
            .putExtra(ShieldActivity.EXTRA_PACKAGE, packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS);
        // Launching an activity from the background is allowed because the
        // user granted "display over other apps"; without it Android may
        // silently drop this, so also leave a tappable notification behind.
        startActivity(intent);
        if (!ShieldStore.hasOverlay(this)) notifyPauseFallback(packageName, intent);
    }

    /** Leave the foreground (removing the notification) and stop. */
    private void stopGuarding() {
        polling = false;
        handler.removeCallbacks(poll);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    // ------------------------------------------------------------- notification

    private void startForegroundWithNotification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                getString(R.string.shield_channel_name),
                NotificationManager.IMPORTANCE_LOW);
            channel.setDescription(getString(R.string.shield_channel_desc));
            manager.createNotificationChannel(channel);
        }
        String task = ShieldStore.taskTitle(this);
        boolean active = ShieldStore.sessionActive(this);
        String ends = DateFormat.getTimeInstance(DateFormat.SHORT)
            .format(new Date(ShieldStore.sessionEndsAt(this)));
        Intent openApp = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this, 0, openApp, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_omnicore)
            .setContentTitle(getString(R.string.shield_notification_title))
            .setContentText(!active
                ? getString(R.string.shield_channel_desc)
                : task.isEmpty()
                    ? getString(R.string.shield_notification_text_no_task, ends)
                    : getString(R.string.shield_notification_text, task, ends))
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void notifyPauseFallback(String packageName, Intent pauseIntent) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        PendingIntent pending = PendingIntent.getActivity(
            this, packageName.hashCode(), pauseIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_omnicore)
            .setContentTitle(getString(R.string.shield_notification_title))
            .setContentText(getString(
                R.string.shield_notification_paused, ShieldStore.labelFor(this, packageName)))
            .setContentIntent(pending)
            .setAutoCancel(true)
            .build();
        try {
            manager.notify(NOTIFICATION_ID + 1, notification);
        } catch (Exception ignored) { /* notifications denied: the status screen explains setup */ }
    }
}
