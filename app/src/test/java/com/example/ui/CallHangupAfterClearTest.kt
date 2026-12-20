package com.example.ui

import android.app.Application
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.test.core.app.ApplicationProvider
import com.example.calls.CallForegroundService
import com.example.calls.CallLifecycleState
import com.example.calls.CallRecordEntity
import com.example.data.local.AyerDatabase
import com.example.data.model.ActiveCallSession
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
 * P6-03, the money one: the notification's hang-up button must still end the call when the view
 * model that owned it is gone.
 *
 * The button reaches the app through a static field on [CallForegroundService], and the end it
 * triggered was launched on `viewModelScope`. Two things followed from that. The field was only
 * cleared inside `endCallSession`, so a cleared view model left a handler behind that ran on a
 * cancelled scope: `finalizeCall` never executed, the end never reached the server, and the call kept
 * billing until a server rule caught it. And even with the handler cleared, the service's own
 * fallback only ran when the field was null, which was exactly the case the clear did not produce.
 *
 * The two tests below pin the halves that can be run: the end still finalizes the record after the
 * clear, and the clear takes the handler away so the service ends the call itself.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CallHangupAfterClearTest {

    private val dispatcher = StandardTestDispatcher()
    private lateinit var app: Application
    private lateinit var db: AyerDatabase

    /**
     * The ViewModel the current test built, so [tearDown] can stop its work before Main goes back.
     * A cleared ViewModel's scope is already cancelled, but a coroutine suspended on DataStore's IO
     * or Room's query executor only reaches its cancellation on that thread, and that resumption
     * still dispatches to Dispatchers.Main - which is the read resetMain() must not race.
     */
    private lateinit var viewModelUnderTest: AyerViewModel

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        app = ApplicationProvider.getApplicationContext()
        // The same instance the view model's own governance manager uses, so a row written through
        // it is the row the assertions read.
        db = AyerDatabase.getDatabase(app)
    }

    @After
    fun tearDown() {
        if (this::viewModelUnderTest.isInitialized) {
            runTest(dispatcher) { viewModelUnderTest.workJobForTesting.cancelAndJoin() }
        }
        Dispatchers.resetMain()
        CallForegroundService.onHangupFromNotification = null
    }

    private fun clearedViewModel(store: ViewModelStore): AyerViewModel {
        val provider = ViewModelProvider(
            store,
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T = AyerViewModel(app) as T
            }
        )
        return provider[AyerViewModel::class.java].also { viewModelUnderTest = it }
    }

    @Test
    fun `a hangup that arrives after the clear still finalizes the call`() = runTest(dispatcher) {
        val callId = "call_p6_03"
        db.callDao().upsertCallRecord(
            CallRecordEntity(
                callId = callId,
                roomName = "room_p6_03",
                // The actor a cleared view model resolves to when there is no signed-in Firebase
                // user: `user_<row id>`, with the default row id of 1.
                callerId = "user_1",
                callerName = "سام",
                calleeId = "partner_1",
                calleeName = "ريم",
                callType = "AUDIO",
                status = CallLifecycleState.ACTIVE.name,
                initiatedAtMs = 1_000L,
                acceptedAtMs = 1_000L
            )
        )

        val store = ViewModelStore()
        val viewModel = clearedViewModel(store)
        viewModel.setActiveCallSessionForTesting(
            ActiveCallSession(
                callId = callId,
                roomName = "room_p6_03",
                participantName = "ريم",
                isVideo = false,
                callState = CallLifecycleState.ACTIVE
            )
        )

        // The clear first, then the button - the order the audit described. Before the fix the end
        // was launched on the cancelled scope and this row stayed unfinalized.
        store.clear()
        viewModel.endCallSession(reason = "HANGUP_FROM_NOTIFICATION")

        // finalizeCall reaches Room on the DAO's own executor, so the dispatch and the row write are
        // two steps: drain the test dispatcher, give the write a moment, and repeat until the record
        // says what it should. The bound is a bound, not a wait.
        var record: CallRecordEntity? = null
        val deadline = System.currentTimeMillis() + 5_000
        while (System.currentTimeMillis() < deadline) {
            advanceUntilIdle()
            record = db.callDao().getCallById(callId)
            if (record?.finalized == true) break
            Thread.sleep(25)
        }

        assertTrue("the call record is gone", record != null)
        assertTrue(
            "the end never reached finalizeCall: the hangup was dispatched on a scope the clear had " +
                "already cancelled, so the call would keep billing",
            record!!.finalized
        )
        assertEquals(CallLifecycleState.ENDED.name, record.status)
    }

    @Test
    fun `the clear takes the notification handler away so the service ends the call itself`() {
        val store = ViewModelStore()
        clearedViewModel(store)
        CallForegroundService.onHangupFromNotification = { }

        store.clear()

        assertNull(
            "the cleared view model left its handler in the static field: the button would run on a " +
                "cancelled scope instead of the service's own server-side end",
            CallForegroundService.onHangupFromNotification
        )
    }
}
