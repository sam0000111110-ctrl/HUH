package com.example.ui

import com.example.data.remote.FeatureFlagsDto
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The match screen used to ask the server for a partner every two seconds, for as long as the user
 * waited. At the 1,000-concurrent launch target that is up to 500 requests per second from people who
 * are only waiting, against a measured pass line of about 600 rps for the whole mixed workload
 * (`docs/LOAD_TEST_2026-12-18.md`). `MATCH_POLL_BACKOFF_ENABLED` keeps the two-second interval for
 * the first eight seconds of a wait and then backs off to five.
 *
 * Two things are proved here, and they are different claims:
 *
 * 1. The schedule itself: with the flag off it returns the old constant for every wait, and with the
 *    flag on it returns the new one only after the fast window. That is a real test of the function
 *    the loop calls.
 * 2. That the loop calls it. `AyerViewModel` is an `AndroidViewModel`, which a JVM test cannot
 *    construct, so this is a source guard in the shape `LogoutCancelsSessionJobsTest` uses. It reads
 *    the text, so a commented-out call would satisfy it: what it can see is that the cadence is the
 *    schedule's and not a second literal, and that the flag comes from the server.
 *
 * The load claim is arithmetic, not a measurement. It says what the client sends at a given number of
 * waiting users; it says nothing about what the server does with one request, and no load run was
 * made against a real server for this change.
 */
class MatchPollScheduleTest {

    @Test
    fun `flag off is the two-second interval for every wait, which is what the app sends today`() {
        listOf(0, 1, 2, 7, 8, 9, 60, 600, Int.MAX_VALUE).forEach { waited ->
            assertEquals(
                "with the flag off a wait of $waited s must keep today's interval",
                2_000L,
                MatchPollSchedule.intervalMs(waited, backoffEnabled = false)
            )
        }
    }

    @Test
    fun `flag on keeps two seconds through the fast window and backs off after it`() {
        (0 until MatchPollSchedule.FAST_WINDOW_SECONDS).forEach { waited ->
            assertEquals(
                "a wait of $waited s is inside the fast window and must still feel instant",
                2_000L,
                MatchPollSchedule.intervalMs(waited, backoffEnabled = true)
            )
        }
        listOf(MatchPollSchedule.FAST_WINDOW_SECONDS, 9, 30, 60, 600, Int.MAX_VALUE).forEach { waited ->
            assertEquals(
                "a wait of $waited s is past the fast window and must back off",
                5_000L,
                MatchPollSchedule.intervalMs(waited, backoffEnabled = true)
            )
        }
    }

    @Test
    fun `the backed-off interval is never shorter than today's, whatever the flag says`() {
        (0..600).forEach { waited ->
            val off = MatchPollSchedule.intervalMs(waited, backoffEnabled = false)
            val on = MatchPollSchedule.intervalMs(waited, backoffEnabled = true)
            assertTrue("the flag must not make the app ask more often at $waited s", on >= off)
        }
    }

    /**
     * The loop as it actually runs: wait the interval the schedule gives for the wait so far, then
     * poll, and the poll tells the client how long it has now waited. A minute is the window the
     * request rate is usually quoted over.
     */
    private fun pollsInOneMinute(backoffEnabled: Boolean): Int {
        var elapsedMs = 0L
        var polls = 0
        while (true) {
            elapsedMs += MatchPollSchedule.intervalMs((elapsedMs / 1_000L).toInt(), backoffEnabled)
            if (elapsedMs > 60_000L) return polls
            polls++
        }
    }

    @Test
    fun `a user who waits a minute sends 30 polls with the flag off and 14 with it on`() {
        assertEquals(30, pollsInOneMinute(backoffEnabled = false))
        // Four in the first eight seconds (2, 4, 6, 8) and then one every five seconds to 58.
        assertEquals(14, pollsInOneMinute(backoffEnabled = true))
    }

    @Test
    fun `at 1,000 waiting users the poll rate is 500 rps with the flag off and 233 with it on`() {
        val waitingUsers = 1_000.0
        val before = waitingUsers * pollsInOneMinute(backoffEnabled = false) / 60.0
        val after = waitingUsers * pollsInOneMinute(backoffEnabled = true) / 60.0
        assertEquals("today: one poll every two seconds, 1,000 users", 500.0, before, 0.05)
        assertEquals("with the backoff: 14 polls a minute, 1,000 users", 233.33, after, 0.05)
        assertTrue("the change has to more than halve the rate", after < before / 2.0)
    }

    @Test
    fun `a server that never heard of the flag means off`() {
        assertFalse(
            "the flag defaults to off, so a newer app against an older backend behaves as it does today",
            FeatureFlagsDto().matchPollBackoffEnabled
        )
    }

    @Test
    fun `the match loop asks the schedule, and reads the flag from the server`() {
        val viewModel = source("src/main/java/com/example/ui/AyerViewModel.kt")
        val start = viewModel.indexOf("matchPollingJob = viewModelScope.launch {")
        assertTrue("the match polling job is gone; this guard needs rewriting, not deleting", start >= 0)
        val end = viewModel.indexOf("onFailure = { err ->", start)
        assertTrue("the match polling job has no onFailure arm any more", end > start)
        val body = viewModel.substring(start, end)

        assertTrue(
            "the match loop no longer asks MatchPollSchedule for its interval, so the flag does nothing",
            body.contains("MatchPollSchedule.intervalMs(")
        )
        assertTrue(
            "the match loop does not read matchPollBackoffEnabled from the server's flags",
            body.contains("featureFlags.value.matchPollBackoffEnabled")
        )
        assertFalse(
            "a bare delay(2000) is back in the match loop: the cadence has to come from the schedule",
            body.contains("delay(2000)")
        )
    }

    private fun source(relative: String): String {
        val candidates = listOf(File(relative), File("app/$relative"), File("../app/$relative"))
        return candidates.firstOrNull { it.isFile }?.readText()
            ?: throw AssertionError(
                "could not find $relative from ${File(".").absolutePath}; " +
                    "this test reads the sources it guards, so it fails rather than passes when it cannot"
            )
    }
}
