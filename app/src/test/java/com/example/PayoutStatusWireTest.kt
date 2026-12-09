package com.example

import com.example.data.remote.PayoutRequestDto
import com.example.ui.screens.canCancelPayout
import com.example.ui.screens.isAwaitingPayoutReview
import com.squareup.moshi.Moshi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The payout status as it arrives on the wire, decoded by the app's own generated adapter.
 *
 * This exists because the field used to default to `"PENDING_REVIEW"`. A default on a field a
 * decision depends on is a fail-open default: if the server ever renamed or dropped `status`, every
 * row would have parsed as pending, the card would have offered a cancel the server refuses with
 * 409, and the admin queue would have offered approve and reject on a decided row - with no error
 * anywhere to show for it. The DTO now defaults to empty and both rules answer false to anything
 * they do not recognise, so the failure mode is a missing action, never a dead one.
 *
 * The payload is a hand-built row shaped like one row of `GET /api/payouts`, with the field names
 * written out here to mirror the server's. That pins the DTO side and nothing else: it holds the
 * keys the DTO reads and what each value does to the cancel and approve decisions. It does not hold
 * the server side - a renamed key in `listPayoutRequests` (backend/src/ledgerStore.js) would leave
 * every case in this file green. The cross-boundary check belongs in its own test: a node test that
 * asserts the keys of a real `listPayoutRequests` row against the DTO's JSON names, so the two sides
 * cannot drift silently. That test does not exist yet - nothing in backend/test compares those keys -
 * so this comment must not be read as saying it does.
 */
class PayoutStatusWireTest {

  private val adapter = Moshi.Builder().build().adapter(PayoutRequestDto::class.java)

  private fun row(statusField: String) = """
    {
      "id": "req_1",
      "uid": "host_1",
      "displayName": "Sam",
      "amountCoins": 500,
      "usdEquivalentCents": 250,
      "payoutMethod": "BANK_TRANSFER",
      "bankAccountHolder": "Sam A.",
      "bankName": "CIB",
      "ibanOrAccount": "************0002",
      "ibanMasked": "************0002",
      "createdAtMs": 1765300000000$statusField
    }
  """.trimIndent()

  private fun decode(statusField: String) = adapter.fromJson(row(statusField))!!

  @Test
  fun a_paid_row_decodes_as_paid_and_offers_no_action() {
    val payout = decode(",\n      \"status\": \"PAID\"")
    assertEquals("PAID", payout.status)
    assertFalse(canCancelPayout(payout.status))
    assertFalse(isAwaitingPayoutReview(payout.status))
  }

  @Test
  fun a_row_without_a_status_field_is_not_cancelable() {
    val payout = decode("")
    assertEquals("", payout.status)
    assertFalse("a missing status must not read as pending", canCancelPayout(payout.status))
    assertFalse(isAwaitingPayoutReview(payout.status))
  }

  @Test
  fun only_the_two_states_the_server_cancels_from_offer_the_action() {
    for (status in listOf("PENDING_REVIEW", "APPROVED")) {
      assertTrue("$status should offer the cancel", canCancelPayout(status))
    }
    for (status in listOf("PAID", "REJECTED", "CANCELLED", "", "pending_review", "PAID ")) {
      assertFalse("$status must not offer the cancel", canCancelPayout(status))
    }
  }

  @Test
  fun only_a_request_awaiting_review_offers_the_review_buttons() {
    assertTrue(isAwaitingPayoutReview("PENDING_REVIEW"))
    for (status in listOf("APPROVED", "PAID", "REJECTED", "CANCELLED", "")) {
      assertFalse(status, isAwaitingPayoutReview(status))
    }
  }
}
