package com.example.util

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * H109: the chat notification id was `("chat_$senderName".hashCode())`, keyed on the sender's
 * display name. Two people with the same name overwrote each other's notification, and a sender
 * who renamed produced a second notification for the same conversation.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class ChatNotificationKeyTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private fun posted(): List<Notification> {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return shadowOf(manager).allNotifications
    }

    private fun send(senderName: String, partnerId: String?) {
        AyerNotificationManager.sendChatMessageNotification(
            context = context,
            senderName = senderName,
            messageText = "مرحبا",
            chatPartnerId = partnerId
        )
    }

    @Test
    fun twoSendersWithTheSameNameKeepSeparateNotifications() {
        shadowOf(context as Application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)

        send(senderName = "ريم", partnerId = "partner-1")
        send(senderName = "ريم", partnerId = "partner-2")

        assertEquals("one notification per conversation", 2, posted().size)
    }

    @Test
    fun oneConversationKeepsOneNotification() {
        shadowOf(context as Application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)

        send(senderName = "ريم", partnerId = "partner-1")
        send(senderName = "ريم", partnerId = "partner-1")

        assertEquals("a repeat message must replace, not stack", 1, posted().size)
    }
}
