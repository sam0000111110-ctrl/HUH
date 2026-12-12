package com.example.ui

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * P6-02: signing out stops every loop that was polling on the departing session.
 *
 * `logoutUser` cancelled seven jobs and left four running: the stream chat observer, the stream block
 * observer, the stream heartbeat and the match queue poll. They keep sending the bearer of the account
 * that just left, and this view model stays in the activity's store keyed by uid, so nothing else was
 * going to cancel them - the store is only cleared when the activity goes away.
 *
 * A source guard, in the shape [com.example.data.SignOutCallerTest] uses, because the four jobs are
 * private state with no seam a unit test can drive: what has to be true is that the sign-out sequence
 * cancels them, and that is a property of the sequence's text. What it cannot see, so that nobody
 * trusts it past that: it matches text, so a commented-out cancel still satisfies it.
 */
class LogoutCancelsSessionJobsTest {

    private fun source(relative: String): String {
        val candidates = listOf(File(relative), File("app/$relative"), File("../app/$relative"))
        return candidates.firstOrNull { it.isFile }?.readText()
            ?: throw AssertionError(
                "could not find $relative from ${File(".").absolutePath}; " +
                    "this test reads the sources it guards, so it fails rather than passes when it cannot"
            )
    }

    @Test
    fun `the sign-out sequence cancels the four loops that outlived it`() {
        val viewModel = source("src/main/java/com/example/ui/AyerViewModel.kt")
        val start = viewModel.indexOf("fun logoutUser(")
        assertTrue("logoutUser is gone; the guard needs rewriting, not deleting", start >= 0)
        val body = viewModel.substring(start, viewModel.indexOf("\n    fun ", start + 1))

        listOf("streamChatJob", "streamBlockJob", "streamHeartbeatJob", "matchPollingJob").forEach { job ->
            assertTrue(
                "logoutUser does not cancel $job: it keeps polling the backend with the token of the " +
                    "account that just signed out",
                body.contains("$job?.cancel()")
            )
        }
    }
}
