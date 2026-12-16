package app.omnicore.mobile;

import android.app.Activity;
import android.credentials.CreateCredentialException;
import android.credentials.CreateCredentialResponse;
import android.credentials.CreatePasswordRequest;
import android.credentials.Credential;
import android.credentials.CredentialManager;
import android.credentials.GetCredentialException;
import android.credentials.GetCredentialRequest;
import android.credentials.GetCredentialResponse;
import android.credentials.GetPasswordOption;
import android.credentials.PasswordCredential;
import android.os.CancellationSignal;
import android.os.OutcomeReceiver;
import java.util.Collections;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * Android Credential Manager (framework API, Android 14+): the system shows
 * whichever password manager the user has — Samsung Pass, Proton Pass,
 * Norton, Google Password Manager, … — nothing here is vendor-specific.
 * Only instantiated behind an SDK >= 34 check in OmniNativePlugin, so older
 * phones never load these classes; they fall back to WebView autofill hints.
 */
public class CredentialBridge {

    /** Offer to save/update the username+password; done(true) if saved. */
    public static void save(Activity activity, String id, String password, Consumer<Boolean> done) {
        try {
            CredentialManager cm = activity.getSystemService(CredentialManager.class);
            if (cm == null) { done.accept(false); return; }
            cm.createCredential(
                activity,
                new CreatePasswordRequest(id, password),
                new CancellationSignal(),
                Executors.newSingleThreadExecutor(),
                new OutcomeReceiver<CreateCredentialResponse, CreateCredentialException>() {
                    @Override public void onResult(CreateCredentialResponse r) { done.accept(true); }
                    @Override public void onError(CreateCredentialException e) { done.accept(false); }
                });
        } catch (Exception e) {
            done.accept(false);
        }
    }

    /** Ask the system for a saved password; done({username, password}) or done(null). */
    public static void get(Activity activity, Consumer<String[]> done) {
        try {
            CredentialManager cm = activity.getSystemService(CredentialManager.class);
            if (cm == null) { done.accept(null); return; }
            GetCredentialRequest request = new GetCredentialRequest.Builder(
                Collections.singletonList(new GetPasswordOption())).build();
            cm.getCredential(
                activity,
                request,
                new CancellationSignal(),
                Executors.newSingleThreadExecutor(),
                new OutcomeReceiver<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse r) {
                        Credential c = r.getCredential();
                        if (c instanceof PasswordCredential) {
                            PasswordCredential pc = (PasswordCredential) c;
                            done.accept(new String[] { pc.getId(), pc.getPassword() });
                        } else {
                            done.accept(null);
                        }
                    }
                    @Override public void onError(GetCredentialException e) { done.accept(null); }
                });
        } catch (Exception e) {
            done.accept(null);
        }
    }
}
