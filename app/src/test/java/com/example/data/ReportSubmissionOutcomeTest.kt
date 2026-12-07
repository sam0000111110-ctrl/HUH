package com.example.data

import com.example.data.repository.ReportSubmissionOutcome
import com.example.data.repository.deliverModerationReport
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A report has two legs, the backend escalation and the Firestore document the queue reads.
 * The outcome must say which of them landed, because the user is told "sent" or "not sent" and
 * a retry after a false "not sent" puts a second copy in the queue.
 */
class ReportSubmissionOutcomeTest {

    private class Recorder {
        var escalationAttempts = 0
        var persists = 0
        var replays = 0
        val gaps = mutableListOf<String>()
    }

    private suspend fun deliver(
        recorder: Recorder,
        escalateResults: List<Boolean>,
        persistResult: Boolean
    ): ReportSubmissionOutcome = deliverModerationReport(
        escalate = {
            val index = recorder.escalationAttempts
            recorder.escalationAttempts += 1
            escalateResults.getOrElse(index) { false }
        },
        persist = { recorder.persists += 1; persistResult },
        queueForReplay = { recorder.replays += 1 },
        recordGap = { recorder.gaps += it }
    )

    @Test
    fun `an escalation the backend accepted and a queue entry make it sent`() = runTest {
        val recorder = Recorder()
        val outcome = deliver(recorder, listOf(true), persistResult = true)
        assertEquals(ReportSubmissionOutcome.SENT_AND_ESCALATED, outcome)
        assertEquals(1, recorder.escalationAttempts)
        assertEquals(1, recorder.persists)
        assertEquals(0, recorder.replays)
        assertTrue(recorder.gaps.isEmpty())
    }

    @Test
    fun `an escalation that fails once is retried and still counts as escalated`() = runTest {
        val recorder = Recorder()
        val outcome = deliver(recorder, listOf(false, true), persistResult = true)
        assertEquals(ReportSubmissionOutcome.SENT_AND_ESCALATED, outcome)
        assertEquals(2, recorder.escalationAttempts)
        assertTrue(recorder.gaps.isEmpty())
    }

    @Test
    fun `an escalation that fails twice still counts as received and records the gap`() = runTest {
        val recorder = Recorder()
        val outcome = deliver(recorder, listOf(false, false), persistResult = true)
        assertEquals(ReportSubmissionOutcome.QUEUED_ESCALATION_FAILED, outcome)
        assertTrue("a report in the queue is received", outcome.wasReceived)
        assertEquals(2, recorder.escalationAttempts)
        assertEquals(1, recorder.gaps.size)
        assertEquals(0, recorder.replays)
    }

    @Test
    fun `a queue write that failed is not sent and still feeds the replay`() = runTest {
        val recorder = Recorder()
        val outcome = deliver(recorder, listOf(true), persistResult = false)
        assertEquals(ReportSubmissionOutcome.FAILED, outcome)
        assertFalse("a report the queue never took is not received", outcome.wasReceived)
        assertEquals(1, recorder.replays)
        assertTrue("an escalation that landed is not a gap", recorder.gaps.isEmpty())
    }
}
