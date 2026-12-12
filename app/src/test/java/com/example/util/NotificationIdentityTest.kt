package com.example.util

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.model.NotificationType
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * P10-5: two notifications posted close together are two notifications.
 *
 * The ids were `System.currentTimeMillis() % 10000`, so anything posted inside the same ten seconds
 * shared one and the second silently replaced the first. The chat notification's PendingIntent used
 * the same expression as its request code, and with FLAG_UPDATE_CURRENT the second post rewrote the
 * first one's extras: tapping an older message opened a different conversation.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class NotificationIdentityTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    @Before
    fun grantNotifications() {
        shadowOf(context as Application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun posted() = shadowOf(
        context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    ).allNotifications

    private fun source(relative: String): String {
        val candidates = listOf(File(relative), File("app/$relative"), File("../app/$relative"))
        return candidates.firstOrNull { it.isFile }?.readText()
            ?: throw AssertionError("could not find $relative from ${File(".").absolutePath}")
    }

    @Test
    fun `two conversations posted in the same second keep their own partner`() {
        AyerNotificationManager.sendChatMessageNotification(
            context = context,
            senderName = "ريم",
            messageText = "الأولى",
            chatPartnerId = "partner-1"
        )
        AyerNotificationManager.sendChatMessageNotification(
            context = context,
            senderName = "سارة",
            messageText = "الثانية",
            chatPartnerId = "partner-2"
        )

        val notifications = posted()
        assertEquals("both messages have to be in the tray", 2, notifications.size)
        val partners = notifications.mapNotNull { notification ->
            shadowOf(notification.contentIntent).savedIntent.getStringExtra("EXTRA_CHAT_PARTNER_ID")
        }.toSet()
        assertEquals(
            "a shared PendingIntent request code let the second post rewrite the first one's extras",
            setOf("partner-1", "partner-2"),
            partners
        )
    }

    @Test
    fun `two alerts posted back to back do not replace each other`() {
        val first = AyerNotificationManager.nextSystemNotificationId()
        val second = AyerNotificationManager.nextSystemNotificationId()
        assertNotEquals("two alerts in the same second got the same id", first, second)

        AyerNotificationManager.sendSystemNotification(
            context = context,
            notificationId = first,
            title = "دفعة",
            message = "تم تحويل الأرباح",
            type = NotificationType.COMMISSION_PAYOUT
        )
        AyerNotificationManager.sendSystemNotification(
            context = context,
            notificationId = second,
            title = "تنبيه",
            message = "رسالة نظام",
            type = NotificationType.SYSTEM_ALERT
        )
        assertEquals("the second alert replaced the first", 2, posted().size)
    }

    /**
     * The file with its comments removed.
     *
     * The two files this guard reads keep the old expression in their comments on purpose: those
     * comments are the record of why the change exists. A substring check over the whole file was
     * tripped by them, so the check reads the code only - a comment cannot satisfy a guard, and it
     * cannot break one either.
     */
    private fun codeOnly(source: String): String =
        source.replace(Regex("/\\*.*?\\*/", RegexOption.DOT_MATCHES_ALL), "")
            .replace(Regex("//[^\n]*"), "")

    @Test
    fun `nothing derives a notification id from the clock any more`() {
        // The behaviour above is pinned where it can be run; this is the guard that the two call
        // sites which used the clock expression now use the allocator, because a push handler is not
        // reachable from a unit test.
        val fcm = codeOnly(source("src/main/java/com/example/fcm/AyerFirebaseMessagingService.kt"))
        assertTrue(
            "a push still builds its notification id from the clock",
            !fcm.contains("% 10000")
        )
        assertTrue(
            "the push handler does not use the shared allocator",
            fcm.contains("AyerNotificationManager.nextSystemNotificationId()")
        )
        val manager = codeOnly(source("src/main/java/com/example/util/AyerNotificationManager.kt"))
        assertTrue(
            "the manager still derives a notification id from the clock",
            !manager.contains("% 10000")
        )
    }
}
