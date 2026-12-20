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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * What the buyer is told after an unlock that did not charge them.
 *
 * Two shapes both used to speak when nothing had been charged: a 409 stage-sequence refusal (the
 * server's chargedStages is the count already paid, and the generic notice ran anyway) and a 200
 * replay of a stage already paid for (the server answers duplicate: true and charges nothing, while
 * the client said "coins deducted").
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PaidMediaUnlockOutcomeTest {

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
    fun `a stage-sequence refusal says nothing and syncs the paid stage`() = runTest(dispatcher) {
        val app = ApplicationProvider.getApplicationContext<Application>()
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        viewModel.unlockCall = { _, _, _, _ ->
            Result.failure(
                AyerRepository.PaidMediaStageOutOfSequence(
                    "افتح المراحل بالترتيب",
                    deliveredStage = 2,
                    priceCoins = 100
                )
            )
        }

        viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0)
        advanceUntilIdle()

        assertNull("a refusal that charged nothing must not raise a notice", viewModel.uiNotice.value)
        assertTrue(
            "no refund affordance for a charge that never happened",
            !viewModel.paidMediaChargedMessages.value.contains("msg_1")
        )
        assertEquals(
            "the bubble learns the stage the server holds",
            2,
            viewModel.paidMediaPaidStages.value["msg_1"]
        )
    }

    @Test
    fun `a replayed stage does not claim coins were deducted`() = runTest(dispatcher) {
        val app = ApplicationProvider.getApplicationContext<Application>()
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        viewModel.unlockCall = { _, _, _, _ ->
            Result.success(
                AyerRepository.PaidMediaStageContract(
                    deliveredStage = 1,
                    duplicate = true,
                    chargedStages = 1
                )
            )
        }

        viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0, stage = 1)
        advanceUntilIdle()

        assertNull("a replay charged nothing, so there is no deduction to announce", viewModel.uiNotice.value)
        assertEquals(1, viewModel.paidMediaPaidStages.value["msg_1"])
    }
}
