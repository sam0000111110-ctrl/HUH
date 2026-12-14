package com.example.data.repository

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AyerDatabase
import com.example.data.model.FirestoreUserDoc
import com.example.data.model.SignedInAccount
import com.example.data.model.UserProfile
import com.example.data.remote.FirestoreChatService
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The sign-in sync writes a row built from the document it read. Until now nothing proved that.
 *
 * `AyerRepository` built its own `FirestoreChatService`, so under Robolectric the sign-in read failed
 * for want of a Firestore connection, the document came back null, and the branch that turns the
 * document into the profile row never ran in any test in this repo. The one test that needed a
 * document, `BioClearedAcrossDevicesTest`, called `applyRemoteUserSnapshot` directly for that reason,
 * and the sign-in path fix was verified by reading the adjacent field instead of by running it.
 *
 * These drive `syncSignedInAccount`, which is the body of `syncAuthenticatedUser`, with the service
 * replaced by a subclass that answers from a fixed result.
 *
 * What it proves: the document branch runs, its field mapping lands in the Room row, the read goes
 * through the injected service exactly once with this account's uid, a failed read still leaves the
 * row the fallback branch builds, and a first sync with no row and no document is a failure.
 *
 * What it does not prove: the four getter calls in `syncAuthenticatedUser` itself (`uid`,
 * `displayName`, `email`, `photoUrl` off the FirebaseUser) - a FirebaseUser cannot be built in a unit
 * test, which is what forced this split. It also says nothing about Firestore itself: the answer here
 * is the test's, not the server's.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SignInSyncTest {

    private val dispatcher = StandardTestDispatcher()
    private lateinit var app: Application
    private lateinit var db: AyerDatabase

    /**
     * What the FirebaseUser at the edge would hand over, with values no document here repeats: a row
     * that kept the token's name instead of the document's is the defect this file exists to catch.
     */
    private val account = SignedInAccount(
        uid = "u1",
        displayName = "Token Name",
        email = "token@example.com",
        photoUrl = null
    )

    private val document = FirestoreUserDoc(
        id = "u1",
        uid = "u1",
        displayName = "Remote Name",
        email = "remote@example.com",
        bio = "remote bio",
        country = "EG",
        countryCode = "EG",
        gender = "MALE",
        age = 33,
        ageVerified = true,
        ageVerificationStatus = "APPROVED",
        isHost = true,
        hostStatus = "APPROVED",
        agentCommissionPercent = 35,
        hostCommissionPercent = 45,
        pointsBalance = 250,
        profileVisibility = "FRIENDS",
        directMessagePermission = "FRIENDS"
    )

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

    private fun repository(service: FirestoreChatService) = AyerRepository(
        context = app,
        userDao = db.userDao(),
        transactionDao = db.transactionDao(),
        notificationDao = db.notificationDao(),
        pendingWriteDao = db.pendingWriteDao(),
        callDao = db.callDao(),
        platformApi = null,
        bearerTokenProvider = { "test-token" },
        firestoreChatService = service
    )

    @Test
    fun `the row is built from the document, not from what the row already held`() = runTest(dispatcher) {
        db.userDao().insertUser(
            UserProfile(
                uid = "u1",
                name = "Local Name",
                age = 21,
                bio = "local bio",
                isHost = false,
                hostStatus = "NONE"
            )
        )
        val service = FixedSignInService(app, Result.success(document))

        val result = repository(service).syncSignedInAccount(account)

        val row = db.userDao().getUserProfileSync()
        assertTrue(result.isSuccess)
        // The read is the injected one, and it was asked about this account: if the repository built
        // its own service again, or skipped the read, neither of these can hold.
        assertEquals(1, service.calls)
        assertEquals("u1", service.lastUid)
        // Every value below comes from the document. Skipping the document branch leaves the local
        // row inserted above, so each of these fails instead of passing quietly.
        assertEquals("Remote Name", row?.name)
        assertEquals(33, row?.age)
        assertEquals("EG", row?.country)
        assertEquals("remote bio", row?.bio)
        assertEquals(true, row?.isHost)
        assertEquals("APPROVED", row?.hostStatus)
        assertEquals(35, row?.agentCommissionPercent)
        assertEquals(45, row?.hostCommissionPercent)
        assertEquals(250, row?.pointsBalance)
        assertEquals("remote@example.com", row?.email)
        assertEquals("FRIENDS", row?.profileVisibility)
    }

    @Test
    fun `a first sync writes the document's row where the database had none`() = runTest(dispatcher) {
        val service = FixedSignInService(app, Result.success(document))

        val result = repository(service).syncSignedInAccount(account)

        assertTrue(result.isSuccess)
        val row = db.userDao().getUserProfileSync()
        assertEquals(1L, row?.id)
        assertEquals("u1", row?.uid)
        assertEquals("Remote Name", row?.name)
        // Derived from the account, not from the document: the code the app shows before any edit.
        assertEquals("HUH-U1", row?.referralCode)
    }

    @Test
    fun `a read that fails leaves the row the account builds, and a first sync is a failure`() =
        runTest(dispatcher) {
            val service = FixedSignInService(app, Result.failure(IOException("offline")))

            val result = repository(service).syncSignedInAccount(account)

            // The other branch: no document, so the row is the account's own, and a first sync that
            // read nothing is reported as a failure rather than a profile made of nulls.
            assertTrue(result.isFailure)
            val row = db.userDao().getUserProfileSync()
            assertEquals("Token Name", row?.name)
            assertEquals("token@example.com", row?.email)
            assertEquals(1, service.calls)
        }
}

/**
 * The sign-in read, answered from a fixed result: what a Firestore connection would have said.
 *
 * The counter is the proof that the read happened through the seam. The real service is open for
 * exactly this; under Robolectric it can only fail, and a failure is what hid the document branch.
 */
private class FixedSignInService(
    context: Context,
    private val answer: Result<FirestoreUserDoc>
) : FirestoreChatService(context) {

    var calls = 0
        private set

    var lastUid: String? = null
        private set

    override suspend fun syncUserOnSignIn(account: SignedInAccount): Result<FirestoreUserDoc> {
        calls += 1
        lastUid = account.uid
        return answer
    }
}
