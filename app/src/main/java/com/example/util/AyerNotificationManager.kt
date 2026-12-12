package com.example.util

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.example.MainActivity
import com.example.NotificationNav
import com.example.R
import com.example.data.model.NotificationType
import android.util.Log
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

object AyerNotificationManager {

    private const val PREFS_NAME = "ayer_notification_state"
    private const val KEY_SIGNED_OUT = "signed_out"

    /**
     * Notification ids for the alerts that have no conversation to key on.
     *
     * P10-5: these used to be `System.currentTimeMillis() % 10000`, so two alerts posted inside the
     * same ten seconds shared an id and the second silently replaced the first - the earlier payout or
     * system notice simply disappeared from the tray. A counter cannot repeat within a run, and the
     * base keeps these away from the small ids the call notifications use.
     */
    private val systemNotificationIds = java.util.concurrent.atomic.AtomicInteger(20_000)

    /** The next id for an alert with no conversation key. Unique for the life of the process. */
    fun nextSystemNotificationId(): Int = systemNotificationIds.incrementAndGet()

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /**
     * Nothing is posted after a sign-out on this device.
     *
     * This is the only defence that survives a failed push-registration delete: a push that
     * arrives after sign-out, or a device whose token could not be removed offline, would
     * otherwise ring and show a message preview for an account that has left the phone. It has to
     * outlive the process too - signing out and then being killed by the system is the ordinary
     * way a phone runs out of memory, and the flag coming back false there would reopen the leak.
     */
    suspend fun recordSignOut(context: Context) {
        // commit(), not apply(): the process may be killed before the write is flushed, and this
        // is the one line that has to be on disk before the sequence carries on. It stays off the
        // main thread - the sign-out sequence is waiting on it inside NonCancellable - while the
        // ordering is still the caller's.
        writeMark(context, true)
    }

    /** Signs back in: from here a signed-in user may be notified again. */
    fun clearSignOutMark(context: Context) {
        ioScope.launch { writeMark(context, false) }
    }

    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private suspend fun writeMark(context: Context, signedOut: Boolean) = withContext(Dispatchers.IO) {
        val written = prefs(context).edit().putBoolean(KEY_SIGNED_OUT, signedOut).commit()
        if (!written) {
            // A failed write leaves the mark where it was, which is the leak this whole guard
            // exists to close. Say so instead of letting it fail quietly.
            Log.w("AyerNotificationManager", "Could not persist signed_out=$signedOut")
        }
    }

    @Volatile private var authListenerRegistered = false

    /**
     * Turns posting back on the moment Firebase reports a signed-in user, including the restore of
     * a persisted session at cold start. Doing it on the auth state instead of on the first
     * notification keeps the pre-restore window - currentUser is still null there - from reading
     * an old mark as "signed out".
     */
    fun observeAuthState(context: Context) {
        if (authListenerRegistered) return
        val app = context.applicationContext
        val registered = runCatching {
            FirebaseAuth.getInstance().addAuthStateListener { auth ->
                if (auth.currentUser != null) {
                    clearSignOutMark(app)
                    // The session is valid again: finish the push cleanup the last sign-out could
                    // not do offline, before the departing account's notifications arrive.
                    PushRegistrationCleanup.retryIfPending(app)
                }
            }
        }.isSuccess
        // Only after the listener is actually attached: a failed call (no initialized FirebaseApp,
        // as in a plain unit test) must not leave the flag set and lock the process out of ever
        // registering one, which would keep posting off until the next restart.
        if (registered) authListenerRegistered = true
    }

    internal fun isSignedOut(context: Context): Boolean {
        val user = runCatching { FirebaseAuth.getInstance().currentUser }.getOrNull()
        if (user != null) return false
        // No current user is not the same as signed out: on a cold start Firebase has not restored
        // the persisted user yet, and a real push arriving in that window - a call, a message -
        // must still ring. Only a sign-out recorded on this device turns posting off.
        return prefs(context).getBoolean(KEY_SIGNED_OUT, false)
    }
    const val CHANNEL_ID_INFLUENCER_ALERTS = "ayer_influencer_alerts"
    const val CHANNEL_ID_CHAT_MESSAGES = "ayer_chat_messages"
    const val CHANNEL_ID_DAILY_MISSIONS = "ayer_daily_missions"
    const val CHANNEL_ID_INCOMING_CALLS = "ayer_incoming_calls"
    const val CHANNEL_ID_CALL_ADMIN_ALERTS = "ayer_call_admin_alerts"

    fun initNotificationChannels(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

            // 1. Influencer Channel
            val influencerChannel = NotificationChannel(
                CHANNEL_ID_INFLUENCER_ALERTS,
                context.getString(R.string.nm_channel_influencer),
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = context.getString(R.string.nm_channel_influencer_desc)
                enableLights(true)
                lightColor = Color.MAGENTA
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 250, 150, 250)
            }
            notificationManager.createNotificationChannel(influencerChannel)

            // 2. Chat Messages Channel
            val chatChannel = NotificationChannel(
                CHANNEL_ID_CHAT_MESSAGES,
                context.getString(R.string.nm_channel_chat),
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = context.getString(R.string.nm_channel_chat_desc)
                enableLights(true)
                lightColor = Color.CYAN
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 200, 100, 200)
            }
            notificationManager.createNotificationChannel(chatChannel)

            // 3. Daily Missions & Rewards Channel
            val missionsChannel = NotificationChannel(
                CHANNEL_ID_DAILY_MISSIONS,
                context.getString(R.string.nm_channel_missions),
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = context.getString(R.string.nm_channel_missions_desc)
                enableLights(true)
                lightColor = Color.YELLOW
                enableVibration(true)
            }
            notificationManager.createNotificationChannel(missionsChannel)

            // 4. Incoming 1-on-1 Calls Channel
            val callChannel = NotificationChannel(
                CHANNEL_ID_INCOMING_CALLS,
                context.getString(R.string.nm_channel_calls),
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = context.getString(R.string.nm_channel_calls_desc)
                enableLights(true)
                lightColor = Color.GREEN
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 400, 250, 400)
            }
            notificationManager.createNotificationChannel(callChannel)

            // 5. Call Budget & Security Admin Alerts Channel
            val callAdminChannel = NotificationChannel(
                CHANNEL_ID_CALL_ADMIN_ALERTS,
                context.getString(R.string.nm_channel_call_admin),
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = context.getString(R.string.nm_channel_call_admin_desc)
                enableLights(true)
                lightColor = Color.RED
                enableVibration(true)
            }
            notificationManager.createNotificationChannel(callAdminChannel)
        }
    }

    fun sendChatMessageNotification(
        context: Context,
        senderName: String,
        messageText: String,
        chatPartnerId: String? = null
    ) {
        if (isSignedOut(context)) return
        initNotificationChannels(context)
        if (!hasNotificationPermission(context)) return

        // Keyed on the conversation, not on the sender display name: two people with the same
        // display name used to overwrite each other, and a rename produced a second notification
        // for the same chat. Declared before the PendingIntent because the request code is that same
        // key: the notification id and the intent that opens it must name one conversation.
        val notificationKey = chatPartnerId?.takeIf { it.isNotBlank() } ?: senderName

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(NotificationNav.EXTRA_NAVIGATE_TO, NotificationNav.TARGET_CHAT)
            putExtra("EXTRA_CHAT_PARTNER_ID", chatPartnerId)
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            // P10-5: the request code was `currentTimeMillis() % 10000`, so two messages inside ten
            // seconds shared one PendingIntent and FLAG_UPDATE_CURRENT rewrote its extras: tapping
            // the older notification opened the newer conversation. Keyed on the conversation, every
            // notification carries the partner it was posted for.
            ("chat_$notificationKey").hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val builder = NotificationCompat.Builder(context, CHANNEL_ID_CHAT_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_notification)
            .setContentTitle(context.getString(R.string.nm_chat_new_message, senderName))
            .setContentText(messageText)
            .setStyle(NotificationCompat.BigTextStyle().bigText(messageText))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            // The body is another person's words: keep it off the lock screen until the device
            // is unlocked. No public version is set, so only the app name shows there.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setSound(soundUri)
            .setColor(0xFF00E5FF.toInt()) // Cyan
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)

        try {
            NotificationManagerCompat.from(context).notify(
                "chat_$notificationKey".hashCode(),
                builder.build()
            )
        } catch (_: SecurityException) {}
    }

    /**
     * [rewardCoins] is the amount the server said the mission pays. Null means the push did not
     * carry one, and then the notification says nothing about coins: a number nothing computed is
     * worse than no number.
     */
    fun sendDailyMissionReadyNotification(
        context: Context,
        missionTitle: String,
        rewardCoins: Int?
    ) {
        if (isSignedOut(context)) return
        initNotificationChannels(context)
        if (!hasNotificationPermission(context)) return

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(NotificationNav.EXTRA_NAVIGATE_TO, NotificationNav.TARGET_MISSIONS)
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            9001,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val builder = NotificationCompat.Builder(context, CHANNEL_ID_DAILY_MISSIONS)
            .setSmallIcon(R.drawable.ic_stat_notification)
            .setContentTitle(context.getString(R.string.nm_mission_ready_title))
            .setContentText(
                if (rewardCoins != null) {
                    context.getString(R.string.nm_mission_ready_text, missionTitle, rewardCoins)
                } else {
                    context.getString(R.string.nm_mission_ready_text_no_amount, missionTitle)
                }
            )
            .setStyle(
                NotificationCompat.BigTextStyle().bigText(
                    if (rewardCoins != null) {
                        context.getString(R.string.nm_mission_ready_big, missionTitle, rewardCoins)
                    } else {
                        context.getString(R.string.nm_mission_ready_big_no_amount, missionTitle)
                    }
                )
            )
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setSound(soundUri)
            .setColor(0xFFFFB300.toInt()) // Gold
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)

        try {
            NotificationManagerCompat.from(context).notify(9001, builder.build())
        } catch (_: SecurityException) {}
    }

    fun sendSystemNotification(
        context: Context,
        notificationId: Int,
        title: String,
        message: String,
        type: NotificationType
    ) {
        if (isSignedOut(context)) return
        initNotificationChannels(context)
        if (!hasNotificationPermission(context)) return

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            notificationId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)

        val subText = when (type) {
            NotificationType.NEW_REFERRAL -> context.getString(R.string.nm_type_referral)
            NotificationType.COMMISSION_PAYOUT -> context.getString(R.string.nm_type_commission)
            NotificationType.WITHDRAWAL_PAID -> context.getString(R.string.nm_type_withdrawal)
            NotificationType.SYSTEM_ALERT -> context.getString(R.string.nm_type_system)
        }

        val builder = NotificationCompat.Builder(context, CHANNEL_ID_INFLUENCER_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_notification)
            .setContentTitle(title)
            .setContentText(message)
            .setSubText(subText)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setSound(soundUri)
            .setColor(0xFFE91E63.toInt()) // Neon Magenta
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)

        try {
            NotificationManagerCompat.from(context).notify(notificationId, builder.build())
        } catch (_: SecurityException) {
            // Handled safely without crashing
        }
    }

    /**
     * The incoming-call notification.
     *
     * With [plan] carrying actions (flag `incomingCallUi`), the notification gets a real answer
     * and decline pair, a full-screen intent when the platform allows one, and a timeout so a
     * stale ring never sits there. Without it, the notification is exactly what shipped before.
     */
    fun sendIncomingCallNotification(
        context: Context,
        callId: String,
        callerName: String,
        isVideo: Boolean,
        plan: com.example.calls.IncomingCallNotificationPlan = com.example.calls.IncomingCallNotificationPlan(
            withCallActions = false,
            fullScreenIntent = false,
            timeoutMs = 0L
        )
    ) {
        if (isSignedOut(context)) return
        initNotificationChannels(context)
        if (!hasNotificationPermission(context)) return

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(NotificationNav.EXTRA_NAVIGATE_TO, NotificationNav.TARGET_INCOMING_CALL)
            // The call id and nothing else about the call: this activity is exported, and the
            // name and the call type are the server's to state, not the intent's.
            putExtra("EXTRA_CALL_ID", callId)
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            callId.hashCode(),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)

        val title = if (isVideo) {
            context.getString(R.string.nm_incoming_video, callerName)
        } else {
            context.getString(R.string.nm_incoming_audio, callerName)
        }
        val builder = NotificationCompat.Builder(context, CHANNEL_ID_INCOMING_CALLS)
            .setSmallIcon(R.drawable.ic_stat_notification)
            .setContentTitle(title)
            .setContentText(
                if (plan.withCallActions) {
                    context.getString(R.string.nm_call_actions_text)
                } else {
                    context.getString(R.string.nm_call_plain_text)
                }
            )
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            // Only matters below API 26, which minSdk 24 still includes: on 26+ the channel owns
            // the sound and NotificationCompat clears this one, so what rings a modern device is
            // CHANNEL_ID_INCOMING_CALLS and its importance, not this line.
            .setSound(ringtoneUri)
            .setOngoing(true)
            // A repeat of the same call posts to the same id (callId.hashCode()), and a re-post
            // re-alerts unless this is set: the ringtone starts again, and with the full-screen
            // plan a locked device can bring the incoming-call screen forward a second time.
            // The first post still rings; only the repeats are silent.
            .setOnlyAlertOnce(true)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)

        if (plan.withCallActions) {
            applyCallActions(
                context = context,
                builder = builder,
                callId = callId,
                callerName = callerName,
                openIntent = pendingIntent,
                fullScreenIntent = plan.fullScreenIntent
            )
            if (plan.timeoutMs > 0L) {
                builder.setTimeoutAfter(plan.timeoutMs)
            }
        }

        try {
            NotificationManagerCompat.from(context).notify(callId.hashCode(), builder.build())
        } catch (_: SecurityException) {
        }
    }

    /**
     * Answer and decline for an incoming call. Answer opens the app straight into the accept
     * path; decline rejects from the receiver without bringing the app forward.
     */
    private fun applyCallActions(
        context: Context,
        builder: NotificationCompat.Builder,
        callId: String,
        callerName: String,
        openIntent: PendingIntent,
        fullScreenIntent: Boolean
    ) {
        val answerIntent = PendingIntent.getActivity(
            context,
            (callId.hashCode() * 31) + 1,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(NotificationNav.EXTRA_NAVIGATE_TO, NotificationNav.TARGET_INCOMING_CALL)
                putExtra("EXTRA_CALL_ID", callId)
                putExtra("EXTRA_CALL_ANSWER", true)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val declineIntent = PendingIntent.getBroadcast(
            context,
            (callId.hashCode() * 31) + 2,
            Intent(context, com.example.calls.IncomingCallActionReceiver::class.java).apply {
                action = com.example.calls.IncomingCallActionReceiver.ACTION_DECLINE
                putExtra(com.example.calls.IncomingCallActionReceiver.EXTRA_CALL_ID, callId)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val caller = androidx.core.app.Person.Builder().setName(callerName).setImportant(true).build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, declineIntent, answerIntent))
        } else {
            builder
                .addAction(android.R.drawable.ic_menu_close_clear_cancel, context.getString(R.string.nm_decline), declineIntent)
                .addAction(android.R.drawable.ic_menu_call, context.getString(R.string.nm_answer), answerIntent)
        }
        builder.addPerson(caller)

        if (fullScreenIntent && canUseFullScreenIntent(context)) {
            builder.setFullScreenIntent(openIntent, true)
        }
    }

    /** Android 14+ lets the user revoke full-screen intents, so this is checked, never assumed. */
    private fun canUseFullScreenIntent(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return true
        return try {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.canUseFullScreenIntent() ?: false
        } catch (_: Throwable) {
            false
        }
    }

    /**
     * Drops everything this app posted. Sign-out used to leave gift, message and missed-call
     * notifications in the tray, where the next person to pick the phone up could read them.
     */
    fun cancelAll(context: Context) {
        runCatching { NotificationManagerCompat.from(context).cancelAll() }
    }

    fun cancelIncomingCallNotification(context: Context, callId: String) {
        try {
            NotificationManagerCompat.from(context).cancel(callId.hashCode())
        } catch (_: Throwable) {
        }
    }

    fun sendCallAdminAlertNotification(
        context: Context,
        title: String,
        message: String
    ) {
        if (isSignedOut(context)) return
        initNotificationChannels(context)
        if (!hasNotificationPermission(context)) return

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(NotificationNav.EXTRA_NAVIGATE_TO, NotificationNav.TARGET_CALL_ADMIN)
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            9501,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = NotificationCompat.Builder(context, CHANNEL_ID_CALL_ADMIN_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_notification)
            .setContentTitle("🛡️ $title")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)

        try {
            NotificationManagerCompat.from(context).notify(nextSystemNotificationId(), builder.build())
        } catch (_: SecurityException) {
        }
    }

    private fun hasNotificationPermission(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ActivityCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }
}
