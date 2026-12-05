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
                val callId = data["call_id"] ?: "call_${System.currentTimeMillis()}"
                val roomName = data["room_name"] ?: "ayer_1on1_$callId"
                val callerId = data["caller_id"] ?: "remote_caller"
                val callerName = data["caller_name"] ?: notification?.title ?: getString(R.string.notif_fallback_user_name)
                val isVideo = data["call_type"]?.equals("VIDEO", ignoreCase = true) ?: true
                com.example.calls.IncomingCallBus.emitIncomingCall(
                    com.example.calls.IncomingCallInvite(
                        callId = callId,
                        roomName = roomName,
                        callerId = callerId,
                        callerName = callerName,
                        callType = if (isVideo) com.example.calls.CallType.VIDEO else com.example.calls.CallType.AUDIO
                    )
                )
                com.example.calls.CallRingAck.send(callId)
                // Off unless startupSpeed is on: fetch this call's token before the user accepts.
                com.example.calls.CallPrewarm.warm(callId)
                AyerNotificationManager.sendIncomingCallNotification(
                    context = applicationContext,
                    callId = callId,
                    callerName = callerName,
                    isVideo = isVideo,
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
                val rewardCoins = data["reward_coins"]?.toIntOrNull() ?: 50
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
                    notificationId = (System.currentTimeMillis() % 10000).toInt(),
                    title = title,
                    message = body,
                    type = NotificationType.COMMISSION_PAYOUT
                )
            }
            else -> {
                val title = notification?.title ?: data["title"] ?: "Ayer Live"
                val body = notification?.body ?: data["body"] ?: getString(R.string.notif_fallback_generic_body)
                AyerNotificationManager.sendSystemNotification(
                    context = applicationContext,
                    notificationId = (System.currentTimeMillis() % 10000).toInt(),
                    title = title,
                    message = body,
                    type = NotificationType.SYSTEM_ALERT
                )
            }
        }
    }
}
