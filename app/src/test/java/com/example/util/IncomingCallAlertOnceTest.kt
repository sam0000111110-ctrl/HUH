package com.example.util

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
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
 * Both assertions read the notification the manager actually posted, through the Robolectric
 * shadow, so removing `.setOnlyAlertOnce(true)` from the builder fails the first one and removing
 * `.setSound(...)` - silencing the call rather than de-duplicating the repeat - fails the second.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class IncomingCallAlertOnceTest {

    private val context: Context
        get() = ApplicationProvider.getApplicationContext()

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
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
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
    fun theIncomingCallNotificationStillRingsOnItsFirstPost() {
        postIncomingCall()

        val notification = posted()
        assertNotNull(
            "alerting once must not turn the incoming call into a silent notification: the first " +
                "post still has to ring",
            notification.sound
        )
    }
}
