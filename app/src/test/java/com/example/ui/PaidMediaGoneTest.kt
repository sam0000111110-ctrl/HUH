package com.example.ui

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.example.R
import com.example.data.repository.AyerRepository
import com.example.data.repository.paidMediaUnlockFailure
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
 * The seller deleted the content behind a paid message.
 *
 * The server refuses the unlock with a 410 and writes nothing on the message, so the live listener
 * never changes it. The refusal is the only signal the app will ever get, which is why the bubble
 * has to be told from it: otherwise the unlock is offered for ever and every tap asks the server
 * again for an answer that cannot change.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PaidMediaGoneTest {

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

    /** The server's own 410 body, put through the mapping the repository uses. */
    private fun goneFailure(): Throwable = paidMediaUnlockFailure(
        code = "MEDIA_GONE",
        message = "البائع حذف هذا المحتوى، لم يُخصم منك شيء.",
        chargedStages = 0,
        chargedTotal = 0,
        priceCoins = 0,
        fallback = { "fallback" }
    )

    @Test
    fun `a deleted object is its own failure, not a charge that landed`() {
        assertTrue(
            "MEDIA_GONE must not read as a delivery failure the buyer has to chase a refund for",
            goneFailure() is AyerRepository.PaidMediaGone
        )
    }

    @Test
    fun `a deleted paid image stops offering the unlock`() = runTest(dispatcher) {
        val app = ApplicationProvider.getApplicationContext<Application>()
        viewModel = AyerViewModel(app)
        // The unlock path is behind the server's paid-media flag, which a unit test cannot fetch.
        viewModel.paidMediaEnabledForTesting = true
        var refreshes = 0
        viewModel.walletRefreshCall = { refreshes++ }
        viewModel.unlockCall = { _, _, _, _ -> Result.failure(goneFailure()) }

        viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0)
        advanceUntilIdle()

        assertTrue(
            "the bubble is told the content is gone",
            viewModel.paidMediaGoneMessages.value.contains("msg_1")
        )
        assertFalse(
            "nothing was charged, so no refund is offered",
            viewModel.paidMediaChargedMessages.value.contains("msg_1")
        )
        assertEquals("the balance did not move, so it is not re-read", 0, refreshes)
        assertEquals(
            "the person is told why",
            app.getString(R.string.chat_media_removed_by_seller),
            viewModel.uiNotice.value
        )
    }

    @Test
    fun `a second tap does not ask the server for the same answer again`() = runTest(dispatcher) {
        val app = ApplicationProvider.getApplicationContext<Application>()
        viewModel = AyerViewModel(app)
        viewModel.paidMediaEnabledForTesting = true
        var calls = 0
        viewModel.unlockCall = { _, _, _, _ ->
            calls++
            Result.failure(goneFailure())
        }

        viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0)
        advanceUntilIdle()
        assertEquals("the first tap asks the server", 1, calls)

        viewModel._uiNotice.value = null
        viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0)
        advanceUntilIdle()

        assertEquals("the second tap spends nothing on a refusal already known", 1, calls)
        assertEquals(
            "and says the same sentence again",
            app.getString(R.string.chat_media_removed_by_seller),
            viewModel.uiNotice.value
        )
    }
}
