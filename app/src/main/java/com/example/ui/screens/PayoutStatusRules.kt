package com.example.ui.screens

/**
 * The states the server still accepts a cancel from, in one place.
 *
 * The rule used to be written out at each call site as `status == "PENDING_REVIEW" || status ==
 * "APPROVED"`, once for the host's cancel action and once for the admin queue, so the two could
 * drift apart without either test noticing. This is the single copy, and both sides read it.
 *
 * An unknown state answers false. That is deliberate: `PayoutRequestDto.status` is empty when the
 * payload did not carry the field, and an action offered on a state the app does not recognise is
 * an action the server refuses.
 */
internal fun canCancelPayout(status: String): Boolean =
    status == "PENDING_REVIEW" || status == "APPROVED"

/**
 * The one state a reviewer can act on.
 *
 * The server refuses PAID while a request is still PENDING_REVIEW (409 PAYOUT_NOT_APPROVED), so
 * approving is the only way forward from here and the review buttons belong to this state alone.
 */
internal fun isAwaitingPayoutReview(status: String): Boolean = status == "PENDING_REVIEW"
