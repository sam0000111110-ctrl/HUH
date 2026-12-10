package com.example

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AyerDatabase
import com.example.data.model.FirestoreUserDoc
import com.example.data.model.UserProfile
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BackendUserDto
import com.example.data.remote.BackendWalletDto
import com.example.data.remote.EarningsAvailabilityDto
import com.example.data.remote.FeatureFlagsDto
import com.example.data.remote.WalletSummaryResponseDto
import com.example.data.repository.AyerRepository
import java.lang.reflect.Proxy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import retrofit2.Response

/**
 * A document or an answer that says nothing about verification must not un-verify an adult.
 *
 * `FirestoreUserDoc.ageVerified` and `BackendUserDto.ageVerified` both defaulted to `false`, so a
 * document that carried no `ageVerified` field arrived at the merge reading as an explicit false
 * and overwrote the row. The same default sat on the server's summary: a wallet refresh whose
 * answer omitted the field cleared the row every time.
 *
 * Cases 1 and 2 pin the two wire types, which is the model half. Case 3 is the one with weight: it
 * runs `applyRemoteUserSnapshot` against a real in-memory Room row that is already `true`, hands it
 * a document with no field, and asserts the row is still verified. Case 5 does the same for the
 * summary merge in `applyAuthoritativeSummary`, which no test touched before this one. Cases 4 and
 * 6 are guards: an explicit false is how verification is withdrawn, and it must still land on both
 * paths.
 *
 * Expected red set with the change reverted: cases 1, 2, 3 and 5. 1 and 2 fail on the restored
 * non-null defaults; 3 on `doc.ageVerified ?: false`; 5 on the status line, because the summary's
 * `ageVerificationStatus` was non-null and defaulted to "UNVERIFIED", so an answer that omitted
 * both fields left the row `true` / "UNVERIFIED". Guards 4 and 6 stay green either way, which is
 * what makes them guards. No CI run has confirmed this set yet.
 *
 * Case 7 is a different producer and a different red: it drives a real refusal
 * (`AGE_VERIFICATION_REQUIRED`) through `submitModerationSample` over a row at `true` / "APPROVED",
 * and it fails against the code before this branch's pair rule in `applySecurityChange`, which
 * wrote the false flag and left the status alone.
 *
 * The first-sync mapping has no seam - it runs inside the sign-in path and needs FirebaseAuth - so
 * it is read, not executed here.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AgeVerifiedAbsenceTest {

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

    private fun repository(api: BackendPlatformApi? = null) = AyerRepository(
        context = app,
        userDao = db.userDao(),
        transactionDao = db.transactionDao(),
        notificationDao = db.notificationDao(),
        pendingWriteDao = db.pendingWriteDao(),
        callDao = db.callDao(),
        platformApi = api,
        bearerTokenProvider = { "test-token" }
    )

    /**
     * A [BackendPlatformApi] that answers only [getWalletSummary], and throws on any other call, so
     * a test cannot pass on a request it did not mean to make.
     */
    private fun api(user: BackendUserDto, refusal: String? = null): BackendPlatformApi =
        Proxy.newProxyInstance(
            BackendPlatformApi::class.java.classLoader,
            arrayOf<Class<*>>(BackendPlatformApi::class.java)
        ) { proxy, method, _ ->
            when (method.name) {
                "equals" -> false
                "hashCode" -> System.identityHashCode(proxy)
                "toString" -> "a BackendPlatformApi the test answers"
                "getWalletSummary" -> Response.success(
                    WalletSummaryResponseDto(
                        user = user,
                        wallet = BackendWalletDto(pointsBalance = 0, hostEarningsCoins = 0),
                        featureFlags = FeatureFlagsDto(),
                        earningsAvailability = EarningsAvailabilityDto(availableEarningsCoins = 0)
                    )
                )
                "submitModerationSample" -> {
                    val code = requireNotNull(refusal) { "this test did not ask for a refusal" }
                    // The type argument is explicit: inside a Proxy the target return type is
                    // erased, so inference has nothing to work from (compileDebugUnitTestKotlin
                    // failed on it at :126 in run 148901723213).
                    Response.error<Any>(
                        403,
                        "{\"error\":\"$code\",\"message\":\"refused\"}"
                            .toResponseBody("application/json".toMediaType())
                    )
                }
                else -> error("unexpected call: ${method.name}")
            }
        } as BackendPlatformApi

    @Test
    fun `a document with no ageVerified does not bring one with it`() {
        assertNull(FirestoreUserDoc(uid = "u1", displayName = "Sam").ageVerified)
    }

    @Test
    fun `a server answer with no ageVerified does not bring one with it`() {
        assertNull(BackendUserDto(uid = "u1").ageVerified)
    }

    @Test
    fun `a verified adult stays verified when the document says nothing about it`() = runTest(dispatcher) {
        db.userDao().insertUser(
            UserProfile(uid = "u1", name = "Sam", ageVerified = true, ageVerificationStatus = "APPROVED")
        )

        repository().applyRemoteUserSnapshot(FirestoreUserDoc(uid = "u1", displayName = "Sam"))

        val stored = db.userDao().getUserProfileSync()
        assertEquals(true, stored?.ageVerified)
        // The pair has to stay consistent: the status beside the flag is the same fact.
        assertEquals("APPROVED", stored?.ageVerificationStatus)
    }

    @Test
    fun `a document that says false still clears verification`() = runTest(dispatcher) {
        db.userDao().insertUser(
            UserProfile(uid = "u1", name = "Sam", ageVerified = true, ageVerificationStatus = "APPROVED")
        )

        repository().applyRemoteUserSnapshot(
            FirestoreUserDoc(
                uid = "u1",
                displayName = "Sam",
                ageVerified = false,
                ageVerificationStatus = "REJECTED"
            )
        )

        val stored = db.userDao().getUserProfileSync()
        assertEquals(false, stored?.ageVerified)
        assertEquals("REJECTED", stored?.ageVerificationStatus)
    }

    @Test
    fun `a wallet summary that omits ageVerified keeps the row verified`() = runTest(dispatcher) {
        db.userDao().insertUser(
            UserProfile(uid = "u1", name = "Sam", ageVerified = true, ageVerificationStatus = "APPROVED")
        )

        val result = repository(api(BackendUserDto(uid = "u1"))).refreshWalletFromBackend()

        assertEquals(true, result.isSuccess)
        val stored = db.userDao().getUserProfileSync()
        assertEquals(true, stored?.ageVerified)
        assertEquals("APPROVED", stored?.ageVerificationStatus)
    }

    @Test
    fun `a refusal that turns verification off does not leave the row saying APPROVED`() = runTest(dispatcher) {
        db.userDao().insertUser(
            UserProfile(uid = "u1", name = "Sam", ageVerified = true, ageVerificationStatus = "APPROVED")
        )

        // The server refuses an authenticated call because the account is not verified. The change
        // it carries is `ageVerified = false` and nothing about the status, which used to leave the
        // row saying APPROVED beside a false flag: the age screen showed "verified" while the gate
        // closed the app on the same row.
        val result = repository(api(BackendUserDto(uid = "u1"), refusal = "AGE_VERIFICATION_REQUIRED"))
            .submitModerationSample(textContent = "a frame")

        assertTrue("the call is refused", result.isFailure)
        val stored = db.userDao().getUserProfileSync()
        assertEquals(false, stored?.ageVerified)
        assertEquals("UNVERIFIED", stored?.ageVerificationStatus)
    }

    @Test
    fun `a wallet summary that says false clears the row`() = runTest(dispatcher) {
        db.userDao().insertUser(
            UserProfile(uid = "u1", name = "Sam", ageVerified = true, ageVerificationStatus = "APPROVED")
        )

        val result = repository(
            api(BackendUserDto(uid = "u1", ageVerified = false, ageVerificationStatus = "REJECTED"))
        ).refreshWalletFromBackend()

        assertEquals(true, result.isSuccess)
        val stored = db.userDao().getUserProfileSync()
        assertEquals(false, stored?.ageVerified)
    }
}
