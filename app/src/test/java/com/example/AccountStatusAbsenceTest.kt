package com.example

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AyerDatabase
import com.example.data.model.FirestoreUserDoc
import com.example.data.model.UserProfile
import com.example.data.remote.BackendUserDto
import com.example.data.repository.AyerRepository
import com.example.util.canEnterApp
import com.example.util.isBlockedAccountStatus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A document that says nothing about status must not become an account that says ACTIVE.
 *
 * The two wire types used to default `status` to `"ACTIVE"`, so a document written before the field
 * existed - and the create payload in `FirestoreChatService.syncUserOnSignIn` writes no status at
 * all - arrived at the merge reading as an explicit ACTIVE. The merge keeps the local status when
 * the incoming one is blank, but it never saw a blank: the default had already filled it in. A
 * SUSPENDED account that opened the app therefore went back to ACTIVE in its own row, and the gate
 * reads that row.
 *
 * Under the mutation of this tree (both defaults back to `"ACTIVE"`, #835) three cases are expected
 * to fail: the two that pin the defaults, and the SUSPENDED case, because the document's `"ACTIVE"`
 * is not blank and so overwrites the row. The last two are guards, not pins: they pass on the code
 * before this change as well, and they exist so that a later attempt to close the gate on an
 * unknown status - which is the direction #794 first took - fails here instead of in a user's hands.
 * No run has confirmed the expected set yet; #835's log replaces this sentence when it lands.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AccountStatusAbsenceTest {

    private val dispatcher = StandardTestDispatcher()
    private lateinit var app: Application
    private lateinit var db: AyerDatabase

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        app = ApplicationProvider.getApplicationContext()
        val direct = java.util.concurrent.Executor { it.run() }
        db = Room.inMemoryDatabaseBuilder(app, AyerDatabase::class.java)
            .allowMainThreadQueries()
            .setQueryExecutor(direct)
            .setTransactionExecutor(direct)
            .build()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
        db.close()
    }

    private fun repository() = AyerRepository(
        context = app,
        userDao = db.userDao(),
        transactionDao = db.transactionDao(),
        notificationDao = db.notificationDao(),
        pendingWriteDao = db.pendingWriteDao(),
        callDao = db.callDao(),
        platformApi = null,
        bearerTokenProvider = { "test-token" }
    )

    @Test
    fun `a document with no status does not bring one with it`() {
        // The create payload writes uid, displayName and the flags, and no status key at all.
        val doc = FirestoreUserDoc(uid = "u1", displayName = "Sam")

        assertEquals("", doc.status)
    }

    @Test
    fun `a server answer with no status does not bring one with it`() {
        assertEquals("", BackendUserDto(uid = "u1").status)
    }

    @Test
    fun `a local SUSPENDED survives a document that says nothing about status`() = runTest(dispatcher) {
        db.userDao().insertUser(
            UserProfile(uid = "u1", name = "Sam", ageVerified = true, status = "SUSPENDED")
        )

        repository().applyRemoteUserSnapshot(FirestoreUserDoc(uid = "u1", displayName = "Sam"))

        val stored = db.userDao().getUserProfileSync()
        assertEquals("SUSPENDED", stored?.status)
    }

    @Test
    fun `a fresh install with no status anywhere is not locked out`() {
        // No local row yet and no server summary yet: the row starts at the profile's own default,
        // and a status of "no news" must not close the app.
        val fresh = UserProfile(uid = "u1", ageVerified = true)

        assertEquals("ACTIVE", fresh.status)
        assertTrue(canEnterApp(fresh))
        assertTrue(canEnterApp(fresh.copy(status = "")))
        assertTrue(canEnterApp(fresh.copy(status = "  ")))
    }

    @Test
    fun `the three blocked statuses still block`() {
        val verified = UserProfile(uid = "u1", ageVerified = true)

        for (blocked in listOf("SUSPENDED", "BANNED", "DELETED", " suspended ", "banned")) {
            assertTrue(blocked, isBlockedAccountStatus(blocked))
            assertFalse(blocked, canEnterApp(verified.copy(status = blocked)))
        }
        assertFalse(canEnterApp(verified.copy(ageVerified = false)))
        assertFalse(canEnterApp(verified.copy(underageLocked = true)))
        assertFalse(canEnterApp(null))
    }
}
