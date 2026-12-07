package com.example.util

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Sign-out used to leave every notification the app had posted in the tray: a gift someone sent,
 * a message, a missed call, all readable by whoever picked the phone up next.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class SignOutNotificationTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    @Before
    fun grantNotifications() {
        shadowOf(context as Application)
            .grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        AyerNotificationManager.initNotificationChannels(context)
    }

    private fun posted(): List<Notification> {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return shadowOf(manager).allNotifications
    }

    private fun post(id: Int) {
        val notification = NotificationCompat.Builder(context, AyerNotificationManager.CHANNEL_ID_CHAT_MESSAGES)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("هدية")
            .setContentText("وصلك 5 نقاط")
            .build()
        NotificationManagerCompat.from(context).notify(id, notification)
    }

    @Test
    fun `sign out clears every notification the app posted`() {
        post(9001)
        post(9002)
        post(9003)
        assertEquals(3, posted().size)

        AyerNotificationManager.cancelAll(context)

        assertTrue(posted().isEmpty())
    }
}
