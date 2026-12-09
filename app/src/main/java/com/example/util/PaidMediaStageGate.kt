package com.example.util

/**
 * Which paid-media stage the buyer may ask for, and how far the reveal may stay open (H35).
 *
 * The drag handler marked a stage as requested before the charge was known to have succeeded. A
 * failed unlock - no coins, no network, a server refusal - therefore left that quarter marked as
 * taken: the gesture could not retry it, and the wipe could be dragged past a slice that had never
 * been paid for. The only way back was the separate full-unlock button, which quotes the whole
 * price again.
 *
 * This keeps the two facts apart: the stage the server has confirmed, and the stage a request is in
 * flight for. A request goes out only when neither covers the stage, a failure blocks the rest of
 * that gesture so one drag cannot hammer the charge endpoint, and the reveal snaps back to the
 * confirmed stage so the next gesture retries the unpaid slice.
 */
/**
 * How many stages a paid image is revealed in. The server owns this number
 * (backend/src/routes/wallet.js, PAID_MEDIA_STAGES): if it changes there, the wipe, the gate and the
 * stage arithmetic here have to change with it, so they all read this one constant.
 */
const val PAID_MEDIA_STAGES = 4

class PaidMediaStageGate(private val stages: Int = PAID_MEDIA_STAGES) {

    /** Stages the server has confirmed as paid, 0..[stages]. */
    var paidStage: Int = 0
        private set

    /** The stage a charge is in flight for, if any. */
    var pendingStage: Int? = null
        private set

    /** A charge failed during this gesture; nothing more is asked for until the finger lifts. */
    var blockedUntilRelease: Boolean = false
        private set

    /** True when this stage should be charged now: not paid, not in flight, not blocked. */
    fun shouldRequest(stage: Int): Boolean {
        if (blockedUntilRelease) return false
        if (stage < 1 || stage > stages) return false
        if (stage <= paidStage) return false
        if (pendingStage != null) return false
        pendingStage = stage
        return true
    }

    /**
     * The stage the next request should ask for: never a jump ahead of what is paid.
     *
     * The server refuses out-of-order stages, so asking for stage 3 while stage 2 is unpaid is a
     * guaranteed refusal the buyer cannot see the reason for.
     */
    fun nextRequestableStage(wanted: Int): Int =
        wanted.coerceIn(1, stages).coerceAtMost((paidStage + 1).coerceAtMost(stages))

    /** The charge came back: a success moves the paid mark, a failure blocks the rest of the gesture. */
    fun settle(stage: Int, succeeded: Boolean) {
        if (pendingStage == stage) pendingStage = null
        if (succeeded) {
            if (stage > paidStage) paidStage = stage.coerceAtMost(stages)
        } else {
            blockedUntilRelease = true
        }
    }

    /** The gesture ended, so the buyer may try the unpaid slice again. */
    fun release() {
        blockedUntilRelease = false
    }

    /** The server's own count of paid stages, e.g. when the screen opens a half-revealed image. */
    fun confirmPaidStage(stage: Int) {
        if (stage > paidStage) paidStage = stage.coerceIn(0, stages)
    }

    /** How far the wipe may stay open: only over the slices that were paid for. */
    fun revealedFraction(): Float = paidStage.toFloat() / stages.toFloat()
}
