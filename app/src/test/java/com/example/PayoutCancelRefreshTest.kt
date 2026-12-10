package com.example

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AyerDatabase
import com.example.data.remote.AgencyDashboardResponseDto
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BackendUserDto
import com.example.data.remote.BackendWalletDto
import com.example.data.remote.CreatePayoutRequestDto
import com.example.data.remote.CreatePayoutResponseDto
import com.example.data.remote.EarningsAvailabilityDto
import com.example.data.remote.FeatureFlagsDto
import com.example.data.remote.PayoutRequestDto
import com.example.data.remote.WalletSummaryResponseDto
import com.example.data.repository.AyerRepository
import com.example.ui.AyerViewModel
import com.example.ui.cancelPayout
import java.io.IOException
import java.lang.reflect.Proxy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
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
import retrofit2.Response

/**
 * The balance refresh behind the cancel button, run instead of read.
 *
 * The cancel button shipped in #787 with the refresh already in the repository: the cancel answer
 * carries the wallet but not the withdrawable figure the screen shows, so the path re-reads the
 * wallet and the dashboard after it. Nothing called it - the four screenshot cases build a
 * `PayoutRequestDto` by hand and render the card - so the sequence was correct only as far as
 * reading it could tell.
 *
 * Two assertions carry the proof, and each fails if its own step is removed from
 * `AyerRepository.cancelPayoutRequest`:
 *
 *  - removing `refreshWalletFromBackend()` leaves the withdrawable figure at the number that was on
 *    screen before the cancel instead of the refetched one;
 *  - removing `applyAuthoritativeSummary(wallet = body.wallet)` leaves the balance at its pre-cancel
 *    value when the refetch fails, because then nothing else can write it.
 *
 * The seam is the bearer token. The api was already a constructor parameter, but the token comes
 * from a `FirebaseAuth` static, so every authenticated path answered `err_login_required` in a test
 * before reaching the server.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PayoutCancelRefreshTest {

    private val dispatcher = StandardTestDispatcher()
    private lateinit var app: Application
    private lateinit var db: AyerDatabase

    private val payoutsOn = FeatureFlagsDto(payoutsEnabled = true, agenciesEnabled = true)
    private val payoutsOnly = FeatureFlagsDto(payoutsEnabled = true)

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        app = ApplicationProvider.getApplicationContext()
        // Both executors run on the calling thread, so a DAO write is finished when the call that
        // made it returns and no assertion waits on a background thread.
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

    private fun repository(api: BackendPlatformApi, flags: FeatureFlagsDto) = AyerRepository(
        context = app,
        userDao = db.userDao(),
        transactionDao = db.transactionDao(),
        notificationDao = db.notificationDao(),
        pendingWriteDao = db.pendingWriteDao(),
        callDao = db.callDao(),
        platformApi = api,
        bearerTokenProvider = { "test-token" }
    ).apply { setFeatureFlagsForTesting(flags) }

    /**
     * A [BackendPlatformApi] whose answers come from [answer].
     *
     * The interface has seventy suspend functions and the cancel path uses three of them, so a class
     * that implemented all seventy would be mostly `error()` around the three that matter. A proxy
     * returns the value straight out of the handler, which is what a suspend function that never
     * suspends does, so the call site cannot tell the difference. A method the test did not answer
     * throws with its own name: a test cannot pass on a call it did not mean to make.
     */
    private fun api(answer: (String) -> Any): BackendPlatformApi =
        Proxy.newProxyInstance(
            BackendPlatformApi::class.java.classLoader,
            arrayOf<Class<*>>(BackendPlatformApi::class.java)
        ) { proxy, method, args ->
            when (method.name) {
                "equals" -> proxy === args?.getOrNull(0)
                "hashCode" -> System.identityHashCode(proxy)
                "toString" -> "a BackendPlatformApi the test answers"
                else -> answer(method.name)
            }
        } as BackendPlatformApi

    /**
     * The same proxy, with the arguments handed to [answer] as well as the name.
     *
     * The create path's proof is about what the repository puts on the wire - the bearer header and
     * the request body - so the test has to see the arguments, not only which method was called.
     */
    private fun apiWithArgs(answer: (String, Array<out Any?>?) -> Any): BackendPlatformApi =
        Proxy.newProxyInstance(
            BackendPlatformApi::class.java.classLoader,
            arrayOf<Class<*>>(BackendPlatformApi::class.java)
        ) { proxy, method, args ->
            when (method.name) {
                "equals" -> proxy === args?.getOrNull(0)
                "hashCode" -> System.identityHashCode(proxy)
                "toString" -> "a BackendPlatformApi the test answers"
                else -> answer(method.name, args)
            }
        } as BackendPlatformApi

    private fun wallet(points: Int, earnings: Int) =
        BackendWalletDto(pointsBalance = points, hostEarningsCoins = earnings)

    private fun walletSummary(
        points: Int,
        withdrawable: Int,
        flags: FeatureFlagsDto = payoutsOn
    ) = WalletSummaryResponseDto(
        user = BackendUserDto(uid = "host_1"),
        wallet = wallet(points, withdrawable),
        // The wallet read republishes the flags, so this has to be the set the test wants in force
        // after the read, not just before it.
        featureFlags = flags,
        earningsAvailability = EarningsAvailabilityDto(availableEarningsCoins = withdrawable)
    )

    private fun cancelledRequest() =
        PayoutRequestDto(id = "req_1", uid = "host_1", amountCoins = 400, status = "CANCELLED")

    private fun dashboard() = AgencyDashboardResponseDto(
        user = BackendUserDto(uid = "host_1"),
        wallet = wallet(900, 300),
        payouts = listOf(cancelledRequest())
    )

    @Test
    fun `a cancel leaves the withdrawable figure at the refetched one and the notice at the server's amount`() =
        runTest(dispatcher) {
            var walletReads = 0
            val fakeApi = api { name ->
                when (name) {
                    // The first read is what the screen shows before the cancel; the second is the
                    // refresh the cancel path runs. They differ on purpose: with the same figure the
                    // assertion below could not tell a refresh from the number already on screen.
                    "getWalletSummary" -> Response.success(
                        if (++walletReads == 1) walletSummary(500, 500) else walletSummary(500, 300)
                    )
                    "cancelPayoutRequest" -> Response.success(
                        CreatePayoutResponseDto(request = cancelledRequest(), wallet = wallet(500, 500))
                    )
                    "getAgencyDashboard" -> Response.success(dashboard())
                    else -> throw AssertionError("unstubbed $name")
                }
            }
            val repo = repository(fakeApi, payoutsOn)
            assertTrue(repo.refreshWalletFromBackend().isSuccess)
            assertEquals(500, repo.earningsAvailability.value?.availableEarningsCoins)

            val viewModel = AyerViewModel(app)
            // The ViewModel's featureFlags is the flow of the repository it built in init, so the
            // flag goes on there; the repository under test carries its own.
            viewModel.repository.setFeatureFlagsForTesting(payoutsOn)
            viewModel.repository = repo

            // The card showed 500 when the button was tapped; the server answers 400 because the
            // clawback moved the request's own amount. The notice must carry the server's number.
            viewModel.cancelPayout("req_1", amountCoins = 500)
            advanceUntilIdle()

            assertEquals(app.getString(R.string.vm_payout_cancelled, 400), viewModel.uiNotice.value)
            assertEquals(300, repo.earningsAvailability.value?.availableEarningsCoins)
        }

    @Test
    fun `a failed refetch still applies the wallet the cancel response carried`() =
        runTest(dispatcher) {
            var walletReads = 0
            val fakeApi = api { name ->
                when (name) {
                    // The cancel itself succeeds; the read that follows it fails, which is the case
                    // this test is about. The agencies flag stays off here so the dashboard refresh
                    // cannot write the wallet: whatever the balance shows came from the cancel body.
                    "getWalletSummary" ->
                        if (++walletReads == 1) Response.success(walletSummary(500, 500, payoutsOnly))
                        else throw IOException("offline")
                    "cancelPayoutRequest" -> Response.success(
                        CreatePayoutResponseDto(request = cancelledRequest(), wallet = wallet(900, 500))
                    )
                    else -> throw AssertionError("unstubbed $name")
                }
            }
            val repo = repository(fakeApi, payoutsOnly)
            assertTrue(repo.refreshWalletFromBackend().isSuccess)

            val res = repo.cancelPayoutRequest("req_1")

            assertTrue(res.isSuccess)
            assertEquals(900, db.userDao().getUserProfileSync()?.pointsBalance)
            // The refetch failed, so the figure the screen reads is still the pre-cancel one. A
            // failed read must not clear it and must not invent one.
            assertEquals(500, repo.earningsAvailability.value?.availableEarningsCoins)
        }

    /**
     * The create path, run instead of read.
     *
     * `requestBankPayout` was the one authenticated payout path no test drove: `createPayoutRequest`
     * had no caller anywhere under app/src/test. The cancel path proved the seam works for a call
     * that answers a request; this is the call that creates one, and it is the first place in the
     * tree where a test can assert the bearer reaches the wire instead of being refused inside
     * `getBearerHeader()`.
     *
     * What it cannot prove, and does not claim: that the server accepts the request, that OkHttp
     * serializes the header as written, or that a real Firebase token ever comes back. The api here
     * is a proxy and the token is a literal.
     */
    @Test
    fun `a bank payout request carries the bearer, the trimmed bank fields and a fresh key per tap`() =
        runTest(dispatcher) {
            val bearers = mutableListOf<String?>()
            val bodies = mutableListOf<CreatePayoutRequestDto>()
            val fakeApi = apiWithArgs { name, args ->
                when (name) {
                    "createPayoutRequest" -> {
                        bearers += args?.getOrNull(0) as String?
                        bodies += args?.getOrNull(1) as CreatePayoutRequestDto
                        Response.success(
                            CreatePayoutResponseDto(
                                request = PayoutRequestDto(
                                    id = "req_2",
                                    uid = "host_1",
                                    amountCoins = 500,
                                    status = "PENDING_REVIEW"
                                ),
                                // 900 can only come from this body: nothing else in the path writes
                                // the points balance on a successful create.
                                wallet = wallet(900, 500)
                            )
                        )
                    }
                    // The success path refreshes the dashboard after it applies the wallet, and that
                    // refresh writes `pointsBalance` too. It is made to fail here on purpose: with a
                    // dashboard that carries 900 as well, the balance assertion below would pass
                    // whichever of the two writes happened, and removing the wallet write from
                    // `requestBankPayout` would leave the test green. Offline, 900 can only come
                    // from the create response body.
                    "getAgencyDashboard" -> throw IOException("offline")
                    else -> throw AssertionError("unstubbed $name")
                }
            }
            val repo = repository(fakeApi, payoutsOn)

            val res = repo.requestBankPayout(
                amountCoins = 500,
                payoutMethod = "BANK_TRANSFER",
                bankAccountHolder = "  Sam Adam  ",
                bankName = "  NBE  ",
                ibanOrAccount = "  EG3800190005000000002631  "
            )

            assertTrue("the create must succeed, not be refused before the call", res.isSuccess)
            // The token reaches the wire call as the header the server expects, not as a refusal.
            assertEquals("Bearer test-token", bearers.single())
            val body = bodies.single()
            assertEquals(500, body.amountCoins)
            assertEquals("Sam Adam", body.bankAccountHolder)
            assertEquals("NBE", body.bankName)
            assertEquals("EG3800190005000000002631", body.ibanOrAccount)
            assertTrue("one key per tap", body.idempotencyKey.isNotEmpty())
            assertEquals("req_2", res.getOrNull()?.id)
            // Only the create response body can put 900 in the row: the dashboard refresh threw, so
            // this fails if `applyAuthoritativeSummary(wallet = created.wallet)` is removed.
            assertEquals(900, db.userDao().getUserProfileSync()?.pointsBalance)

            // A second tap is a new attempt, so it mints a new key; reusing one would make the
            // server answer the first request instead of creating the second.
            val second = repo.requestBankPayout(
                amountCoins = 500,
                payoutMethod = "BANK_TRANSFER",
                bankAccountHolder = " Sam Adam ",
                bankName = " NBE ",
                ibanOrAccount = " EG3800190005000000002631 "
            )
            assertTrue(second.isSuccess)
            assertEquals(2, bodies.size)
            assertTrue(
                "a second tap must not reuse the first tap's key",
                bodies[1].idempotencyKey != bodies[0].idempotencyKey
            )
        }
}
