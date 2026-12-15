package app.omnicore.mobile;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(OmniNativePlugin.class);
        registerPlugin(ShieldPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        rememberLaunch(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        rememberLaunch(intent);
    }

    /** Widgets, shortcuts, deep links and shares land here; the web app consumes them once. */
    private void rememberLaunch(Intent intent) {
        if (intent == null) return;
        String action = null;
        String text = null;
        Uri data = intent.getData();
        if (data != null && "omnicore".equals(data.getScheme())) {
            String host = data.getHost();
            if (host != null) action = host;
            text = data.getQueryParameter("text");
        } else if (Intent.ACTION_SEND.equals(intent.getAction())) {
            action = "capture";
            CharSequence shared = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            CharSequence subject = intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT);
            text = shared != null ? shared.toString() : subject != null ? subject.toString() : null;
        }
        if (action == null && text == null) return;
        getSharedPreferences(OmniNativePlugin.LAUNCH_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString("action", action)
            .putString("text", text)
            .apply();
    }
}
