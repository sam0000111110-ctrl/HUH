package com.example.ui

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.example.data.model.GiftItem
import com.example.data.model.LiveStreamRoom
import kotlinx.coroutines.CompletableDeferred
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
import org.junit.Assert.assertNotNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * B2: a fast double tap used to send two requests, each with its own idempotency key, so the
 * server charged twice. These tests hold the first request open and tap again.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DoubleTapGuardTest {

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
    fun `a second boost tap while the first request runs sends one request`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            viewModel = AyerViewModel(app)
            val held = CompletableDeferred<Long>()
            var requests = 0
            viewModel.boostPurchaseCall = {
                requests++
                Result.success(held.await())
            }

            viewModel.buyProfileBoost()
            advanceUntilIdle()
            assertEquals("the first tap sends its request", 1, requests)

            viewModel.buyProfileBoost()
            advanceUntilIdle()
            assertEquals("a second tap while it runs must send nothing", 1, requests)

            held.complete(1_000L)
            advanceUntilIdle()

            viewModel.buyProfileBoost()
            advanceUntilIdle()
            assertEquals("a tap after the request finished is a new purchase", 2, requests)
        }

    @Test
    fun `a second gift tap while the first request runs sends one gift`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            viewModel = AyerViewModel(app)
            // A free gift needs no wallet, so this test does not depend on the profile flow.
            val gift = GiftItem(
                id = "gift_free",
                name = "Free",
                pointsCost = 0,
                emoji = "🎁",
                soundEffectDesc = "chime"
            )
            viewModel.setSelectedLiveStreamForTesting(
                LiveStreamRoom(id = "stream_1", title = "Live", hostName = "Host", hostUid = "host_1")
            )
            val held = CompletableDeferred<com.example.data.repository.AyerRepository.GiftSendResult>()
            var requests = 0
            // The gift line needs the buyer's profile name before the spend; this test is about the
            // double tap, not the name.
            viewModel.giftSenderNameCall = { "Sam" }
            viewModel.giftSendCall = {
                requests++
                held.await()
            }

            viewModel.sendGiftToStream(gift)
            advanceUntilIdle()
            assertEquals("the first tap sends its gift", 1, requests)

            viewModel.sendGiftToStream(gift)
            advanceUntilIdle()
            assertEquals("a second tap while it runs must send nothing", 1, requests)

            // Let the first request finish, so the test leaves no coroutine suspended.
            held.complete(com.example.data.repository.AyerRepository.GiftSendResult(sent = false))
            advanceUntilIdle()
        }

    @Test
    fun `a gift is refused before the spend when the profile document has no name`() =
        runTest(dispatcher) {
            val app = ApplicationProvider.getApplicationContext<Application>()
            viewModel = AyerViewModel(app)
            val gift = GiftItem(
                id = "gift_free",
                name = "Free",
                pointsCost = 0,
                emoji = "🎁",
                soundEffectDesc = "chime"
            )
            viewModel.setSelectedLiveStreamForTesting(
                LiveStreamRoom(id = "stream_1", title = "Live", hostName = "Host", hostUid = "host_1")
            )
            var requests = 0
            // No name on the profile document: the line could never be posted, so nothing is spent.
            viewModel.giftSenderNameCall = { null }
            viewModel.giftSendCall = {
                requests++
                com.example.data.repository.AyerRepository.GiftSendResult(sent = true)
            }

            viewModel.sendGiftToStream(gift)
            advanceUntilIdle()

            assertEquals("no coins move for a line that cannot be posted", 0, requests)
            assertNotNull("the refusal is said out loud", viewModel.uiNotice.value)
        }
}
