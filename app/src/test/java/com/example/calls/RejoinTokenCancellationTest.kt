package com.example.calls

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * A rejoin whose screen was left must end, not answer a refusal.
 *
 * Both rejoin paths read the ID token inside `try { ... } catch (t: Throwable)`, and a bare catch
 * takes `CancellationException` with it. A call or stream whose screen is gone therefore kept
 * running and came back with `Refused(null)` / `Unavailable("the screen was left")` - a refusal
 * invented for a screen that no longer exists - instead of ending where it was cancelled.
 *
 * The two propagation cases are expected to fail with the rethrow removed: the general catch then
 * answers the cancellation as a refusal, and the assertion reports `Success(Refused(null))` on the
 * call path and `Success(Unavailable("the screen was left"))` on the stream path. No run has
 * confirmed that yet; the mutation that produces it is #840, and its log line goes here when it
 * lands.
 * The two failure cases are guards: an ordinary failure must still come back as a refusal, because
 * the rule in these files is that a call does not fail because a token could not be fetched.
 *
 * The token read is a parameter on both entry points so a test can hand one in; production passes
 * the Firebase read, which is the default.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RejoinTokenCancellationTest {

    private val usableUrl = "https://backend.test"

    @Test
    fun `a cancelled token read on the call rejoin path reaches the caller`() = runTest {
        val outcome = runCatching {
            CallReconnectSource.fetch("call_1", backendUrl = usableUrl) {
                throw CancellationException("the screen was left")
            }
        }

        val thrown = outcome.exceptionOrNull()
        assertTrue(
            "expected the CancellationException to reach the caller, got $outcome",
            thrown is CancellationException
        )
    }

    @Test
    fun `a failed token read on the call rejoin path is still answered as refused`() = runTest {
        val result = CallReconnectSource.fetch("call_1", backendUrl = usableUrl) {
            throw IOException("no network")
        }

        assertEquals(CallReconnectResult.Refused(null), result)
    }

    @Test
    fun `a cancelled token read on the stream rejoin path reaches the caller`() = runTest {
        val outcome = runCatching {
            StreamReconnectSource.fetch("stream_1", backendUrl = usableUrl) {
                throw CancellationException("the screen was left")
            }
        }

        val thrown = outcome.exceptionOrNull()
        assertTrue(
            "expected the CancellationException to reach the caller, got $outcome",
            thrown is CancellationException
        )
    }

    @Test
    fun `a failed token read on the stream rejoin path is still answered as unavailable`() = runTest {
        val result = StreamReconnectSource.fetch("stream_1", backendUrl = usableUrl) {
            throw IOException("no network")
        }

        // The exact value, not the type: an ordinary failure answers the exception's message, and a
        // later change that answered "threw" here would pass a type check and be caught only on the
        // other path.
        assertEquals(StreamTokenResult.Unavailable("no network"), result)
    }
}
