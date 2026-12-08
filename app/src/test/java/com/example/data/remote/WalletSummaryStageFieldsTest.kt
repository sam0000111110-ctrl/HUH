package com.example.data.remote

import com.squareup.moshi.Moshi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The stage schedule a paid-media unlock publishes (H33), parsed the way the app parses it.
 *
 * The screen used to compute the next tap's price itself (`round(price * stage / 4)` in float) and
 * a comment claimed it matched the server. Nothing made the two agree, and the server now
 * publishes the numbers it actually charges. These tests pin the client half of that: the values
 * arrive, and the three cases where the server publishes no schedule at all arrive as null rather
 * than as a number the client made up.
 *
 * The null cases are also the H27 shape: a nullable field with a null default parses both a
 * missing key and an explicit null, where a non-null field would throw and take the whole wallet
 * payload with it.
 */
class WalletSummaryStageFieldsTest {

    private val adapter = Moshi.Builder().build().adapter(WalletSummaryResponseDto::class.java)

    /** A summary carrying only what the DTO requires, plus whatever stage fields the test wants. */
    private fun payload(vararg stageFields: String): String =
        (listOf(""""user":{}""", """"wallet":{}""") + stageFields).joinToString(",", "{", "}")

    @Test
    fun `a tiered unlock carries the schedule the server charges`() {
        val summary = adapter.fromJson(
            payload(""""stagePrices":[25,50,75,100],"nextStagePriceCoins":50,"deliveredStage":1""")
        )!!
        assertEquals(listOf(25, 50, 75, 100), summary.stagePrices)
        assertEquals(50, summary.nextStagePriceCoins ?: -1)
        assertEquals(1, summary.deliveredStage ?: -1)
    }

    @Test
    fun `a response that publishes no schedule says so by publishing nothing`() {
        // An item with no staged tiers, and the 409 that refuses a price the buyer never saw,
        // both answer with a wallet summary and no stage fields at all.
        val summary = adapter.fromJson(payload())!!
        assertNull(summary.stagePrices)
        assertNull(summary.nextStagePriceCoins)
        assertNull(summary.deliveredStage)
    }

    @Test
    fun `explicit nulls parse, because a non-null field would take the payload with it`() {
        val summary = adapter.fromJson(
            payload(""""stagePrices":null,"nextStagePriceCoins":null,"deliveredStage":null""")
        )!!
        assertNull(summary.stagePrices)
        assertNull(summary.nextStagePriceCoins)
        assertNull(summary.deliveredStage)
    }

    @Test
    fun `all four stages paid publishes the schedule with no next price`() {
        val summary = adapter.fromJson(
            payload(""""stagePrices":[25,50,75,100],"nextStagePriceCoins":null,"deliveredStage":4""")
        )!!
        assertEquals(listOf(25, 50, 75, 100), summary.stagePrices)
        assertNull("nothing is left to buy", summary.nextStagePriceCoins)
        assertEquals(4, summary.deliveredStage ?: -1)
    }
}
