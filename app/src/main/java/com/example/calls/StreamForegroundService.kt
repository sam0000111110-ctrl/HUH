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
import androidx.core.app.NotificationCompat
import com.example.MainActivity
import com.example.NotificationNav
import com.example.R

/**
 * Keeps a host's live broadcast running while the app is not in front, with a Stop action that
 * goes through the same path as the stop button in the app.
 *
 * Started only when `streamForeground` is on ([StreamForegroundPolicy]). With the flag off nothing
 * starts this service, so the host path behaves exactly as it does today.
 */
class StreamForegroundService : Service() {

    companion object {
        /**
         * Set by the host path before the service starts. The notification's Stop action calls it,
         * so a stop from the notification and a stop in the app are one path, not two.
         */
        @Volatile
        var onStopFromNotification: (() -> Unit)? = null

        @Volatile
        private var lastStreamId: String? = null

        fun start(context: Context, streamId: String) {
            val intent = Intent(context, StreamForegroundService::class.java).apply {
                action = StreamForegroundPolicy.ACTION_START
                putExtra(StreamForegroundPolicy.EXTRA_STREAM_ID, streamId)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Throwable) {
                // A restricted background state must never take the broadcast down with it.
            }
        }

        fun stop(context: Context) {
            try {
                context.stopService(Intent(context, StreamForegroundService::class.java))
            } catch (_: Throwable) {
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            StreamForegroundPolicy.ACTION_STOP -> {
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
            StreamForegroundPolicy.ACTION_STOP_FROM_NOTIFICATION -> {
                val handler = onStopFromNotification
                if (handler != null) {
                    handler.invoke()
                }
                // No handler means the process was recreated and the view model is gone. The
                // stream is not left live: the host's publish stops here, and the server's
                // host-leave grace (`streamHostGrace`) ends the broadcast once the host does not
                // come back inside the window.
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
            StreamForegroundPolicy.ACTION_START, null -> {
                intent?.getStringExtra(StreamForegroundPolicy.EXTRA_STREAM_ID)
                    ?.takeIf { it.isNotBlank() }
                    ?.let { lastStreamId = it }
                ensureChannel()
                val notification = buildNotification()
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        startForeground(
                            StreamForegroundPolicy.NOTIFICATION_ID,
                            notification,
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
                        )
                    } else {
                        startForeground(StreamForegroundPolicy.NOTIFICATION_ID, notification)
                    }
                } catch (_: Throwable) {
                    // Permissions revoked while backgrounded: stop instead of running without them.
                    stopSelf()
                }
            }
        }
        return START_NOT_STICKY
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
                StreamForegroundPolicy.CHANNEL_ID,
                getString(R.string.stream_channel_name),
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = getString(R.string.stream_channel_desc)
                setSound(null, null)
            }
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(NotificationNav.EXTRA_NAVIGATE_TO, NotificationNav.TARGET_ACTIVE_STREAM)
        }
        val openPending = PendingIntent.getActivity(
            this,
            201,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stopIntent = Intent(this, StreamForegroundService::class.java).apply {
            action = StreamForegroundPolicy.ACTION_STOP_FROM_NOTIFICATION
            lastStreamId?.let { putExtra(StreamForegroundPolicy.EXTRA_STREAM_ID, it) }
        }
        val stopPending = PendingIntent.getService(
            this,
            202,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, StreamForegroundPolicy.CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(getString(R.string.stream_notif_title))
            .setContentText(getString(R.string.stream_notif_text))
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openPending)
            .addAction(0, getString(R.string.stream_notif_stop), stopPending)
            .build()
    }
}
