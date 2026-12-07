package com.example.util

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.R
import com.example.data.model.NotificationType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * H110: two small lies in the notification layer.
 *
 * `sendSystemNotification` took a `coinsBadge` that it never used, so a caller could pass a coin
 * amount and get a notification without it. And every builder used the adaptive launcher
 * foreground as the small icon - a colour image, which the system renders as a white silhouette,
 * so the status bar showed a blank blob.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class NotificationIconAndParamsTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    @Before
    fun grantNotifications() {
        shadowOf(context as Application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun posted(): List<Notification> {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return shadowOf(manager).allNotifications
    }

    @Test
    fun systemNotificationTakesNoParameterItDoesNotShow() {
        val method = AyerNotificationManager::class.java.methods
            .first { it.name == "sendSystemNotification" }
        // context, notificationId, title, message, type. A sixth parameter would be a value the
        // notification never renders, which is how a coin amount goes missing.
        assertEquals(
            "sendSystemNotification must not take a value it never shows",
            5,
            method.parameterCount
        )
    }

    @Test
    fun theStatusBarIconIsNotTheAdaptiveLauncherForeground() {
        AyerNotificationManager.sendChatMessageNotification(
            context = context,
            senderName = "ريم",
            messageText = "مرحبا",
            chatPartnerId = "partner-1"
        )

        val notification = posted().first()
        assertNotEquals(
            "an adaptive launcher foreground renders as a blank blob in the status bar",
            R.drawable.ic_launcher_foreground,
            notification.smallIcon.resId
        )
        assertEquals(
            "the status bar shows the dedicated monochrome icon",
            R.drawable.ic_stat_notification,
            notification.smallIcon.resId
        )
    }
}
