package com.example.ui

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.example.R
import com.example.data.local.AyerDatabase
import com.example.data.remote.BackendPlatformApi
import com.example.data.remote.BlockedUsersResponseDto
import com.example.data.remote.FeatureFlagsDto
import com.example.data.repository.AyerRepository
import java.io.IOException
import java.lang.reflect.Proxy
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import retrofit2.Response

/**
 * P6-04: a safety control may not announce a write that did not happen.
 *
 * Two shapes of the same defect. Blocking answered success with the uid held only in memory, so a
 * block made offline was shown as done and then disappeared from the next snapshot. And the four
 * privacy switches wrote to the document in a fire-and-forget coroutine, so the switch said "saved"
 * before the request left the device and the answer was never read.
 *
 * Each test below fails on the tree before the fix: the block came back successful, the notice said
 * "blocked", and the switch kept a value the account never took.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SafetyWriteHonestyTest {

    private val dispatcher = StandardTestDispatcher()

    /** The ViewModel the current test built, so [tearDown] can stop its work before Main goes back. */
    private lateinit var viewModel: AyerViewModel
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
        if (this::viewModel.isInitialized) {
            runTest(dispatcher) { viewModel.workJobForTesting.cancelAndJoin() }
        }
        Dispatchers.resetMain()
        db.close()
    }

    private fun repository(api: BackendPlatformApi) = AyerRepository(
        context = app,
        userDao = db.userDao(),
        transactionDao = db.transactionDao(),
        notificationDao = db.notificationDao(),
        pendingWriteDao = db.pendingWriteDao(),
        callDao = db.callDao(),
        platformApi = api,
        bearerTokenProvider = { "test-token" }
    ).apply { setFeatureFlagsForTesting(FeatureFlagsDto()) }

    /**
     * A [BackendPlatformApi] whose answers come from [answer], in the shape the payout test uses: a
     * method the test did not answer throws with its own name, so a test cannot pass on a call it did
     * not mean to make.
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

    @Test
    fun `a block that never reached the server is not reported as a block`() = runTest(dispatcher) {
        val repo = repository(api { name ->
            when (name) {
                "blockUser" -> throw IOException("offline")
                else -> throw AssertionError("unstubbed $name")
            }
        })

        val result = repo.blockUser("u_blocked")

        assertTrue("a block that did not land must come back as a failure", result.isFailure)
        assertFalse(
            "the uid was kept as blocked in memory even though the server never heard about it",
            repo.blockedUserIds.value.contains("u_blocked")
        )
    }

    @Test
    fun `a block the server confirmed is kept`() = runTest(dispatcher) {
        val repo = repository(api { name ->
            when (name) {
                "blockUser" -> Response.success(BlockedUsersResponseDto(blockedUsers = listOf("u_blocked")))
                else -> throw AssertionError("unstubbed $name")
            }
        })

        val result = repo.blockUser("u_blocked")

        assertTrue(result.isSuccess)
        assertTrue(repo.blockedUserIds.value.contains("u_blocked"))
    }

    @Test
    fun `an unblock that never reached the server is not reported as an unblock`() = runTest(dispatcher) {
        val repo = repository(api { name ->
            when (name) {
                "unblockUser" -> throw IOException("offline")
                else -> throw AssertionError("unstubbed $name")
            }
        })

        val result = repo.unblockUser("u_blocked")

        assertTrue(result.isFailure)
    }

    @Test
    fun `the block notice says the block failed when it did`() = runTest(dispatcher) {
        val repo = repository(api { name ->
            when (name) {
                "blockUser" -> throw IOException("offline")
                else -> throw AssertionError("unstubbed $name")
            }
        })
        viewModel = AyerViewModel(app)
        viewModel.repository = repo

        viewModel.blockUser("u_blocked")
        advanceUntilIdle()

        assertEquals(app.getString(R.string.vm_block_failed), viewModel.uiNotice.value)
    }

    @Test
    fun `a privacy switch goes back and says so when the write does not land`() = runTest(dispatcher) {
        val repo = repository(api { name -> throw AssertionError("unstubbed $name") })
        viewModel = AyerViewModel(app)
        viewModel.repository = repo
        assertTrue("the switch starts visible", viewModel.showOnlineStatus.value)

        // No Firebase user and no Firestore document in this test, so the write cannot land: exactly
        // the offline case the audit described.
        viewModel.setShowOnlineStatus(false)
        advanceUntilIdle()

        assertTrue(
            "the switch kept a value the account never took, so the screen and the document disagree",
            viewModel.showOnlineStatus.value
        )
        assertNotEquals(
            "the switch announced the new value while the write had not landed",
            app.getString(R.string.vm_online_status_hidden),
            viewModel.uiNotice.value
        )
        assertTrue(
            "nothing told the user the setting did not save",
            !viewModel.uiNotice.value.isNullOrBlank()
        )
    }
}
