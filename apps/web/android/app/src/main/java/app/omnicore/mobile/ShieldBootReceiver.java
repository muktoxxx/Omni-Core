package app.omnicore.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Re-arms Focus Shield after a reboot (or an app update) if a focus session
 * was still running: the session lives in SharedPreferences with an absolute
 * end time, but the guard service does not survive either event on its own.
 * An expired session is cleared instead of restarted.
 */
public class ShieldBootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            return;
        }
        if (ShieldStore.sessionActive(context)) {
            try {
                ShieldService.start(context);
            } catch (Exception ignored) {
                // FGS start refused (OEM/policy): the session stays recorded
                // and the next in-app start re-arms the guard; never crash boot.
            }
        } else if (ShieldStore.sessionEndsAt(context) != 0L) {
            ShieldStore.endSession(context);
        }
    }
}
