package com.example.calls

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.example.MainActivity
import com.example.NotificationNav
import com.example.BuildConfig
import com.example.R
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

/**
 * Play-Policy-compliant Foreground Service keeping 1-on-1 call microphone/camera alive
 * when the app goes to background during an active call, with a Hang-up action.
 */
class CallForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "ayer_ongoing_call_channel"
        const val NOTIFICATION_ID = 4401
        const val ACTION_START = "com.example.calls.ACTION_START_CALL_SERVICE"
        const val ACTION_STOP = "com.example.calls.ACTION_STOP_CALL_SERVICE"
        const val ACTION_HANGUP_FROM_NOTIF = "com.example.calls.ACTION_HANGUP_CALL"
        const val EXTRA_CALLER_NAME = "extra_caller_name"
        const val EXTRA_IS_VIDEO = "extra_is_video"
        const val EXTRA_CALL_ID = "extra_call_id"

        @Volatile
        var onHangupFromNotification: (() -> Unit)? = null

        /** Held only while a call is live and only when `osSurvival` is on. */
        private var wakeLock: PowerManager.WakeLock? = null

        @Volatile
        private var lastCallId: String? = null

        fun start(context: Context, partnerName: String, isVideo: Boolean, callId: String? = null) {
            val intent = Intent(context, CallForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_CALLER_NAME, partnerName)
                putExtra(EXTRA_IS_VIDEO, isVideo)
                if (!callId.isNullOrBlank()) putExtra(EXTRA_CALL_ID, callId)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Throwable) {
                // Safe fallback in restricted test/background states
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, CallForegroundService::class.java))
            } catch (_: Throwable) {
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun endCallOnServer(callId: String?) {
        if (callId.isNullOrBlank()) return
        val baseUrl = BuildConfig.CALL_BACKEND_URL.trim()
        val allowed = baseUrl.startsWith("https://") || (BuildConfig.DEBUG && baseUrl.startsWith("http://"))
        if (!allowed) return
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                val token = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
                if (token.isNullOrBlank()) return@launch
                CallBackendApi.create(baseUrl).endCall(
                    bearerToken = "Bearer $token",
                    callId = callId,
                    body = EndCallRequestDto(
                        finalStatus = CallLifecycleState.ENDED.name,
                        reason = "HANGUP_FROM_NOTIFICATION"
                    )
                )
            } catch (_: Throwable) {
                // The server's heartbeat sweeper is still the backstop.
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_HANGUP_FROM_NOTIF -> {
                val handler = onHangupFromNotification
                if (handler != null) {
                    handler.invoke()
                } else {
                    // The app process was recreated and the view model's callback is gone. End the
                    // call on the server directly, as the decline receiver does, so billing stops.
                    endCallOnServer(intent.getStringExtra(EXTRA_CALL_ID) ?: lastCallId)
                }
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_START, null -> {
                intent?.getStringExtra(EXTRA_CALL_ID)?.takeIf { it.isNotBlank() }?.let { lastCallId = it }
                val partnerName = intent?.getStringExtra(EXTRA_CALLER_NAME) ?: getString(R.string.call_notif_fallback_title)
                val isVideo = intent?.getBooleanExtra(EXTRA_IS_VIDEO, false) ?: false
                ensureChannel()
                val notification = buildNotification(partnerName, isVideo)
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        val fgTypes = if (isVideo) {
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
                        } else {
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                        }
                        startForeground(NOTIFICATION_ID, notification, fgTypes)
                    } else {
                        startForeground(NOTIFICATION_ID, notification)
                    }
                } catch (_: Throwable) {
                    // Fallback if permissions revoked while backgrounded
                    stopSelf()
                }
                acquireWakeLockIfEnabled()
            }
        }
        return START_NOT_STICKY
    }

    /**
     * `osSurvival` on: keep the CPU awake for the call. Off: nothing is acquired, which is the
     * behaviour every build before this had.
     */
    private fun acquireWakeLockIfEnabled() {
        if (!CallSurvivalPolicy.holdWakeLock(CallReliabilityRuntime.config())) return
        if (wakeLock?.isHeld == true) return
        try {
            val power = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, CallSurvivalPolicy.WAKE_LOCK_TAG).apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Throwable) {
            // A refused wake lock must never take the call down.
            wakeLock = null
        }
    }

    private fun releaseWakeLock() {
        try {
            wakeLock?.let { if (it.isHeld) it.release() }
        } catch (_: Throwable) {
        } finally {
            wakeLock = null
        }
    }

    override fun onDestroy() {
        releaseWakeLock()
        super.onDestroy()
    }

    private fun stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.call_channel_name),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = getString(R.string.call_channel_desc)
                setSound(null, null)
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(partnerName: String, isVideo: Boolean): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(NotificationNav.EXTRA_NAVIGATE_TO, NotificationNav.TARGET_ACTIVE_CALL)
        }
        val openPending = PendingIntent.getActivity(
            this,
            101,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val hangupIntent = Intent(this, CallForegroundService::class.java).apply {
            action = ACTION_HANGUP_FROM_NOTIF
            lastCallId?.let { putExtra(EXTRA_CALL_ID, it) }
        }
        val hangupPending = PendingIntent.getService(
            this,
            102,
            hangupIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val callLabel = if (isVideo) {
            getString(R.string.call_notif_video_label)
        } else {
            getString(R.string.call_notif_voice_label)
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle("$callLabel • $partnerName")
            .setContentText(getString(R.string.call_notif_tap_to_return))
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openPending)
            .addAction(0, getString(R.string.call_notif_hangup), hangupPending)
            .build()
    }
}
