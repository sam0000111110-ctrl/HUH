package com.example.fcm

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * H65: a daily-mission push without `reward_coins` used to have 50 substituted for it, so the
 * notification told the user 50 coins were waiting when nothing had computed that number.
 */
class MissionRewardAmountTest {

    @Test
    fun aPushWithoutAnAmountReportsNoAmount() {
        assertNull(missionRewardCoins(mapOf("mission_title" to "شاهد 3 بثوث")))
        assertNull(missionRewardCoins(mapOf("reward_coins" to "")))
        assertNull(missionRewardCoins(mapOf("reward_coins" to "كثير")))
    }

    @Test
    fun theServersAmountIsUsedWhenItIsThere() {
        assertEquals(120, missionRewardCoins(mapOf("reward_coins" to "120")))
    }
}
