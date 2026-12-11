package com.example.util

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A repeat of the same incoming call posts to the same notification id (callId.hashCode()), and
 * Android re-alerts on a re-post to an id unless FLAG_ONLY_ALERT_ONCE is set. Without it the
 * ringtone starts again for a call that is already ringing, and with the full-screen plan a locked
 * device can bring the incoming-call screen forward a second time.
 *
 * What actually rings a modern device is the channel, not the builder: NotificationCompat clears
 * the notification-level sound for any channeled builder on API 26+, so `.setSound(...)` only
 * matters on 24 and 25. The second test therefore reads the channel and the posted notification's
 * channel id, which is where the sound decision lives.
 *
 * All three assertions read what the manager actually posted or created, through the Robolectric
 * shadow, so removing `.setOnlyAlertOnce(true)` fails the first, lowering the call channel's
 * importance fails the second, and pointing the builder at a quieter channel fails the third.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class IncomingCallAlertOnceTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

    private val manager: NotificationManager
        get() = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    @Before
    fun grantNotifications() {
        shadowOf(context as Application).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun postIncomingCall() {
        AyerNotificationManager.sendIncomingCallNotification(
            context = context,
            callId = "call-repeat-1",
            callerName = "ريم",
            isVideo = true
        )
    }

    private fun posted(): Notification {
        val all = shadowOf(manager).allNotifications
        assertTrue("the incoming-call notification was not posted at all", all.isNotEmpty())
        return all.first()
    }

    @Test
    fun aRepeatedIncomingCallNotificationDoesNotAlertTwice() {
        postIncomingCall()

        val notification = posted()
        assertTrue(
            "a re-post to the same call id re-alerts without FLAG_ONLY_ALERT_ONCE: the ringtone " +
                "restarts, and a locked device can bring the call screen forward again",
            notification.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0
        )
    }

    @Test
    fun theIncomingCallChannelIsStillOneThatAlerts() {
        postIncomingCall()

        val channel = manager.getNotificationChannel(
            AyerNotificationManager.CHANNEL_ID_INCOMING_CALLS
        )
        assertNotNull(
            "the incoming call posts to a channel that was never created, so nothing decides how " +
                "it alerts",
            channel
        )
        assertEquals(
            "a call channel below IMPORTANCE_HIGH does not ring or heads-up: de-duplicating the " +
                "repeat must not quiet the call itself",
            NotificationManager.IMPORTANCE_HIGH,
            channel.importance
        )
    }

    @Test
    fun theIncomingCallIsPostedOnTheCallChannel() {
        postIncomingCall()

        assertEquals(
            "the call must post on the channel that rings, not on a quieter one",
            AyerNotificationManager.CHANNEL_ID_INCOMING_CALLS,
            posted().channelId
        )
    }
}
