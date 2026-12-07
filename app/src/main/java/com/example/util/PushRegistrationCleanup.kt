package com.example.util

import android.content.Context
import android.util.Log
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

/**
 * A push registration the sign-out sequence could not remove, kept so it is tried again.
 *
 * Removing the token needs the session that is still valid, so offline it cannot be done during
 * sign-out - but a device left registered keeps receiving the departing account's notifications,
 * which is the leak the whole guard exists to stop. Bounding the wait is what keeps sign-out fast;
 * this flag is what makes the bound honest: the next launch, with the old session restored and
 * before the user does anything, deletes the token and only then clears the flag.
 */
object PushRegistrationCleanup {

    private const val PREFS_NAME = "ayer_push_cleanup"
    private const val KEY_PENDING = "token_clear_pending"

    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun markPending(context: Context) {
        val written = prefs(context).edit().putBoolean(KEY_PENDING, true).commit()
        if (!written) Log.w(TAG, "could not record that the push token still needs removing")
    }

    fun isPending(context: Context): Boolean = prefs(context).getBoolean(KEY_PENDING, false)

    fun clearPending(context: Context) {
        prefs(context).edit().putBoolean(KEY_PENDING, false).commit()
    }

    /**
     * Called when Firebase reports a signed-in user: at that moment the session is valid again, so
     * the token the previous sign-out could not remove can be removed now.
     */
    fun retryIfPending(context: Context) {
        if (!isPending(context)) return
        val app = context.applicationContext
        ioScope.launch {
            runCatching { FirebaseMessaging.getInstance().deleteToken().await() }
                .onSuccess {
                    clearPending(app)
                    Log.i(TAG, "the push registration the last sign-out could not remove is gone")
                }
                .onFailure { Log.w(TAG, "the push token still could not be removed: ${it.javaClass.simpleName}") }
        }
    }

    private const val TAG = "PushRegistrationCleanup"
}
