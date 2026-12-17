package app.omnicore.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import androidx.activity.EdgeToEdge;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** Last theme the web app reported, so the bars are right before it loads. */
    public static final String UI_PREFS = "omnicore_ui";
    // Paper theme backgrounds (apps/web/src/styles.css --tg-bg).
    static final int BG_LIGHT = Color.parseColor("#f7f7f5");
    static final int BG_DARK = Color.parseColor("#16171a");

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Swap launch theme -> AppTheme.NoActionBar at first frame
        // (postSplashScreenTheme). Without this the splash theme stayed on
        // the activity and native date/time pickers rendered the splash
        // logo stretched behind the dialog.
        SplashScreen.installSplashScreen(this);
        registerPlugin(OmniNativePlugin.class);
        registerPlugin(ShieldPlugin.class);
        registerPlugin(VaultSyncPlugin.class);
        super.onCreate(savedInstanceState);
        // targetSdk 35+ forces edge-to-edge: without insets padding the page
        // draws under the status/nav bars and the bar icons keep whatever
        // contrast the theme picked (white-on-light = invisible). Pad the
        // content root by the system bars (+ cutout, + keyboard) and paint
        // the padded area with the app background instead.
        EdgeToEdge.enable(this);
        applyInsetsPadding();
        // Pin text zoom: a system font-size scale leaking into the WebView
        // also scales its text-selection handles/magnifier (giant blobs).
        if (getBridge() != null && getBridge().getWebView() != null) {
            android.webkit.WebView webView = getBridge().getWebView();
            webView.getSettings().setTextZoom(100);
            // Password managers (Samsung Pass, Proton Pass, Norton, Google, …)
            // only offer save/autofill when the WebView opts into the Android
            // autofill framework; the login form carries the standard
            // autocomplete=username/current-password hints they read.
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                webView.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
            }
            // Deprecated since API 26 but still honoured by some managers'
            // WebView heuristics; harmless where ignored.
            //noinspection deprecation
            webView.getSettings().setSaveFormData(true);
        }
        SharedPreferences prefs = getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE);
        applySystemBars(prefs.getBoolean("dark", false));
        rememberLaunch(getIntent());
    }

    private void applyInsetsPadding() {
        ViewGroup content = findViewById(android.R.id.content);
        if (content == null || content.getChildCount() == 0) return;
        View root = content.getChildAt(0);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            Insets bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            // Keyboard: pad by the IME inset only when the window has NOT
            // already been resized above the keyboard. Some builds apply
            // both adjustResize and IME insets; padding unconditionally
            // counted the keyboard twice, shrinking the WebView to a strip
            // at the top over a void. If the root already ends at or above
            // the keyboard top, the resize did the work.
            int decorHeight = getWindow().getDecorView().getHeight();
            boolean alreadyResized = ime.bottom > 0 && decorHeight > 0
                && view.getBottom() <= decorHeight - ime.bottom + bars.bottom;
            int bottom = alreadyResized ? bars.bottom : Math.max(bars.bottom, ime.bottom);
            view.setPadding(bars.left, bars.top, bars.right, bottom);
            return windowInsets;
        });
        // The resize may land after the insets dispatch; re-check once the
        // root height settles so the already-resized guard sees final size.
        root.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, orr, ob) -> {
            if (b - t != ob - ot) ViewCompat.requestApplyInsets(root);
        });
        ViewCompat.requestApplyInsets(root);
    }

    /**
     * Match the status/nav bars to the in-app theme (light/dark/auto is a web
     * setting, so the web app reports the resolved value through
     * OmniNative.setSystemBars; it is persisted for the next cold start).
     * The bars themselves stay transparent (edge-to-edge); the root padding
     * area behind them is painted the app background, and icon contrast is
     * flipped so icons are dark on light, light on dark.
     */
    public void applySystemBars(boolean dark) {
        getSharedPreferences(UI_PREFS, Context.MODE_PRIVATE).edit().putBoolean("dark", dark).apply();
        int bg = dark ? BG_DARK : BG_LIGHT;
        Window window = getWindow();
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        // Replace any retained splash drawable on the window itself, not
        // just the decor: popup windows (text-selection handles/action
        // mode) inherit the window background and showed the splash logo.
        window.setBackgroundDrawable(new ColorDrawable(bg));
        window.getDecorView().setBackgroundColor(bg);
        ViewGroup content = findViewById(android.R.id.content);
        if (content != null && content.getChildCount() > 0) {
            content.getChildAt(0).setBackgroundColor(bg);
        }
        WindowInsetsControllerCompat controller =
            new WindowInsetsControllerCompat(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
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
        if (action == null && text == null) {
            // Plain launcher tap: drop any stale pending launch action.
            getSharedPreferences(OmniNativePlugin.LAUNCH_PREFS, Context.MODE_PRIVATE).edit().clear().apply();
            return;
        }
        getSharedPreferences(OmniNativePlugin.LAUNCH_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString("action", action)
            .putString("text", text)
            .putLong("at", System.currentTimeMillis())
            .apply();
    }
}
