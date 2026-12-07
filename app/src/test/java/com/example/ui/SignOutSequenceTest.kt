package com.example.ui

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.data.local.AyerDatabase
import com.example.data.local.UserDao
import com.example.data.repository.AyerRepository
import com.example.util.AyerNotificationManager
import java.time.Duration
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Sign-out is one sequence, and nothing in it may stop the rest of it.
 *
 * The failures this pins: one store that refused to clear used to abort the cleanup and leave the
 * departed account's notifications in the tray; and a push-registration write with no network used
 * to keep the user signed in forever, because it was awaited before `signOut()`.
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
        // Both executors run on the calling thread, so a DAO clear is finished by the time the
        // sequence returns and the test never has to wait for a background thread at all.
        val direct = java.util.concurrent.Executor { it.run() }
        db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .setQueryExecutor(direct)
            .setTransactionExecutor(direct)
            .build()
    }

    @After
    fun tearDown() {
        db.close()
    }

    private fun repository(userDao: UserDao = db.userDao()): AyerRepository = AyerRepository(
        context = app,
        userDao = userDao,
        transactionDao = db.transactionDao(),
        notificationDao = db.notificationDao(),
        pendingWriteDao = db.pendingWriteDao(),
        callDao = db.callDao(),
        platformApi = null
    )

    private fun posted(): List<Notification> {
        val manager = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return shadowOf(manager).allNotifications
    }

    private fun postNotification() {
        AyerNotificationManager.initNotificationChannels(app)
        NotificationManagerCompat.from(app).notify(
            9001,
            NotificationCompat.Builder(app, AyerNotificationManager.CHANNEL_ID_CHAT_MESSAGES)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("هدية")
                .setContentText("وصلك 5 نقاط")
                .build()
        )
    }

    /**
     * Runs the main looper forward in virtual time, which is what lets the bounded
     * push-registration wait in the sequence time out, and fails with its own message when the
     * sequence has not finished: a slow runner is a slow green, a real hang is a clear red, and
     * neither of them is reported as "the tray kept the notifications".
     */
    private fun awaitSignOutFinished() {
        val deadlineMs = System.currentTimeMillis() + 10_000
        while (posted().isNotEmpty() && System.currentTimeMillis() < deadlineMs) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(100))
        }
        if (posted().isNotEmpty()) {
            fail("sign-out had not finished 10 seconds after it was asked for: the tray still holds the departed account's notifications")
        }
    }

    @Test
    fun `the sign-out mark is on disk, not only in the object`() {
        runBlocking { AyerNotificationManager.recordSignOut(app) }
        val stored = app.getSharedPreferences("ayer_notification_state", Context.MODE_PRIVATE)
        assertTrue(
            "a restart has to remember the sign-out, so the mark cannot live only in memory",
            stored.getBoolean("signed_out", false)
        )
        stored.edit().putBoolean("signed_out", false).commit()
    }

    @Test
    fun `sign out finishes when clearing the account data throws`() {
        val throwingUserDao = object : UserDao by db.userDao() {
            override suspend fun clearAll() {
                throw IllegalStateException("the database refused the delete")
            }
        }
        val vm = AyerViewModel(app)
        vm.repository = repository(throwingUserDao)

        postNotification()
        assertTrue("the notification has to be in the tray first", posted().isNotEmpty())

        vm.logoutUser()
        // The tray is the observable end of the sequence: cancelAll is the last step of the
        // finally, so an empty tray means the throwing clear did not abort the sign-out.
        awaitSignOutFinished()
    }

    @Test
    fun `a push registration that never returns cannot hold the sign-out open`() {
        val stuck = object : AyerRepository(
            context = app,
            userDao = db.userDao(),
            transactionDao = db.transactionDao(),
            notificationDao = db.notificationDao(),
            pendingWriteDao = db.pendingWriteDao(),
            callDao = db.callDao(),
            platformApi = null
        ) {
            override suspend fun clearPushRegistration(): Result<Unit> = awaitCancellation()
        }
        val vm = AyerViewModel(app)
        vm.repository = stuck

        postNotification()
        assertTrue("the notification has to be in the tray first", posted().isNotEmpty())

        vm.logoutUser()
        awaitSignOutFinished()
    }
}
