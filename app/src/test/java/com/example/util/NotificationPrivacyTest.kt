package com.example.util

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.NotificationType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * H108: the chat notification put the full message text in a BigTextStyle notification with
 * DEFAULT_ALL and never set a visibility, so another person's words were shown on the lock
 * screen to anyone holding the phone. Every notification that carries content now asks the
 * platform to hide it until unlock.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class NotificationPrivacyTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    @Before
    fun grantNotifications() {
        // Must be granted before anything is posted: the manager refuses to notify without it.
        shadowOf(context as Application)
            .grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun posted(): List<Notification> {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return shadowOf(manager).allNotifications
    }

    @Test
    fun chatMessageBodyIsHiddenUntilUnlock() {
        AyerNotificationManager.sendChatMessageNotification(
            context = context,
            senderName = "ريم",
            messageText = "كلام خاص بيني وبينك",
            chatPartnerId = "partner-1"
        )

        val notifications = posted()
        assertEquals(1, notifications.size)
        val notification = notifications.first()
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
        // The body is still delivered; it is the lock screen that must not show it.
        assertTrue(
            notification.extras.getString(Notification.EXTRA_TEXT).orEmpty().contains("كلام خاص")
        )
    }

    @Test
    fun missionNotificationIsHiddenUntilUnlock() {
        AyerNotificationManager.sendDailyMissionReadyNotification(
            context = context,
            missionTitle = "مهمة اليوم",
            rewardCoins = 50
        )

        val notification = posted().first()
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
    }

    @Test
    fun payoutNotificationIsHiddenUntilUnlock() {
        AyerNotificationManager.sendSystemNotification(
            context = context,
            notificationId = 4242,
            title = "أرباح",
            message = "تم تحويل 100 عملة",
            type = NotificationType.COMMISSION_PAYOUT
        )

        val notification = posted().first()
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
    }
}
