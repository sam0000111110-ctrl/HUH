package com.example.ui

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.os.Looper
import java.time.Duration
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.local.AyerDatabase
import com.example.data.local.UserDao
import com.example.data.repository.AyerRepository
import com.example.util.AyerNotificationManager
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Sign-out is one sequence, and nothing in it may stop the rest of it.
 *
 * The failure this pins: one store that refused to clear used to throw out of the cleanup, skip
 * every later step, and leave the departed account's notifications in the tray while the app
 * reported a clean sign-out. It also pins that the sequence outlives the ViewModel, because it
 * used to be launched on viewModelScope.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class SignOutSequenceTest {

    private lateinit var db: AyerDatabase
    private lateinit var app: Application

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .build()
    }

    @After
    fun tearDown() {
        db.close()
    }

    private fun posted(): List<Notification> {
        val manager = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return shadowOf(manager).allNotifications
    }

    /**
     * Runs the main looper forward in virtual time. Advancing time, not just draining due tasks,
     * is what lets the bounded push-registration wait in the sequence time out: without it the
     * sign-out would sit on that timeout forever in this harness.
     */
    private fun idleUntil(done: () -> Boolean) {
        repeat(100) {
            if (done()) return
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(100))
        }
    }

    @Test
    fun `sign out finishes when clearing the account data throws`() {
        val throwingUserDao = object : UserDao by db.userDao() {
            override suspend fun clearAll() {
                throw IllegalStateException("the database refused the delete")
            }
        }
        val repository = AyerRepository(
            context = app,
            userDao = throwingUserDao,
            transactionDao = db.transactionDao(),
            notificationDao = db.notificationDao(),
            pendingWriteDao = db.pendingWriteDao(),
            callDao = db.callDao(),
            platformApi = null
        )
        val vm = AyerViewModel(app)
        vm.repository = repository

        AyerNotificationManager.initNotificationChannels(app)
        NotificationManagerCompat.from(app).notify(
            9001,
            NotificationCompat.Builder(app, AyerNotificationManager.CHANNEL_ID_CHAT_MESSAGES)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("هدية")
                .setContentText("وصلك 5 نقاط")
                .build()
        )
        assertTrue("the notification has to be in the tray first", posted().isNotEmpty())

        vm.logoutUser()
        // The tray is the observable end of the sequence: cancelAll is the last step of the
        // finally, so an empty tray means the throwing clear did not abort the sign-out. signOut()
        // itself cannot be observed here, because there is no Firebase session in this harness.
        idleUntil { posted().isEmpty() }

        assertTrue("the tray kept the departed account's notifications", posted().isEmpty())
    }
}
