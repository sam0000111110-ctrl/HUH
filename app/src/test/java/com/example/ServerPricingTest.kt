package com.example

import com.example.data.remote.PricingDto
import com.example.data.remote.toServerPricing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerPricingTest {

    private val dto = PricingDto(
        matchCosts = mapOf("VIDEO" to 3, "VOICE" to 2, "TEXT" to 1),
        matchFilterSurcharge = 2,
        callCoinsPerMinute = 7,
        dailyBonusCoins = 10,
        minPayoutCoins = 500,
        coinsPerUsd = 250
    )

    @Test
    fun `match price is the server table plus the surcharge it published`() {
        val pricing = dto.toServerPricing()!!
        assertEquals(3, pricing.matchCost("VIDEO", hasGenderFilter = false, hasCountryFilter = false))
        assertEquals(5, pricing.matchCost("video", hasGenderFilter = true, hasCountryFilter = false))
        assertEquals(7, pricing.matchCost("VIDEO", hasGenderFilter = true, hasCountryFilter = true))
        assertEquals(1, pricing.matchCost("TEXT", hasGenderFilter = false, hasCountryFilter = false))
        assertEquals(7, pricing.callCoinsPerMinute)
    }

    @Test
    fun `a type the server does not price returns null so the caller keeps its fallback`() {
        val pricing = dto.toServerPricing()!!
        assertNull(pricing.matchCost("HOLOGRAM", hasGenderFilter = false, hasCountryFilter = false))
    }

    @Test
    fun `an empty price list is treated as no answer, and a zero call price as missing`() {
        assertNull(PricingDto().toServerPricing())
        val noCallPrice = dto.copy(callCoinsPerMinute = 0).toServerPricing()!!
        assertNull(noCallPrice.callCoinsPerMinute)
        assertEquals(3, noCallPrice.matchCost("VIDEO", hasGenderFilter = false, hasCountryFilter = false))
    }
}
