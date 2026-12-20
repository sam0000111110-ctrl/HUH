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
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A seller can raise the price after the buyer's screen drew it. The server refuses the old price
 * and says what it will charge; the buyer has to be able to see that number and accept it, instead
 * of retrying a price the server will refuse for ever.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PaidMediaPriceChangedTest {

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
    fun `a price change puts the server's price on the bubble and the retry sends it`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            viewModel = AyerViewModel(app)
            viewModel.paidMediaEnabledForTesting = true
            var sentPrice = -1
            viewModel.unlockCall = { _, _, _, price ->
                sentPrice = price
                Result.failure(
                    AyerRepository.PaidMediaPriceChanged(
                        "السعر اتغيّر من البائع. راجع السعر الجديد وحاول تاني.",
                        newPriceCoins = 80
                    )
                )
            }

            viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0)
            advanceUntilIdle()
            assertEquals(
                "the bubble shows the price the server will actually charge",
                80,
                viewModel.paidMediaPriceOverrides.value["msg_1"]
            )

            // The next tap on the same message asks the buyer for the server's price, not the
            // stale one: a short balance opens the add-coins prompt for 80.
            viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0)
            advanceUntilIdle()
            assertEquals(
                "the prompt asks for the server's price",
                80,
                viewModel.insufficientCoinsPrompt.value?.needed
            )

            // And a staged retry sends it as expectedPriceCoins, so the second tap is the buyer
            // agreeing to the number on their screen.
            viewModel.unlockMediaMessage(friendId = "friend_1", messageId = "msg_1", price = 0, stage = 1)
            advanceUntilIdle()
            assertEquals(
                "the retry agrees to the server's price, not the one on the old message",
                80,
                sentPrice
            )
        }
}
