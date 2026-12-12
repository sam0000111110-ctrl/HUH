package com.example.data.repository

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.data.local.AyerDatabase
import com.example.data.remote.BackendLedgerEntryDto
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BackendUserDto
import com.example.data.remote.BackendWalletDto
import com.example.data.remote.FeatureFlagsDto
import com.example.data.remote.WalletSummaryResponseDto
import java.lang.reflect.Proxy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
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
import retrofit2.Response

/**
 * P6-01: the wallet history screen may not print a page's sums as lifetime figures.
 *
 * The server's wallet summary carries at most 200 ledger entries, and the client replaces its table
 * with exactly those on every refresh. So the two aggregates the history screen shows cover the last
 * page of a long account's ledger, while the labels on them say "total". The repository now records
 * whether the page was full - the only signal the client has that older entries exist - so the screen
 * can say which window the figures cover.
 *
 * The repository-level half is run here. The screen's use of the flag is a Compose change and is
 * covered by reading `TransactionHistoryScreen` rather than by running it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WalletHistoryWindowTest {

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

    private fun api(entries: List<BackendLedgerEntryDto>): BackendPlatformApi =
        Proxy.newProxyInstance(
            BackendPlatformApi::class.java.classLoader,
            arrayOf<Class<*>>(BackendPlatformApi::class.java)
        ) { proxy, method, args ->
            when (method.name) {
                "equals" -> proxy === args?.getOrNull(0)
                "hashCode" -> System.identityHashCode(proxy)
                "toString" -> "a BackendPlatformApi the test answers"
                "getWalletSummary" -> Response.success(
                    WalletSummaryResponseDto(
                        user = BackendUserDto(uid = "u1"),
                        wallet = BackendWalletDto(pointsBalance = 100),
                        transactions = entries,
                        featureFlags = FeatureFlagsDto()
                    )
                )
                else -> throw AssertionError("unstubbed ${method.name}")
            }
        } as BackendPlatformApi

    private fun repository(api: BackendPlatformApi) = AyerRepository(
        context = app,
        userDao = db.userDao(),
        transactionDao = db.transactionDao(),
        notificationDao = db.notificationDao(),
        pendingWriteDao = db.pendingWriteDao(),
        callDao = db.callDao(),
        platformApi = api,
        bearerTokenProvider = { "test-token" }
    )

    private fun entry(amount: Int) = BackendLedgerEntryDto(
        entryUuid = "e$amount",
        type = if (amount > 0) "DAILY_BONUS" else "GIFT_SENT",
        amount = amount,
        balanceAfter = 100,
        description = "entry $amount",
        timestamp = 1_000L
    )

    @Test
    fun `a full page of entries means the figures cover a window, not the account`() = runTest(dispatcher) {
        val full = (1..AyerRepository.WALLET_LEDGER_LIMIT).map { entry(it) }
        val repo = repository(api(full))
        assertFalse("nothing has been read yet", repo.historyWindowTruncated.value)

        assertTrue(repo.refreshWalletFromBackend().isSuccess)

        assertTrue(
            "the server filled the page, so older entries exist and the screen's totals are that " +
                "page's totals",
            repo.historyWindowTruncated.value
        )
    }

    @Test
    fun `a short page is the whole history and its totals are the account's`() = runTest(dispatcher) {
        val repo = repository(api(listOf(entry(50), entry(-20), entry(5))))

        assertTrue(repo.refreshWalletFromBackend().isSuccess)

        assertFalse(repo.historyWindowTruncated.value)
        assertEquals(3, db.transactionDao().getTransactionCount().first())
    }
}
