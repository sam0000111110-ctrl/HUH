package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The rule H75 turns on: a live-stream report is only "sent" when the child-safety escalation that
 * only the backend raises also left the device.
 */
class StreamReportOutcomeTest {

    private val escalationRefused = IllegalStateException("createReport answered 500")

    @Test
    fun bothLegsLandingIsSuccess() {
        val outcome = foldStreamReportOutcome(
            moderationWrite = Result.success(true),
            backendEscalation = Result.success(Unit)
        )
        assertTrue(outcome.isSuccess)
        assertEquals(true, outcome.getOrNull())
    }

    @Test
    fun aRefusedEscalationFailsTheReport() {
        val outcome = foldStreamReportOutcome(
            moderationWrite = Result.success(true),
            backendEscalation = Result.failure(escalationRefused)
        )
        assertTrue("the report still counted as sent while the escalation was refused", outcome.isFailure)
        assertSame(escalationRefused, outcome.exceptionOrNull())
    }

    @Test
    fun aFailedModerationWriteFailsTheReport() {
        val writeFailed = IllegalStateException("firestore unavailable")
        val outcome = foldStreamReportOutcome(
            moderationWrite = Result.failure(writeFailed),
            backendEscalation = Result.success(Unit)
        )
        assertTrue(outcome.isFailure)
        assertSame(writeFailed, outcome.exceptionOrNull())
    }

    @Test
    fun anUnattemptedEscalationIsNotAFailure() {
        // No backend configured, or no session: the leg never ran, so there is nothing to blame on
        // the report. The moderation write is the whole story.
        val outcome = foldStreamReportOutcome(
            moderationWrite = Result.success(true),
            backendEscalation = null
        )
        assertTrue(outcome.isSuccess)
        assertEquals(true, outcome.getOrNull())
    }
}
