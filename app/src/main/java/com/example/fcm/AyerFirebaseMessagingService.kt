package com.example.fcm

import android.util.Log
import com.example.R
import com.example.data.model.NotificationType
import com.example.data.remote.FirestoreChatService
import com.example.util.AyerNotificationManager
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Firebase Cloud Messaging (FCM) Service for Ayer.
 * Listens for incoming server-sent push notifications:
 * - New 1-on-1 private chat messages
 * - Daily mission completion and ready-to-claim rewards
 * - Commission and referral payouts for influencers/hosts
 */
/**
 * The coin amount a mission push says is waiting. The payload carries it in `reward_coins`.
 *
 * A push that does not carry the amount used to have 50 substituted for it, so the notification
 * promised a number nothing computed and the real mission could pay something else or nothing.
 */
internal fun missionRewardCoins(data: Map<String, String>): Int? =
    data["reward_coins"]?.toIntOrNull()

class AyerFirebaseMessagingService : FirebaseMessagingService() {

    private val serviceScope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    companion object {
        private const val TAG = "AyerFCMService"
    }

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.d(TAG, "Refreshed FCM Device Registration Token received")
        val uid = runCatching { FirebaseAuth.getInstance().currentUser?.uid }.getOrNull()
        if (!uid.isNullOrBlank() && token.isNotBlank()) {
            serviceScope.launch {
                FirestoreChatService(applicationContext).saveFcmToken(uid, token)
            }
        }
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        Log.d(TAG, "From: ${remoteMessage.from}")

        val data = remoteMessage.data
        val notification = remoteMessage.notification

        val type = data["type"] ?: "system"

        when (type) {
            "incoming_call" -> {
                // A push that does not identify the call is dropped, not patched up. Inventing a
                // call id used to ring a call that cannot exist: the ring-ack and the pre-warm
                // went to the server with an id it never issued, and accepting joined a room
                // nobody was in.
                val push = IncomingCallPushParser.parse(data)
                if (push == null) {
                    Log.w(TAG, "dropping an incoming_call push without call_id/room_name")
                    return
                }
                val callId = push.callId
                val callerName = push.callerName ?: notification?.title ?: getString(R.string.notif_fallback_user_name)
                com.example.calls.IncomingCallBus.emitIncomingCall(
                    com.example.calls.IncomingCallInvite(
                        callId = push.callId,
                        roomName = push.roomName,
                        callerId = push.callerId,
                        callerName = callerName,
                        callType = if (push.isVideo) com.example.calls.CallType.VIDEO else com.example.calls.CallType.AUDIO
                    )
                )
                com.example.calls.CallRingAck.send(callId)
                // Off unless startupSpeed is on: fetch this call's token before the user accepts.
                com.example.calls.CallPrewarm.warm(callId)
                AyerNotificationManager.sendIncomingCallNotification(
                    context = applicationContext,
                    callId = callId,
                    callerName = callerName,
                    isVideo = push.isVideo,
                    plan = com.example.calls.IncomingCallNotificationPlan.from(
                        com.example.calls.CallReliabilityRuntime.config()
                    )
                )
            }
            "call_cancelled", "call_ended" -> {
                val callId = data["call_id"] ?: ""
                if (callId.isNotBlank()) {
                    AyerNotificationManager.cancelIncomingCallNotification(applicationContext, callId)
                    com.example.calls.IncomingCallBus.dismissIncomingCall(callId)
                    // The server says why it ended the call; forward it so an in-app call can
                    // tell the caller the balance ran out instead of ending silently.
                    com.example.calls.IncomingCallBus.emitCallEnded(callId, data["reason"] ?: "")
                }
            }
            "chat_message" -> {
                val senderName = data["sender_name"] ?: notification?.title ?: getString(R.string.notif_fallback_partner_name)
                val messageText = data["message_text"] ?: notification?.body ?: getString(R.string.notif_fallback_new_message)
                val partnerId = data["partner_id"]
                AyerNotificationManager.sendChatMessageNotification(
                    context = applicationContext,
                    senderName = senderName,
                    messageText = messageText,
                    chatPartnerId = partnerId
                )
            }
            "daily_mission_claim" -> {
                val missionTitle = data["mission_title"] ?: getString(R.string.notif_fallback_mission_title)
                val rewardCoins = missionRewardCoins(data)
                AyerNotificationManager.sendDailyMissionReadyNotification(
                    context = applicationContext,
                    missionTitle = missionTitle,
                    rewardCoins = rewardCoins
                )
            }
            "commission_payout" -> {
                val title = notification?.title ?: getString(R.string.notif_fallback_earnings_title)
                val body = notification?.body ?: (data["amount"] ?: getString(R.string.notif_fallback_earnings_body))
                AyerNotificationManager.sendSystemNotification(
                    context = applicationContext,
                    notificationId = AyerNotificationManager.nextSystemNotificationId(),
                    title = title,
                    message = body,
                    type = NotificationType.COMMISSION_PAYOUT
                )
            }
            // An agency offer. The payload carries who is asking and at what rate and nothing else:
            // the contact the inviter typed belongs to the person holding this phone, and a
            // notification that read it back would put somebody else's number on a lock screen.
            "agency_invite" -> {
                val inviterName = data["inviter_name"]?.trim().orEmpty()
                val rate = data["commission_percent"]?.toIntOrNull() ?: 0
                AyerNotificationManager.sendSystemNotification(
                    context = applicationContext,
                    notificationId = AyerNotificationManager.nextSystemNotificationId(),
                    title = getString(R.string.notif_agency_invite_title),
                    message = if (inviterName.isNotBlank()) {
                        getString(R.string.notif_agency_invite_push_body, inviterName, rate)
                    } else {
                        getString(R.string.notif_agency_invite_body, rate)
                    },
                    type = NotificationType.SYSTEM_ALERT
                )
            }
            else -> {
                val title = notification?.title ?: data["title"] ?: "HUH Live"
                val body = notification?.body ?: data["body"] ?: getString(R.string.notif_fallback_generic_body)
                AyerNotificationManager.sendSystemNotification(
                    context = applicationContext,
                    notificationId = AyerNotificationManager.nextSystemNotificationId(),
                    title = title,
                    message = body,
                    type = NotificationType.SYSTEM_ALERT
                )
            }
        }
    }
}

/**
 * The fields an incoming-call push must carry before anything rings, taken only from the payload.
 *
 * Nothing is synthesised here. The service used to fall back to `call_<now>` for a missing call
 * id, `ayer_1on1_<callId>` for a missing room and `remote_caller` for a missing caller, and then
 * used those values for real: a ring-ack, a pre-warm and a full-screen ring for a call the server
 * never created.
 */
internal data class IncomingCallPush(
    val callId: String,
    val roomName: String,
    /** Empty when the push does not carry one. Call governance rejects a blank caller. */
    val callerId: String,
    val callerName: String?,
    val isVideo: Boolean
)

internal object IncomingCallPushParser {
    fun parse(data: Map<String, String>): IncomingCallPush? {
        val callId = data["call_id"]?.trim().orEmpty()
        val roomName = data["room_name"]?.trim().orEmpty()
        if (callId.isEmpty() || roomName.isEmpty()) return null
        return IncomingCallPush(
            callId = callId,
            roomName = roomName,
            callerId = data["caller_id"]?.trim().orEmpty(),
            callerName = data["caller_name"]?.trim()?.takeIf { it.isNotEmpty() },
            isVideo = data["call_type"]?.equals("VIDEO", ignoreCase = true) ?: true
        )
    }
}
