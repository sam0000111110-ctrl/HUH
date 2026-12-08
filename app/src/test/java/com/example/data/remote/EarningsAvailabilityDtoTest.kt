package com.example.data.remote

import com.squareup.moshi.Moshi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The earnings figure the payout screen shows (H27, applied one layer down).
 *
 * `availableEarningsCoins` is the number the payout route itself refuses against. A payload that
 * carries the `earningsAvailability` object but leaves the number out used to read as 0, and 0 is
 * a claim: it says the account can withdraw nothing, when what the client actually knows is that
 * the server did not say. The screen already has an unknown state for a missing figure; the DTO
 * has to let the missing figure through to it instead of inventing a number.
 */
class EarningsAvailabilityDtoTest {

    private val adapter = Moshi.Builder().build().adapter(EarningsAvailabilityDto::class.java)

    @Test
    fun aPayloadWithoutTheFigureReadsAsUnknownAndNotAsZero() {
        val dto = adapter.fromJson("""{"unsettledCoins":120,"settlementHoldHours":24}""")!!
        assertNull("a figure the payload did not carry is unknown, not zero", dto.availableEarningsCoins)
        assertEquals(120, dto.unsettledCoins)
    }

    @Test
    fun anExplicitNullIsUnknownToo() {
        val dto = adapter.fromJson("""{"availableEarningsCoins":null,"unsettledCoins":0,"settlementHoldHours":24}""")!!
        assertNull(dto.availableEarningsCoins)
    }

    @Test
    fun aFigureTheServerDidSendIsKept() {
        val dto = adapter.fromJson("""{"availableEarningsCoins":740,"unsettledCoins":0,"settlementHoldHours":24}""")!!
        assertEquals(740, dto.availableEarningsCoins ?: -1)
    }
}
