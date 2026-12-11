package com.example.calls

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.runner.RunWith

/**
 * The engine's five failure call sites are pinned by driving them, not by reading them.
 *
 * The rule and the inline state it replaced produce the same object today, so a test of
 * [LiveConnectionRules] cannot tell whether the engine still calls it. These tests hand the engine a
 * [CallStateRules] that records every call and a room factory that throws, then fail the join: a
 * revert to `canRetry = lastRejoin != null` built inline leaves the recorder empty and fails here.
 *
 * The two sites this file cannot reach - the room's own `RoomEvent.Disconnected` and the rejoin
 * catch - are covered as far as a test can: [LiveCallStateRules] is asserted against
 * [LiveConnectionRules] method by method, so a mis-wired forward fails even where the event cannot
 * be raised without a LiveKit runtime.
 *
 * What this does not cover: the same seam on `reconnectRoom`. That path needs a `Room` it can reach
 * before it fails, and this module has no mocking library, so it stays read-only until one is
 * added or the room is injected there too.
 */
@RunWith(AndroidJUnit4::class)
class CallLiveKitEngineFailureSeamTest {

    private lateinit var context: Context
    private lateinit var before: CallReliabilityConfigDto

    private class RecordingRules : CallStateRules {
        val serverEnded = mutableListOf<String?>()
        val timedOut = mutableListOf<Boolean>()

        val joinFailed = mutableListOf<Pair<String?, Boolean>>()
        val disconnected = mutableListOf<Triple<String?, String?, Boolean>>()

        override fun joinFailed(message: String?, hasRejoin: Boolean): LiveConnectionState.Disconnected {
            joinFailed += message to hasRejoin
            return LiveConnectionRules.joinFailed(message, hasRejoin)
        }

        override fun disconnected(
            message: String?,
            serverEndedReason: String?,
            hasRejoin: Boolean
        ): LiveConnectionState.Disconnected {
            disconnected += Triple(message, serverEndedReason, hasRejoin)
            return LiveConnectionRules.disconnected(message, serverEndedReason, hasRejoin)
        }

        override fun connectTimedOut(hasRejoin: Boolean): LiveConnectionState.Disconnected {
            timedOut += hasRejoin
            return LiveConnectionRules.connectTimedOut(hasRejoin)
        }

        override fun serverEnded(reason: String?): LiveConnectionState.Disconnected {
            serverEnded += reason
            return LiveConnectionRules.serverEnded(reason)
        }
    }

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        before = CallReliabilityRuntime.config()
    }

    @After
    fun tearDown() {
        CallReliabilityRuntime.update(before)
    }

    private fun engineThatCannotConnect(rules: CallStateRules): CallLiveKitEngine =
        CallLiveKitEngine(context, rules) { throw IllegalStateException(JOIN_FAILURE) }

    private fun connectWithRejoin(engine: CallLiveKitEngine, callId: String) = runBlocking {
        engine.connect(
            livekitUrl = "wss://example.invalid",
            token = "token",
            enableVideo = false,
            onReconnecting = {},
            onReconnected = {},
            onRemoteParticipantLeft = {},
            onConnectionQualityWeak = {},
            onDisconnected = {},
            callId = callId,
            rejoin = { throw IllegalStateException("never called by this test") }
        )
    }

    @Test
    fun aFailedJoinPublishesThroughTheRule() {
        CallReliabilityRuntime.update(
            CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(recoveryLadder = true))
        )
        val rules = RecordingRules()
        val engine = engineThatCannotConnect(rules)

        val connected = connectWithRejoin(engine, "call_seam_1")

        assertFalse("a join that threw did not connect", connected)
        assertEquals(
            "the call site goes through the rule, with the rejoin it was given",
            listOf(JOIN_FAILURE to true),
            rules.joinFailed
        )
        val state = engine.connectionState.value
        assertTrue("a failed join leaves a disconnected state", state is LiveConnectionState.Disconnected)
        state as LiveConnectionState.Disconnected
        assertTrue("a connection with a way back is retryable", state.canRetry)
        assertEquals(LiveDisconnectReason.CONNECT_FAILED, state.reason)
    }

    @Test
    fun aFailedJoinWithNoRejoinIsNotRetryable() {
        CallReliabilityRuntime.update(
            CallReliabilityConfigDto(flags = CallReliabilityFlagsDto(recoveryLadder = true))
        )
        val rules = RecordingRules()
        val engine = engineThatCannotConnect(rules)

        val connected = runBlocking {
            engine.connect(
                livekitUrl = "wss://example.invalid",
                token = "token",
                enableVideo = false,
                onReconnecting = {},
                onReconnected = {},
                onRemoteParticipantLeft = {},
                onConnectionQualityWeak = {},
                onDisconnected = {},
                callId = "call_seam_2"
            )
        }

        assertFalse(connected)
        assertEquals(
            "the rule is told there is no way back",
            listOf(JOIN_FAILURE to false),
            rules.joinFailed
        )
        val state = engine.connectionState.value as LiveConnectionState.Disconnected
        assertFalse("a connection with no way back offers no retry", state.canRetry)
    }

    @Test
    fun theShippedRulesForwardEveryFactoryToTheRule() {
        // The seam is only as good as its default: a forward that drops hasRejoin, or passes a
        // constant in its place, compiles and leaves every call site above green.
        assertEquals(
            LiveConnectionRules.joinFailed("boom", true),
            LiveCallStateRules.joinFailed("boom", true)
        )
        assertEquals(
            LiveConnectionRules.disconnected("boom", "ended", true),
            LiveCallStateRules.disconnected("boom", "ended", true)
        )
        // Three inputs on this factory, because one is not enough and two leave a hole. With a
        // server-ended reason canRetry is false whichever way hasRejoin went, so the comparison
        // above passes for a forward that drops it, hard-codes true or hard-codes false. The two
        // below are the pair that separates those: canRetry is true only when hasRejoin is, so a
        // dropped or hard-coded hasRejoin fails one of them whichever constant it picks.
        // A fourth input that differs in neither hasRejoin nor serverEndedReason discriminates
        // nothing; add one only if it separates a forward these three do not.
        assertEquals(
            LiveConnectionRules.disconnected(null, null, true),
            LiveCallStateRules.disconnected(null, null, true)
        )
        assertEquals(
            LiveConnectionRules.disconnected(null, null, false),
            LiveCallStateRules.disconnected(null, null, false)
        )
        assertEquals(
            LiveConnectionRules.connectTimedOut(true),
            LiveCallStateRules.connectTimedOut(true)
        )
        assertEquals(
            LiveConnectionRules.serverEnded("ended"),
            LiveCallStateRules.serverEnded("ended")
        )
    }

    @Test
    fun theServerEndingTheStreamPublishesThroughTheRule() {
        val rules = RecordingRules()
        val engine = engineThatCannotConnect(rules)

        // "ended" alone is the client's own placeholder and classifies as UNKNOWN, which would
        // make the reason assertion below a test of the placeholder rather than of the call site.
        engine.noteServerStreamEnded("stream_ended")

        assertEquals(
            "the call site goes through the rule",
            listOf<String?>("stream_ended"),
            rules.serverEnded
        )
        val state = engine.connectionState.value as LiveConnectionState.Disconnected
        assertEquals(LiveDisconnectReason.STREAM_ENDED, state.reason)
        assertFalse("a stream the server ended is never retryable", state.canRetry)
    }

    private companion object {
        const val JOIN_FAILURE = "the room could not be built"
    }
}
