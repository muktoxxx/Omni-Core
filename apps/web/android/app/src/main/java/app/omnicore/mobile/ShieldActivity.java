package app.omnicore.mobile;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.CountDownTimer;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.TextView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

/**
 * The pause screen shown in front of a shielded app during a focus session.
 *
 * Friction, not a prison (normal mode): a 10-second breathing countdown, then
 * "Open anyway" either spends earned scroll minutes on a 5-minute pass, or —
 * with no earned minutes — waits 30 seconds and asks for a typed intention.
 * Hard mode removes "open anyway"; the only way through is the emergency exit
 * phrase, which ends the session. Back always returns to the task, never
 * straight back into the shielded app.
 */
public class ShieldActivity extends Activity {

    static final String EXTRA_PACKAGE = "shielded_package";
    static final String EMERGENCY_PHRASE = "I choose to stop";

    private static final long BREATHE_MS = 10_000L;
    private static final long NO_EARNED_WAIT_MS = 30_000L;
    private static final int MIN_INTENTION_CHARS = 3;

    private String shieldedPackage;
    private boolean hardMode;
    private boolean waitFinished = false;
    private boolean acted = false;
    private CountDownTimer timer;

    private TextView countdownView;
    private TextView breatheView;
    private EditText intentionInput;
    private EditText emergencyInput;
    private Button openAnywayButton;
    private Button emergencyButton;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        shieldedPackage = getIntent().getStringExtra(EXTRA_PACKAGE);
        if (shieldedPackage == null || !ShieldStore.sessionActive(this)) {
            finish();
            return;
        }
        hardMode = ShieldStore.hardMode(this);
        // Predictive back (default on for recent targets) bypasses
        // onBackPressed; intercept it too so Back can never drop the user
        // straight back into the shielded app.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            OnBackInvokedCallback callback = this::backToTask;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
        }
        setContentView(R.layout.activity_shield);
        bindViews();
        if (savedInstanceState == null) ShieldStore.logAttempt(this, shieldedPackage, hardMode ? "hard_blocked" : "paused", 0);
        if (hardMode) showHardMode();
        else showNormalMode();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // Same package relaunch (service re-check): keep the running countdown
        // instead of resetting it forever. A different app restarts cleanly.
        String pkg = intent.getStringExtra(EXTRA_PACKAGE);
        if (pkg != null && pkg.equals(shieldedPackage)) return;
        setIntent(intent);
        recreate();
    }

    @Override
    protected void onDestroy() {
        if (timer != null) timer.cancel();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        backToTask();
    }

    // -------------------------------------------------------------------- modes

    private void bindViews() {
        TextView appView = findViewById(R.id.shield_app);
        TextView taskView = findViewById(R.id.shield_task);
        countdownView = findViewById(R.id.shield_countdown);
        breatheView = findViewById(R.id.shield_breathe);
        intentionInput = findViewById(R.id.shield_intention);
        emergencyInput = findViewById(R.id.shield_emergency_input);
        openAnywayButton = findViewById(R.id.shield_open_anyway);
        emergencyButton = findViewById(R.id.shield_emergency_exit);
        Button backButton = findViewById(R.id.shield_back);

        appView.setText(getString(R.string.shield_paused_app, ShieldStore.labelFor(this, shieldedPackage)));
        String task = ShieldStore.taskTitle(this);
        taskView.setText(task.isEmpty()
            ? getString(R.string.shield_task_fallback)
            : getString(R.string.shield_task, task));
        backButton.setOnClickListener(v -> backToTask());
        openAnywayButton.setOnClickListener(v -> openAnyway());
        emergencyButton.setOnClickListener(v -> emergencyExit());
    }

    private void showNormalMode() {
        int earned = ShieldStore.earnedMinutes(this);
        TextView earnedView = findViewById(R.id.shield_earned);
        if (earned > 0) {
            earnedView.setText(getResources().getQuantityString(
                R.plurals.shield_earned_minutes, earned, earned));
            openAnywayButton.setText(getString(
                R.string.shield_open_anyway_earned, ShieldStore.PASS_MINUTES));
            startCountdown(BREATHE_MS);
        } else {
            earnedView.setText(R.string.shield_no_earned);
            openAnywayButton.setText(getString(
                R.string.shield_open_anyway_intention, ShieldStore.PASS_MINUTES));
            intentionInput.setVisibility(View.VISIBLE);
            intentionInput.addTextChangedListener(new TextWatcher() {
                @Override public void afterTextChanged(Editable s) { refreshOpenAnyway(); }
                @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
                @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            });
            startCountdown(NO_EARNED_WAIT_MS);
        }
        openAnywayButton.setVisibility(View.VISIBLE);
        refreshOpenAnyway();
    }

    private void showHardMode() {
        findViewById(R.id.shield_earned).setVisibility(View.GONE);
        countdownView.setVisibility(View.GONE);
        breatheView.setText(R.string.shield_hard_mode);
        emergencyInput.setVisibility(View.VISIBLE);
        emergencyButton.setVisibility(View.VISIBLE);
        emergencyButton.setEnabled(false);
        emergencyInput.addTextChangedListener(new TextWatcher() {
            @Override public void afterTextChanged(Editable s) {
                emergencyButton.setEnabled(EMERGENCY_PHRASE.equalsIgnoreCase(s.toString().trim()));
            }
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
        });
    }

    // ---------------------------------------------------------------- countdown

    private void startCountdown(long totalMs) {
        timer = new CountDownTimer(totalMs, 250L) {
            @Override
            public void onTick(long msLeft) {
                long seconds = (msLeft + 999L) / 1000L;
                countdownView.setText(String.valueOf(seconds));
                // One slow breath cycle across the first 10 seconds.
                long elapsed = totalMs - msLeft;
                breatheView.setText(elapsed % 10_000L < 5_000L
                    ? R.string.shield_breathe_in
                    : R.string.shield_breathe_out);
            }

            @Override
            public void onFinish() {
                waitFinished = true;
                countdownView.setText(R.string.shield_countdown_done);
                breatheView.setText(R.string.shield_breathe_done);
                refreshOpenAnyway();
            }
        }.start();
    }

    private void refreshOpenAnyway() {
        boolean intentionOk = intentionInput.getVisibility() != View.VISIBLE
            || intentionInput.getText().toString().trim().length() >= MIN_INTENTION_CHARS;
        openAnywayButton.setEnabled(waitFinished && intentionOk);
    }

    // ------------------------------------------------------------------ actions

    private void backToTask() {
        if (acted) return;
        acted = true;
        ShieldStore.logAttempt(this, shieldedPackage, "back_to_task", 0);
        Intent intent = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(intent);
        finish();
    }

    private void openAnyway() {
        if (acted || hardMode) return;
        acted = true;
        if (!ShieldStore.sessionActive(this)) {
            // Session ended while this screen was up: nothing to spend or log.
            openShieldedApp();
            finish();
            return;
        }
        int spent = ShieldStore.spendEarned(this, ShieldStore.PASS_MINUTES);
        ShieldStore.grantPass(this, shieldedPackage,
            System.currentTimeMillis() + ShieldStore.PASS_MINUTES * 60_000L);
        ShieldStore.logAttempt(this, shieldedPackage,
            spent > 0 ? "opened_earned" : "opened_intention", spent);
        openShieldedApp();
        finish();
    }

    private void emergencyExit() {
        if (acted || !EMERGENCY_PHRASE.equalsIgnoreCase(emergencyInput.getText().toString().trim())) return;
        acted = true;
        // Log before ending the session so the entry keeps the task title.
        ShieldStore.logAttempt(this, shieldedPackage, "emergency_exit", 0);
        ShieldStore.endSession(this);
        ShieldService.stop(this);
        openShieldedApp();
        finish();
    }

    private void openShieldedApp() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(shieldedPackage);
        if (launch != null) {
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(launch);
        }
    }
}
