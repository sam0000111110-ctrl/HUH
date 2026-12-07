package com.example.util

import android.content.Context
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import com.example.R
import com.example.data.AyerError
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.Companion.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.GoogleAuthProvider
import kotlinx.coroutines.tasks.await

/**
 * A fresh sign-in credential, fetched before anything irreversible happens.
 *
 * Firebase refuses to delete an account whose last sign-in is too old. If that refusal
 * arrives at the end of the deletion, the server and Firestore steps have already run and
 * the account is deleted in two places and alive in the third. Asking for the credential
 * first moves the one step that can need the user in front of every destructive step.
 *
 * Needs an Activity-backed context: the fallback opens the Google account chooser.
 * Returns success when nobody is signed in, because then there is nothing to re-authenticate.
 */
object AccountDeletionReauth {

    suspend fun reauthenticate(context: Context): Result<Unit> {
        val user = runCatching { FirebaseAuth.getInstance().currentUser }.getOrNull()
            ?: return Result.success(Unit)
        val clientId = resolveWebClientId(context)
            ?: return Result.failure(AyerError(R.string.err_account_delete_reauth))
        val credentialManager = CredentialManager.create(context)

        // Silent first: an account already chosen on this device usually answers without UI.
        val silentToken = runCatching {
            credentialManager.getCredential(
                context,
                GetCredentialRequest.Builder()
                    .addCredentialOption(
                        GetGoogleIdOption.Builder()
                            .setFilterByAuthorizedAccounts(true)
                            .setServerClientId(clientId)
                            .setAutoSelectEnabled(true)
                            .build()
                    )
                    .build()
            ).credential
        }.getOrNull().let { googleIdToken(it) }

        // Then the account chooser, the same flow the login screen uses.
        val token = silentToken ?: runCatching {
            credentialManager.getCredential(
                context,
                GetCredentialRequest.Builder()
                    .addCredentialOption(GetSignInWithGoogleOption.Builder(serverClientId = clientId).build())
                    .build()
            ).credential
        }.getOrNull().let { googleIdToken(it) }
            ?: return Result.failure(AyerError(R.string.err_account_delete_reauth))

        return try {
            user.reauthenticate(GoogleAuthProvider.getCredential(token, null)).await()
            Result.success(Unit)
        } catch (_: Exception) {
            Result.failure(AyerError(R.string.err_account_delete_reauth))
        }
    }

    private fun googleIdToken(credential: Any?): String? {
        val custom = credential as? CustomCredential ?: return null
        if (custom.type != TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) return null
        return runCatching { GoogleIdTokenCredential.createFrom(custom.data).idToken }.getOrNull()
    }
}

/**
 * Web client id from the generated resources; null in builds that do not ship one.
 *
 * The name is resolved at runtime, so R8's resource shrinker cannot see it and nothing keeps it in a
 * release build. CI reads the shrinker's kept-resource table after the R8 build and fails when this
 * string is missing, because a release that ships without it breaks Google sign-in and account
 * deletion while every debug build works.
 */
fun resolveWebClientId(context: Context): String? {
    val id = context.resources.getIdentifier("default_web_client_id", "string", context.packageName)
    if (id == 0) return null
    return runCatching { context.getString(id) }.getOrNull()?.takeIf { it.isNotBlank() }
}
