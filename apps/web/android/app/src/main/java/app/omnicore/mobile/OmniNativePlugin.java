package app.omnicore.mobile;

import android.Manifest;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.Locale;

/**
 * Small native bridge for the things a WebView can't do:
 *  - syncWidget: store today's summary for the home-screen widgets and refresh them
 *  - consumeLaunch: deep link / share-target / shortcut that opened the app
 *  - startSpeech: on-device speech recognition (no keys, nothing uploaded)
 */
@CapacitorPlugin(
    name = "OmniNative",
    permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") }
)
public class OmniNativePlugin extends Plugin {

    public static final String WIDGET_PREFS = "omnicore_widget";
    public static final String LAUNCH_PREFS = "omnicore_launch";

    @PluginMethod
    public void syncWidget(PluginCall call) {
        String json = call.getString("json", "{}");
        Context ctx = getContext();
        ctx.getSharedPreferences(WIDGET_PREFS, Context.MODE_PRIVATE).edit().putString("json", json).apply();
        AppWidgetManager manager = AppWidgetManager.getInstance(ctx);
        for (Class<?> provider : new Class<?>[] { TodayWidgetProvider.class, QuickAddWidgetProvider.class }) {
            int[] ids = manager.getAppWidgetIds(new ComponentName(ctx, provider));
            if (ids.length > 0) {
                Intent update = new Intent(ctx, provider);
                update.setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE);
                update.putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids);
                ctx.sendBroadcast(update);
            }
        }
        call.resolve();
    }

    /** Web theme changed: repaint the Android status/nav bars to match. */
    @PluginMethod
    public void setSystemBars(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        getActivity().runOnUiThread(() -> {
            if (getActivity() instanceof MainActivity) {
                ((MainActivity) getActivity()).applySystemBars(dark);
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void consumeLaunch(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(LAUNCH_PREFS, Context.MODE_PRIVATE);
        JSObject ret = new JSObject();
        // Stale share/deep-link (e.g. sat behind the login wall): ignore it.
        if (System.currentTimeMillis() - prefs.getLong("at", 0) > 10 * 60_000L) {
            prefs.edit().clear().apply();
            call.resolve(ret);
            return;
        }
        String action = prefs.getString("action", null);
        String text = prefs.getString("text", null);
        if (action != null) ret.put("action", action);
        if (text != null) ret.put("text", text);
        prefs.edit().clear().apply();
        call.resolve(ret);
    }

    @PluginMethod
    public void startSpeech(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "speechPermsCallback");
            return;
        }
        listen(call);
    }

    @PermissionCallback
    private void speechPermsCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) listen(call);
        else call.reject("Microphone permission was not granted.");
    }

    private void listen(final PluginCall call) {
        final Context ctx = getContext();
        if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
            call.reject("Speech recognition is not available on this device.");
            return;
        }
        final String language = call.getString("language", Locale.getDefault().toLanguageTag());
        if (getActivity() == null) { call.reject("Speech recognition is not available right now."); return; }
        final java.util.concurrent.atomic.AtomicBoolean settled = new java.util.concurrent.atomic.AtomicBoolean(false);
        getActivity().runOnUiThread(() -> {
          try {
            final SpeechRecognizer recognizer = SpeechRecognizer.createSpeechRecognizer(ctx);
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onResults(Bundle results) {
                    if (!settled.compareAndSet(false, true)) return;
                    ArrayList<String> heard = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    recognizer.destroy();
                    if (heard != null && !heard.isEmpty() && !heard.get(0).trim().isEmpty()) {
                        JSObject ret = new JSObject();
                        ret.put("transcript", heard.get(0).trim());
                        call.resolve(ret);
                    } else {
                        call.reject("I didn't catch that — try again.");
                    }
                }
                @Override public void onError(int error) {
                    if (!settled.compareAndSet(false, true)) return;
                    recognizer.destroy();
                    call.reject("Speech recognition failed (error " + error + ").");
                }
                @Override public void onReadyForSpeech(Bundle params) {}
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rmsdB) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onPartialResults(Bundle partialResults) {}
                @Override public void onEvent(int eventType, Bundle params) {}
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false);
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            recognizer.startListening(intent);
          } catch (Exception e) {
            if (settled.compareAndSet(false, true)) call.reject("Speech recognition failed to start.");
          }
        });
    }
}
