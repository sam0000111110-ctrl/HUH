package com.example.calls

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.example.BuildConfig
import com.example.util.AyerNotificationManager
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

/**
 * Declines an incoming call from the notification without opening the app.
 *
 * The reject goes straight to the backend with the signed-in user's own token, which is the
 * same call the app makes when the user taps decline inside the app. If anything fails the
 * notification is still cleared, so a stale ring never keeps ringing.
 */
class IncomingCallActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_DECLINE) return
        val callId = intent.getStringExtra(EXTRA_CALL_ID).orEmpty()
        if (callId.isBlank()) return

        val appContext = context.applicationContext
        AyerNotificationManager.cancelIncomingCallNotification(appContext, callId)
        IncomingCallBus.dismissIncomingCall(callId)

        val pendingResult = goAsync()
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                rejectCall(appContext, callId)
            } catch (t: Throwable) {
                Log.w(TAG, "decline from notification failed: ${t.message}")
            } finally {
                pendingResult.finish()
            }
        }
    }

    private suspend fun rejectCall(context: Context, callId: String) {
        val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
        val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
        if (!allowed) return
        val token = try {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        } catch (t: Throwable) {
            null
        }
        if (token.isNullOrBlank()) return
        CallBackendApi.create(baseUrl).rejectCall(
            bearerToken = "Bearer $token",
            callId = callId,
            body = EndCallRequestDto(
                finalStatus = CallLifecycleState.REJECTED.name,
                reason = "DECLINED_FROM_NOTIFICATION"
            )
        )
    }

    companion object {
        private const val TAG = "IncomingCallAction"
        const val ACTION_DECLINE = "com.example.calls.ACTION_DECLINE_FROM_NOTIFICATION"
        const val EXTRA_CALL_ID = "extra_decline_call_id"
    }
}
