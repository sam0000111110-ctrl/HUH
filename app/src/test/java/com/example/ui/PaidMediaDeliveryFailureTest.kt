package com.example.ui

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.example.data.repository.AyerRepository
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The server charges first and delivers second. When the delivery fails the coins are already
 * gone, so the buyer must not be left with a stale balance and no way to ask for them back.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PaidMediaDeliveryFailureTest {

    private val dispatcher = StandardTestDispatcher()

    /** The ViewModel the current test built, so [tearDown] can stop its work before Main goes back. */
    private lateinit var viewModel: AyerViewModel

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
    }

    @After
    fun tearDown() {
        if (this::viewModel.isInitialized) {
            runTest(dispatcher) { viewModel.workJobForTesting.cancelAndJoin() }
        }
        Dispatchers.resetMain()
    }

    @Test
    fun `a delivery failure after the charge refreshes the balance and keeps the refund reachable`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            viewModel = AyerViewModel(app)
            // The unlock path is behind the server's paid-media flag, which a unit test cannot fetch.
            viewModel.paidMediaEnabledForTesting = true
            var refreshes = 0
            viewModel.unlockCall = { _, _, _, _ ->
                Result.failure(
                    AyerRepository.PaidMediaChargeWithoutDelivery(
                        "تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.",
                        chargedStages = 1,
                        chargedTotal = 25
                    )
                )
            }
            viewModel.walletRefreshCall = { refreshes++ }

            viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0)
            advanceUntilIdle()

            assertEquals("the balance is re-read from the server after a failed delivery", 1, refreshes)
            assertTrue(
                "the buyer can still ask for the coins that left",
                viewModel.paidMediaChargedMessages.value.contains("msg_1")
            )
        }

    /**
     * An image sent before staged renditions shipped is charged in one entry, and the server
     * reports it with chargedStages 0 and the whole price in chargedTotal. The same failure has to
     * reach the buyer the same way.
     */
    @Test
    fun `a single-charge delivery failure is treated as a charge that landed`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            viewModel = AyerViewModel(app)
            // The unlock path is behind the server's paid-media flag, which a unit test cannot fetch.
            viewModel.paidMediaEnabledForTesting = true
            var refreshes = 0
            viewModel.unlockCall = { _, _, _, _ ->
                Result.failure(
                    AyerRepository.PaidMediaChargeWithoutDelivery(
                        "تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.",
                        chargedStages = 0,
                        chargedTotal = 50
                    )
                )
            }
            viewModel.walletRefreshCall = { refreshes++ }

            viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_2", price = 0)
            advanceUntilIdle()

            assertEquals("the balance is re-read from the server after a failed delivery", 1, refreshes)
            assertTrue(
                "the buyer can still ask for the coins that left",
                viewModel.paidMediaChargedMessages.value.contains("msg_2")
            )
        }
}
