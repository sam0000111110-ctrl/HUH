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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The refund action on a paid message used to be remembered only by the session that watched the
 * delivery fail, so closing the app took away the visible way to claim coins the server had already
 * charged. The record survives on this device now, but the write can be lost to a process death and
 * a charge made on another device was never here at all, so the server's own charge rows are the
 * answer a restart starts from.
 *
 * These tests pin what the app does with that answer: a purchase it says is still owed comes back as
 * an action, one it says is settled goes away, and one it says nothing about is left as it was.
 *
 * **Why every test here stops its ViewModel before it ends.** This class failed once on `main` at
 * 95b2a2fc: `a read that fails leaves the record exactly as it was` threw `IllegalStateException`
 * from `PaidMediaRecoverySeedTest.kt:47` - `Dispatchers.resetMain()` in [tearDown], in the version of
 * this file that failed - caused by a `Throwable` at `TestMainDispatcher.kt:76`. Those two lines are the concurrent-read check in
 * kotlinx-coroutines-test: line 76 is the reader location a `NonConcurrentlyModifiable` getter
 * records, and the setter throws "Dispatchers.Main is used concurrently with setting it" when it
 * finds one. So a coroutine resumed on `Dispatchers.Main` from a real thread while the test was
 * resetting Main - the assertion had already passed and the failure was in the harness, not in the
 * code under test.
 *
 * The real thread is the ViewModel's own doing: its `init` reads the stored record through DataStore
 * and it reads the call-governance row through Room, and both suspend on executors this test does not
 * own. Waiting for those jobs inside [runTest] (where the scheduler is still being driven) makes the
 * end of the test a point in time instead of a race, so the next run cannot flip on scheduling.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PaidMediaRecoverySeedTest {

    private val dispatcher = StandardTestDispatcher()

    private lateinit var app: Application

    /**
     * The ViewModel under test, held here only so [tearDown] can stop its work before Main goes back.
     *
     * Each test builds it at the top of its own body, which is where it was built before this class
     * stopped its ViewModel at all, and that position is load-bearing: the `init` block queues a read
     * of the stored record, so a ViewModel built in `setUp` would run that read before the test had
     * said anything about paid media. `with paid media off nothing is asked and nothing changes`
     * depends on the order - it asserts nothing was asked, and with the ViewModel built a step early
     * the class went red on CI at 5afe899b.
     */
    private lateinit var viewModel: AyerViewModel

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        app = ApplicationProvider.getApplicationContext()
    }

    @After
    fun tearDown() {
        // Cancel first, then wait: a coroutine still suspended on DataStore's IO or Room's query
        // executor resumes with a cancellation on that thread, and that resumption dispatches to
        // Dispatchers.Main. Joining inside runTest lets the scheduler run those resumptions while
        // Main is still ours, which is the whole point - resetting Main with one still in flight is
        // the failure this class hit on main.
        if (this::viewModel.isInitialized) {
            runTest(dispatcher) { viewModel.workJobForTesting.cancelAndJoin() }
        }
        Dispatchers.resetMain()
    }

    private fun purchase(messageId: String, coins: Int = 50, refunded: Boolean = false) =
        AyerRepository.PaidMediaChargedPurchase(
            chatId = "buyer_seller",
            messageId = messageId,
            undeliveredCoins = coins,
            refunded = refunded
        )

    /** Puts a debt in the record the way a live delivery failure does, without a server. */
    private fun recordSessionFailure(viewModel: AyerViewModel, messageId: String) {
        viewModel.unlockCall = { _, _, _, _ ->
            Result.failure(
                AyerRepository.PaidMediaChargeWithoutDelivery(
                    "تعذر تسليم المحتوى بعد الدفع. حاول الفتح مرة أخرى، لن تُخصم نقاط إضافية.",
                    chargedStages = 1,
                    chargedTotal = 25
                )
            )
        }
        viewModel.walletRefreshCall = { }
        viewModel.unlockMediaMessage(friendId = "friend_1", messageId = messageId, price = 0)
    }

    @Test
    fun `a restart rebuilds the refund action from the server's own record`() = runTest(dispatcher) {
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        viewModel.paidMediaRecoveryCall = { Result.success(listOf(purchase("msg_9"))) }

        viewModel.seedPaidMediaChargedFromServer()

        assertTrue(
            "the buyer who paid and got nothing sees the way back without having watched the failure",
            viewModel.paidMediaChargedMessages.value.contains("msg_9")
        )
    }

    @Test
    fun `an answer that says the money is back takes the action away`() = runTest(dispatcher) {
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        recordSessionFailure(viewModel, "msg_1")
        advanceUntilIdle()
        assertTrue(viewModel.paidMediaChargedMessages.value.contains("msg_1"))

        viewModel.paidMediaRecoveryCall = { Result.success(listOf(purchase("msg_1", coins = 0, refunded = true))) }
        viewModel.seedPaidMediaChargedFromServer()

        assertFalse(
            "the money is back, so the app must not offer the request again",
            viewModel.paidMediaChargedMessages.value.contains("msg_1")
        )
    }

    @Test
    fun `an answer that says the content arrived takes the action away`() = runTest(dispatcher) {
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        recordSessionFailure(viewModel, "msg_1")
        advanceUntilIdle()

        viewModel.paidMediaRecoveryCall = { Result.success(listOf(purchase("msg_1", coins = 0))) }
        viewModel.seedPaidMediaChargedFromServer()

        assertFalse(viewModel.paidMediaChargedMessages.value.contains("msg_1"))
    }

    @Test
    fun `a read that fails leaves the record exactly as it was`() = runTest(dispatcher) {
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        recordSessionFailure(viewModel, "msg_1")
        advanceUntilIdle()

        viewModel.paidMediaRecoveryCall = { Result.failure(IllegalStateException("offline")) }
        viewModel.seedPaidMediaChargedFromServer()

        assertTrue(
            "a read that could not answer is not an answer that the debt is gone",
            viewModel.paidMediaChargedMessages.value.contains("msg_1")
        )

        // A failed read that kept the debt but also kept the in-flight gate would leave the record
        // unable to take an answer for the rest of the session, so the retry has to land. This is
        // the same ViewModel, one attempt later, with the server answering.
        viewModel.paidMediaRecoveryCall = { Result.success(listOf(purchase("msg_1", coins = 0, refunded = true))) }
        viewModel.seedPaidMediaChargedFromServer()

        assertFalse(
            "the attempt after a failed read must reach the server again and settle the debt",
            viewModel.paidMediaChargedMessages.value.contains("msg_1")
        )
    }

    @Test
    fun `a purchase the answer does not mention is left alone`() = runTest(dispatcher) {
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        recordSessionFailure(viewModel, "msg_1")
        advanceUntilIdle()

        // The server answered, and said nothing about this message: it could not read it. That is
        // not a settlement, and the debt stays until something actually settles it.
        viewModel.paidMediaRecoveryCall = { Result.success(emptyList()) }
        viewModel.seedPaidMediaChargedFromServer()

        assertTrue(viewModel.paidMediaChargedMessages.value.contains("msg_1"))
    }

    @Test
    fun `a debt recorded this session and a debt from the server both stay`() = runTest(dispatcher) {
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        recordSessionFailure(viewModel, "msg_1")
        advanceUntilIdle()

        viewModel.paidMediaRecoveryCall = { Result.success(listOf(purchase("msg_2"))) }
        viewModel.seedPaidMediaChargedFromServer()

        assertTrue(viewModel.paidMediaChargedMessages.value.contains("msg_1"))
        assertTrue(viewModel.paidMediaChargedMessages.value.contains("msg_2"))
    }

    @Test
    fun `with paid media off nothing is asked and nothing changes`() = runTest(dispatcher) {
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = false
        var calls = 0
        viewModel.paidMediaRecoveryCall = {
            calls += 1
            Result.success(listOf(purchase("msg_9")))
        }

        viewModel.seedPaidMediaChargedFromServer()

        assertEquals(0, calls)
        assertTrue(viewModel.paidMediaChargedMessages.value.isEmpty())
    }
}
