package org.firstpjbb.portal;

import android.os.CancellationSignal;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

@CapacitorPlugin(name = "PortalGoogle")
public class PortalGooglePlugin extends Plugin {
    private CancellationSignal pending;

    @PluginMethod
    public void signIn(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (pending != null || getActivity().isFinishing() || getActivity().isDestroyed()) {
                call.reject("Google sign-in unavailable", "UNAVAILABLE");
                return;
            }
            try {
                GetSignInWithGoogleOption google = new GetSignInWithGoogleOption.Builder(call.getString("clientId"))
                    .setNonce(call.getString("nonce"))
                    .build();
                GetCredentialRequest request = new GetCredentialRequest.Builder()
                    .addCredentialOption(google)
                    .build();
                pending = new CancellationSignal();
                CredentialManager.create(getActivity()).getCredentialAsync(
                    getActivity(), request, pending, ContextCompat.getMainExecutor(getActivity()),
                    new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                        @Override
                        public void onResult(GetCredentialResponse response) {
                            pending = null;
                            Credential credential = response.getCredential();
                            if (!GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                                call.reject("Unexpected credential", "INVALID_CREDENTIAL");
                                return;
                            }
                            try {
                                String token = GoogleIdTokenCredential.createFrom(credential.getData()).getIdToken();
                                call.resolve(new JSObject().put("idToken", token));
                            } catch (Exception e) {
                                call.reject("Invalid Google credential", "INVALID_CREDENTIAL");
                            }
                        }

                        @Override
                        public void onError(GetCredentialException error) {
                            pending = null;
                            String code = error instanceof GetCredentialCancellationException ? "CANCELLED" : "UNAVAILABLE";
                            call.reject("Google sign-in did not complete", code);
                        }
                    });
            } catch (RuntimeException e) {
                pending = null;
                call.reject("Google sign-in unavailable", "UNAVAILABLE");
            }
        });
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        try {
            CredentialManager.create(getContext()).clearCredentialStateAsync(
                new ClearCredentialStateRequest(), null, ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<Void, ClearCredentialException>() {
                    @Override
                    public void onResult(Void result) {
                        call.resolve();
                    }

                    @Override
                    public void onError(ClearCredentialException error) {
                        call.reject("Could not clear provider session", "UNAVAILABLE");
                    }
                });
        } catch (RuntimeException e) {
            call.reject("Credential provider unavailable", "UNAVAILABLE");
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (pending != null) pending.cancel();
    }
}
