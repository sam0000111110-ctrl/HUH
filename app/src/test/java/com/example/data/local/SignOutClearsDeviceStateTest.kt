package com.example.data.local

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.example.calls.CallAdminAlertEntity
import com.example.calls.CallRecordEntity
import com.example.data.model.AppNotification
import com.example.data.model.NotificationType
import com.example.data.model.PointTransaction
import com.example.data.model.UserProfile
import com.example.data.repository.AyerRepository
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * Signing out has to leave nothing of the account that signed out on the device.
 *
 * It used to clear three tables and stop: call records, admin alerts and the offline write queue
 * survived, and five pieces of per-account state fetched into memory were never reset, so the next
 * person to sign in on the same phone inherited all of it.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class SignOutClearsDeviceStateTest {

    private lateinit var db: AyerDatabase
    private lateinit var repository: AyerRepository

    @Before
    fun setUp() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        repository = AyerRepository(
            context = app,
            userDao = db.userDao(),
            transactionDao = db.transactionDao(),
            notificationDao = db.notificationDao(),
            pendingWriteDao = db.pendingWriteDao(),
            callDao = db.callDao(),
            platformApi = null
        )
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `sign out leaves no row and no in-memory state of the account that signed out`() = runBlocking {
        db.userDao().insertUser(
            UserProfile(id = 1L, uid = "u_first", name = "سارة", pointsBalance = 40)
        )
        db.transactionDao().insertTransaction(
            PointTransaction(type = "GIFT_SENT", amount = 5, description = "هدية", timestamp = 1_000L)
        )
        db.notificationDao().insertNotification(
            AppNotification(title = "هدية", message = "وصلك 5", type = NotificationType.NEW_REFERRAL)
        )
        db.callDao().upsertCallRecord(
            CallRecordEntity(
                callId = "call_1",
                roomName = "room_1",
                callerId = "u_first",
                callerName = "سارة",
                calleeId = "u_other",
                calleeName = "منى",
                callType = "AUDIO",
                status = "ENDED",
                initiatedAtMs = 1_000L
            )
        )
        db.callDao().insertAlert(
            CallAdminAlertEntity(
                id = "alert_1",
                code = "CALL_GAP",
                severity = "HIGH",
                title = "انقطاع",
                message = "انقطع الاتصال",
                dedupKey = "gap_1"
            )
        )
        db.pendingWriteDao().insert(
            PendingWriteEntity(
                idempotencyKey = "report_1",
                kind = "REPORT",
                payload = "{}",
                createdAtMs = 1_000L
            )
        )
        repository.seedAccountScopedStateForTesting()

        // The rows and the memory are there before sign-out, or the assertions below prove nothing.
        assertEquals(1, db.callDao().getAllCallRecordsSync().size)
        assertEquals(1, db.callDao().getAlertsSync().size)
        assertEquals(1, db.pendingWriteDao().count())
        assertTrue(repository.blockedUserIds.value.isNotEmpty())
        assertTrue(repository.subAgents.value.isNotEmpty())
        assertTrue(repository.myPayouts.value.isNotEmpty())
        assertTrue(repository.subscriptionStatus.value != null)
        assertTrue(repository.dailyMissions.value.any { it.id == "mission_seeded" })

        repository.clearLocalSessionData()

        assertNull(db.userDao().getUserProfileSync())
        assertEquals(0, db.transactionDao().getTransactionCount().first())
        assertTrue(db.notificationDao().getAllNotifications().first().isEmpty())
        assertTrue(db.callDao().getAllCallRecordsSync().isEmpty())
        assertTrue(db.callDao().getAlertsSync().isEmpty())
        assertEquals(0, db.pendingWriteDao().count())
        assertTrue(repository.blockedUserIds.value.isEmpty())
        assertTrue(repository.subAgents.value.isEmpty())
        assertTrue(repository.myPayouts.value.isEmpty())
        assertNull(repository.subscriptionStatus.value)
        assertTrue(repository.dailyMissions.value.none { it.id == "mission_seeded" })
    }
}
