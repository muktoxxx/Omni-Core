package app.omnicore.mobile;

import android.app.Activity;
import android.os.CancellationSignal;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePasswordRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPasswordOption;
import androidx.credentials.PasswordCredential;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialException;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * Jetpack Credential Manager (androidx.credentials): the system shows
 * whichever password manager the user has — Samsung Pass, Proton Pass,
 * Norton, Google Password Manager, … — nothing here is vendor-specific.
 * The framework android.credentials package has no public
 * CreatePasswordRequest/GetPasswordOption/PasswordCredential classes, so
 * this must go through Jetpack. On Android 14+ Jetpack delegates to the
 * system credential providers; below that the Play services provider
 * (credentials-play-services-auth) serves Google Password Manager, and
 * WebView autofill hints remain the fallback everywhere.
 */
public class CredentialBridge {

    /** Offer to save/update the username+password; done(true) if saved. */
    public static void save(Activity activity, String id, String password, Consumer<Boolean> done) {
        try {
            CredentialManager cm = CredentialManager.create(activity);
            cm.createCredentialAsync(
                activity,
                new CreatePasswordRequest(id, password),
                new CancellationSignal(),
                Executors.newSingleThreadExecutor(),
                new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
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
            CredentialManager cm = CredentialManager.create(activity);
            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetPasswordOption())
                .build();
            cm.getCredentialAsync(
                activity,
                request,
                new CancellationSignal(),
                Executors.newSingleThreadExecutor(),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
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
