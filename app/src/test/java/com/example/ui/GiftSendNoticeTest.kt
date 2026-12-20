package com.example.ui

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.example.R
import com.example.data.model.GiftItem
import com.example.data.model.LiveStreamRoom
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
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * What the buyer is told after a gift send returns. A replayed send (the server already had this
 * gift under the same key) must read as "already sent", and a chat line that did not publish must
 * still win, because the host has the coins either way and the missing line is the thing the buyer
 * can act on. The line is written by the server in the request that charged the coins, so whether it
 * published arrives on the answer as `linePosted` rather than being a second call this screen makes.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class GiftSendNoticeTest {

    private val dispatcher = StandardTestDispatcher()

    /** The ViewModel the current test built, so [tearDown] can stop its work before Main goes back. */
    private lateinit var viewModelUnderTest: AyerViewModel

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
    }

    @After
    fun tearDown() {
        // Cancel, then wait. The ViewModel's init reads the stored record through DataStore and the
        // call-governance row through Room, and both resume on Dispatchers.Main from a real thread;
        // a resumption that lands while resetMain() is running is what kotlinx-coroutines-test
        // throws as "Dispatchers.Main is used concurrently with setting it". Joining inside runTest
        // lets the scheduler run those resumptions while Main is still the test's.
        if (this::viewModelUnderTest.isInitialized) {
            runTest(dispatcher) { viewModelUnderTest.workJobForTesting.cancelAndJoin() }
        }
        Dispatchers.resetMain()
    }

    private fun freeGift() = GiftItem(
        id = "gift_free",
        name = "Free",
        pointsCost = 0,
        emoji = "🎁",
        soundEffectDesc = "chime"
    )

    private fun viewModel(app: Application) = AyerViewModel(app).apply {
        setSelectedLiveStreamForTesting(
            LiveStreamRoom(id = "stream_1", title = "Live", hostName = "Host", hostUid = "host_1")
        )
        giftSenderNameCall = { "Sam" }
    }.also { viewModelUnderTest = it }

    @Test
    fun `a replayed gift says it was already sent`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val viewModel = viewModel(app)
            viewModel.giftSendCall = { AyerRepository.GiftSendResult(sent = true, duplicate = true) }

            viewModel.sendGiftToStream(freeGift())
            advanceUntilIdle()

            assertEquals(
                app.getString(R.string.vm_gift_already_sent),
                viewModel.uiNotice.value
            )
        }

    @Test
    fun `a gift whose line did not publish says that, not that it was already sent`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val viewModel = viewModel(app)
            viewModel.giftSendCall = {
                AyerRepository.GiftSendResult(sent = true, duplicate = true, linePosted = false)
            }

            viewModel.sendGiftToStream(freeGift())
            advanceUntilIdle()

            assertEquals(
                app.getString(R.string.vm_gift_line_failed),
                viewModel.uiNotice.value
            )
        }

    @Test
    fun `a gift sent once says nothing`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            val viewModel = viewModel(app)
            viewModel.giftSendCall = { AyerRepository.GiftSendResult(sent = true) }

            viewModel.sendGiftToStream(freeGift())
            advanceUntilIdle()

            assertNull("a clean send needs no notice", viewModel.uiNotice.value)
        }
}
