package com.example.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * H35: the drag handler marked a stage as requested before the charge was known to have succeeded,
 * so a failed unlock left that quarter unretryable and the wipe able to open past it. These pin the
 * behaviour that replaced it.
 */
class PaidMediaStageGateTest {

    @Test
    fun aFailedChargeLeavesTheStageUnpaidAndRetryable() {
        val gate = PaidMediaStageGate()
        assertTrue(gate.shouldRequest(1))
        gate.settle(1, succeeded = false)

        assertEquals("nothing was paid for", 0, gate.paidStage)
        assertNull("nothing is in flight", gate.pendingStage)
        assertEquals("the reveal falls back to what was paid", 0f, gate.revealedFraction(), 0.0001f)

        // The rest of that gesture asks for nothing more...
        assertFalse(gate.shouldRequest(1))
        // ...and the next gesture retries the same stage.
        gate.release()
        assertTrue(gate.shouldRequest(1))
    }

    @Test
    fun aSuccessfulChargeMovesTheStageForwardAndIsNeverAskedForAgain() {
        val gate = PaidMediaStageGate()
        assertTrue(gate.shouldRequest(1))
        gate.settle(1, succeeded = true)

        assertEquals(1, gate.paidStage)
        assertFalse(gate.shouldRequest(1))
        assertEquals(0.25f, gate.revealedFraction(), 0.0001f)
        assertTrue(gate.shouldRequest(2))
    }

    @Test
    fun oneRequestIsInFlightAtATime() {
        val gate = PaidMediaStageGate()
        assertTrue(gate.shouldRequest(1))
        assertEquals(1, gate.pendingStage)
        assertFalse("a second charge while the first is unanswered", gate.shouldRequest(2))
        gate.settle(1, succeeded = true)
        assertTrue(gate.shouldRequest(2))
    }

    @Test
    fun theNextRequestNeverJumpsAheadOfWhatIsPaid() {
        val gate = PaidMediaStageGate()
        // The buyer drags straight to three quarters with nothing paid: the server refuses
        // out-of-order stages, so stage 1 is what gets asked for.
        assertEquals(1, gate.nextRequestableStage(3))
        gate.settle(1, succeeded = true)
        assertEquals(2, gate.nextRequestableStage(4))
        // Each payment unlocks exactly one more quarter, so a drag to the end asks for the third
        // only once the second is paid - and never for the fourth on the same gesture.
        gate.settle(2, succeeded = true)
        assertEquals(3, gate.nextRequestableStage(4))
    }

    @Test
    fun theServersOwnProgressReopensAHalfRevealedImageAtTheRightPlace() {
        val gate = PaidMediaStageGate()
        gate.confirmPaidStage(2)
        assertEquals(2, gate.paidStage)
        assertEquals(0.5f, gate.revealedFraction(), 0.0001f)
        assertFalse("paid stages are not charged again", gate.shouldRequest(2))
        assertTrue(gate.shouldRequest(3))
        // A server answer beyond the last stage cannot open more than the image has.
        gate.confirmPaidStage(9)
        assertEquals(4, gate.paidStage)
        assertEquals(1f, gate.revealedFraction(), 0.0001f)
    }

    @Test
    fun aStageOutsideTheRangeIsNeverRequested() {
        val gate = PaidMediaStageGate()
        assertFalse(gate.shouldRequest(0))
        assertFalse(gate.shouldRequest(5))
        assertNull(gate.pendingStage)
    }
}
